// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import type cvModule from "@techstark/opencv-js";
import { PNG } from "pngjs";

type Cv = typeof cvModule;

let cvPromise: Promise<Cv> | undefined;

/**
 * Lazily loads and initialises the OpenCV WASM runtime once per function container. The module is
 * required here, not imported at the top: evaluating the 13 MB opencv.js starts the WASM setup, and
 * the functions that never diff images (indexing, triggers) must not pay for that on a cold start.
 */
export function getCv(): Promise<Cv> {
  cvPromise ??= (async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loaded = require("@techstark/opencv-js");
    const mod = (loaded?.default ?? loaded) as unknown as Cv & {
      Mat?: unknown;
      onRuntimeInitialized?: () => void;
    };
    if (mod instanceof Promise) {
      return (await mod) as Cv;
    }
    if (mod.Mat) {
      return mod;
    }
    await new Promise<void>((resolve) => {
      mod.onRuntimeInitialized = () => resolve();
    });
    return mod;
  })();
  return cvPromise;
}

export interface DiffOptions {
  /** Per-pixel grayscale difference (0-255) above which a pixel counts as changed. */
  threshold: number;
  /** Shifts up to this many pixels are ignored (0 = strict pixel-by-pixel comparison). */
  tolerance: number;
  /** Estimate and compensate a global translation between the images (phase correlation). */
  align: boolean;
  /** Images wider/taller than this are downscaled to keep the response small. */
  maxSide: number;
}

export interface HomographyInfo {
  applied: boolean;
  /** Feature matches kept by RANSAC / found in total. */
  inliers: number;
  matches: number;
  /** Estimated transform of image B onto image A (when plausible). */
  scale?: number;
  rotationDeg?: number;
  shift?: { x: number; y: number };
  reason?: string;
}

export interface DiffRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiffResult {
  width: number;
  height: number;
  resized: boolean;
  /** Translation applied to image B to line it up with image A (px, 0/0 when not applied). */
  shift: { x: number; y: number };
  alignment: AlignInfo | null;
  /** Rotation / scale alignment via ORB features + RANSAC homography (null when align is off). */
  homography: HomographyInfo | null;
  /** Blocks that differ in place but were found elsewhere in image A (content that moved/reflowed). */
  movedBlocks: number;
  differentPixels: number;
  differencePercent: number;
  regions: DiffRegion[];
  /** PNG (base64) of image B with the differences highlighted. */
  highlightedPng: string;
  /** PNG (base64) of the binary difference mask. */
  maskPng: string;
}

const MAX_REGIONS = 200;
const MIN_REGION_AREA = 4;

function toMat(cv: Cv, png: PNG) {
  const mat = new cv.Mat(png.height, png.width, cv.CV_8UC4);
  mat.data.set(png.data);
  return mat;
}

/**
 * PNG -> RGB Mat on a `canvas`-sized surface: scaled by `scale`, anchored top-left, the remainder
 * filled by replicating the edge pixels. Alpha is dropped so transparent pixels do not skew the diff.
 */
/** Width and height from the PNG IHDR chunk, without decoding the image. */
function readPngSize(buffer: Buffer): { width: number; height: number } {
  if (buffer.length < 24 || buffer.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Not a valid PNG image");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function scaleToRgb(cv: Cv, png: PNG, scale: number, canvas: InstanceType<Cv["Size"]>): Mat {
  const full = toMat(cv, png);
  png.data = Buffer.alloc(0); // the decoded pixels now live in `full`
  let scaled = full;
  if (scale < 1) {
    scaled = new cv.Mat();
    const target = new cv.Size(
      Math.min(canvas.width, Math.round(full.cols * scale)),
      Math.min(canvas.height, Math.round(full.rows * scale)),
    );
    cv.resize(full, scaled, target, 0, 0, cv.INTER_AREA);
    free(full);
  }
  const rgb = new cv.Mat();
  cv.cvtColor(scaled, rgb, cv.COLOR_RGBA2RGB);
  free(scaled);
  if (rgb.cols === canvas.width && rgb.rows === canvas.height) return rgb;
  const padded = new cv.Mat();
  cv.copyMakeBorder(
    rgb,
    padded,
    0,
    canvas.height - rgb.rows,
    0,
    canvas.width - rgb.cols,
    cv.BORDER_REPLICATE,
  );
  free(rgb);
  return padded;
}

function toPngBase64(cv: Cv, mat: InstanceType<Cv["Mat"]>): string {
  const rgba = new cv.Mat();
  const channels = mat.channels();
  if (channels === 1) {
    cv.cvtColor(mat, rgba, cv.COLOR_GRAY2RGBA);
  } else if (channels === 3) {
    cv.cvtColor(mat, rgba, cv.COLOR_RGB2RGBA);
  } else {
    mat.copyTo(rgba);
  }
  const png = new PNG({ width: rgba.cols, height: rgba.rows });
  png.data = Buffer.from(rgba.data);
  rgba.delete();
  return PNG.sync.write(png).toString("base64");
}

type Mat = InstanceType<Cv["Mat"]>;
export interface AlignInfo {
  applied: boolean;
  /** Detected translation of image B (px); applied only when `applied` is true. */
  x: number;
  y: number;
  /** Phase-correlation peak (0-1); higher means a more reliable match. */
  response: number;
  reason?: string;
}

type Track = <T extends { delete(): void }>(m: T) => T;

/** Releases large intermediates early (opencv.js memory is not garbage collected). */
const free = (...mats: { delete(): void }[]) => {
  for (const m of mats) {
    try {
      m.delete();
    } catch {
      // already released
    }
  }
};

const MIN_ALIGN_RESPONSE = 0.03;
const MAX_ALIGN_SHIFT_RATIO = 0.25;
const ALIGN_MAX_SIDE = 640;

/**
 * Phase correlation (opencv.js ships without cv.phaseCorrelate): returns the integer translation
 * (dx, dy) to apply to `b` so that it matches `a`, or undefined when there is no clear peak.
 */
function estimateShift(cv: Cv, rgbA: Mat, rgbB: Mat, track: Track): AlignInfo {
  const { rows: h, cols: w } = rgbA;
  // The FFT planes are large complex float matrices, so correlate a downscaled copy and scale
  // the shift back; the shift-tolerant diff absorbs the remaining 1-2 px.
  const f = Math.min(1, ALIGN_MAX_SIDE / Math.max(w, h));
  const small = new cv.Size(Math.round(w * f), Math.round(h * f));

  const prepare = (rgb: Mat, rows: number, cols: number, window: Mat): Mat => {
    const fullGray = track(new cv.Mat());
    cv.cvtColor(rgb, fullGray, cv.COLOR_RGB2GRAY);
    let gray = fullGray;
    if (f < 1) {
      gray = track(new cv.Mat());
      cv.resize(fullGray, gray, small, 0, 0, cv.INTER_AREA);
      free(fullGray);
    }
    const f32 = track(new cv.Mat());
    gray.convertTo(f32, cv.CV_32F, 1 / 255);
    // Correlate edges, not brightness: flat areas of screenshots carry no alignment signal.
    const gx = track(new cv.Mat());
    const gy = track(new cv.Mat());
    cv.Sobel(f32, gx, cv.CV_32F, 1, 0, 3);
    cv.Sobel(f32, gy, cv.CV_32F, 0, 1, 3);
    cv.magnitude(gx, gy, f32);
    cv.multiply(f32, window, f32);
    const padded = track(new cv.Mat());
    cv.copyMakeBorder(
      f32,
      padded,
      0,
      rows - f32.rows,
      0,
      cols - f32.cols,
      cv.BORDER_CONSTANT,
      new cv.Scalar(0),
    );
    const freq = track(new cv.Mat());
    cv.dft(padded, freq, cv.DFT_COMPLEX_OUTPUT);
    free(gray, f32, gx, gy, padded);
    return freq;
  };

  const window = track(new cv.Mat());
  // not in the TS typings of this package, but present in the build
  (
    cv as unknown as {
      createHanningWindow(dst: Mat, size: InstanceType<Cv["Size"]>, type: number): void;
    }
  ).createHanningWindow(window, small, cv.CV_32F);
  const optRows = cv.getOptimalDFTSize(small.height);
  const optCols = cv.getOptimalDFTSize(small.width);
  const fa = prepare(rgbA, optRows, optCols, window);
  const fb = prepare(rgbB, optRows, optCols, window);
  free(window);

  const pa = track(new cv.MatVector());
  const pb = track(new cv.MatVector());
  cv.split(fa, pa);
  cv.split(fb, pb);
  const [ar, ai, br, bi] = [pa.get(0), pa.get(1), pb.get(0), pb.get(1)].map(track);
  free(fa, fb, pa, pb);

  // cross-power spectrum FA * conj(FB), normalised to unit magnitude
  const t1 = track(new cv.Mat());
  const t2 = track(new cv.Mat());
  const re = track(new cv.Mat());
  const im = track(new cv.Mat());
  cv.multiply(ar, br, t1);
  cv.multiply(ai, bi, t2);
  cv.add(t1, t2, re);
  cv.multiply(ai, br, t1);
  cv.multiply(ar, bi, t2);
  cv.subtract(t1, t2, im);
  free(ar, ai, br, bi, t1, t2);
  const mag = track(new cv.Mat());
  cv.magnitude(re, im, mag);
  const eps = track(new cv.Mat(mag.rows, mag.cols, cv.CV_32F, new cv.Scalar(1e-9)));
  cv.add(mag, eps, mag);
  cv.divide(re, mag, re);
  cv.divide(im, mag, im);
  free(mag, eps);

  const planes = track(new cv.MatVector());
  planes.push_back(re);
  planes.push_back(im);
  const cross = track(new cv.Mat());
  cv.merge(planes, cross);
  free(planes, re, im);
  const corr = track(new cv.Mat());
  cv.dft(cross, corr, cv.DFT_INVERSE | cv.DFT_SCALE | cv.DFT_REAL_OUTPUT);
  free(cross);

  const noMask = new cv.Mat();
  const peak = cv.minMaxLoc(corr, noMask);
  free(noMask, corr);
  const response = Number(peak.maxVal.toFixed(4));
  if (peak.maxVal < MIN_ALIGN_RESPONSE) {
    return { applied: false, x: 0, y: 0, response, reason: "no clear correlation peak" };
  }
  const wrap = (v: number, size: number) => (v > size / 2 ? v - size : v);
  const x = Math.round(wrap(peak.maxLoc.x, optCols) / f);
  const y = Math.round(wrap(peak.maxLoc.y, optRows) / f);
  if (Math.abs(x) > w * MAX_ALIGN_SHIFT_RATIO || Math.abs(y) > h * MAX_ALIGN_SHIFT_RATIO) {
    return { applied: false, x, y, response, reason: "detected shift is too large" };
  }
  return { applied: x !== 0 || y !== 0, x, y, response };
}

const ORB_FEATURES = 2000;
const MIN_HOMOGRAPHY_INLIERS = 12;
const MIN_INLIER_RATIO = 0.25;
const MAX_SCALE_DEVIATION = 0.3;
const MAX_ROTATION_DEG = 15;
const MAX_PERSPECTIVE = 2e-3;

/**
 * Rotation / scale / translation between the images from ORB features matched by Hamming distance
 * and a RANSAC homography. Returns the 3x3 matrix (row-major, image B -> image A) only when the
 * transform is plausible for a screenshot pair and not just the identity.
 */
function estimateHomography(
  cv: Cv,
  rgbA: Mat,
  rgbB: Mat,
  track: Track,
): HomographyInfo & { matrix?: number[] } {
  const grayA = track(new cv.Mat());
  const grayB = track(new cv.Mat());
  cv.cvtColor(rgbA, grayA, cv.COLOR_RGB2GRAY);
  cv.cvtColor(rgbB, grayB, cv.COLOR_RGB2GRAY);

  const orb = track(new cv.ORB(ORB_FEATURES));
  const kpA = track(new cv.KeyPointVector());
  const kpB = track(new cv.KeyPointVector());
  const descA = track(new cv.Mat());
  const descB = track(new cv.Mat());
  const noMask = track(new cv.Mat());
  orb.detectAndCompute(grayA, noMask, kpA, descA);
  orb.detectAndCompute(grayB, noMask, kpB, descB);
  free(grayA, grayB);
  if (descA.rows < MIN_HOMOGRAPHY_INLIERS || descB.rows < MIN_HOMOGRAPHY_INLIERS) {
    return { applied: false, inliers: 0, matches: 0, reason: "not enough image features" };
  }

  const matcher = track(new cv.BFMatcher(cv.NORM_HAMMING, true));
  const matches = track(new cv.DMatchVector());
  matcher.match(descB, descA, matches);
  free(descA, descB);
  const total = matches.size();
  if (total < MIN_HOMOGRAPHY_INLIERS) {
    return { applied: false, inliers: 0, matches: total, reason: "not enough feature matches" };
  }

  const from: number[] = [];
  const to: number[] = [];
  for (let i = 0; i < total; i++) {
    const m = matches.get(i);
    const pb = kpB.get(m.queryIdx).pt;
    const pa = kpA.get(m.trainIdx).pt;
    from.push(pb.x, pb.y);
    to.push(pa.x, pa.y);
  }
  free(matches, kpA, kpB, matcher, orb);

  const src = track(cv.matFromArray(total, 1, cv.CV_32FC2, from));
  const dst = track(cv.matFromArray(total, 1, cv.CV_32FC2, to));
  const inlierMask = track(new cv.Mat());
  const h = track(cv.findHomography(src, dst, cv.RANSAC, 3, inlierMask));
  free(src, dst);
  const inliers = h.rows === 3 ? cv.countNonZero(inlierMask) : 0;
  free(inlierMask);
  if (h.rows !== 3 || inliers < MIN_HOMOGRAPHY_INLIERS || inliers / total < MIN_INLIER_RATIO) {
    return { applied: false, inliers, matches: total, reason: "no consistent transform found" };
  }

  const m = Array.from(h.data64F as Float64Array);
  free(h);
  const n = m.map((v) => v / m[8]);
  const scale = Math.sqrt(Math.abs(n[0] * n[4] - n[1] * n[3]));
  const rotationDeg = (Math.atan2(n[3], n[0]) * 180) / Math.PI;
  const shift = { x: Number(n[2].toFixed(1)), y: Number(n[5].toFixed(1)) };
  const info = {
    inliers,
    matches: total,
    scale: Number(scale.toFixed(4)),
    rotationDeg: Number(rotationDeg.toFixed(2)),
    shift,
  };
  if (
    Math.abs(scale - 1) > MAX_SCALE_DEVIATION ||
    Math.abs(rotationDeg) > MAX_ROTATION_DEG ||
    Math.abs(n[6]) > MAX_PERSPECTIVE ||
    Math.abs(n[7]) > MAX_PERSPECTIVE
  ) {
    return { applied: false, ...info, reason: "implausible transform" };
  }
  const nearIdentity =
    Math.abs(scale - 1) < 0.002 &&
    Math.abs(rotationDeg) < 0.1 &&
    Math.abs(shift.x) < 1 &&
    Math.abs(shift.y) < 1;
  if (nearIdentity) {
    return { applied: false, ...info, reason: "images already aligned" };
  }
  return { applied: true, ...info, matrix: n };
}

const BLOCK = 40;
const SEARCH_X = 8;
const MAX_MSE = 40;
const MAX_BLOCKS = 600;

/**
 * Content reflow (a row inserted, a block pushed down): blocks of B that differ at their own
 * position are searched for in A within a tall vertical window. A block that matches there has
 * only moved, so it is cleared from `mask`. Returns the number of cleared blocks.
 */
function clearMovedBlocks(cv: Cv, rgbA: Mat, rgbB: Mat, mask: Mat, track: Track): number {
  const grayA = track(new cv.Mat());
  const grayB = track(new cv.Mat());
  cv.cvtColor(rgbA, grayA, cv.COLOR_RGB2GRAY);
  cv.cvtColor(rgbB, grayB, cv.COLOR_RGB2GRAY);
  // Blur so fractional shifts / anti-aliasing do not break the block match.
  cv.GaussianBlur(grayA, grayA, new cv.Size(5, 5), 0);
  cv.GaussianBlur(grayB, grayB, new cv.Size(5, 5), 0);
  const { rows: h, cols: w } = grayA;
  const searchY = Math.round(h * 0.5);
  const noMask = new cv.Mat();
  let cleared = 0;
  let tried = 0;

  for (let y = 0; y + BLOCK <= h; y += BLOCK) {
    for (let x = 0; x + BLOCK <= w; x += BLOCK) {
      const block = new cv.Rect(x, y, BLOCK, BLOCK);
      const maskRoi = mask.roi(block);
      const changed = cv.countNonZero(maskRoi) > 0;
      if (!changed || tried >= MAX_BLOCKS) {
        maskRoi.delete();
        continue;
      }
      tried++;
      const x0 = Math.max(0, x - SEARCH_X);
      const y0 = Math.max(0, y - searchY);
      const x1 = Math.min(w, x + BLOCK + SEARCH_X);
      const y1 = Math.min(h, y + BLOCK + searchY);
      const area = grayA.roi(new cv.Rect(x0, y0, x1 - x0, y1 - y0));
      const templ = grayB.roi(block);
      const res = new cv.Mat();
      cv.matchTemplate(area, templ, res, cv.TM_SQDIFF);
      const best = cv.minMaxLoc(res, noMask);
      if (best.minVal / (BLOCK * BLOCK) <= MAX_MSE) {
        maskRoi.setTo(new cv.Scalar(0));
        cleared++;
      }
      res.delete();
      templ.delete();
      area.delete();
      maskRoi.delete();
    }
  }
  free(noMask, grayA, grayB);
  return cleared;
}

/** Clears the border strips of `diff` that have no counterpart after translating by `shift`. */
function zeroUncovered(cv: Cv, diff: Mat, shift: { x: number; y: number }): void {
  const { rows: h, cols: w } = diff;
  const strips = [
    shift.x > 0 && new cv.Rect(0, 0, Math.min(shift.x, w), h),
    shift.x < 0 && new cv.Rect(Math.max(w + shift.x, 0), 0, Math.min(-shift.x, w), h),
    shift.y > 0 && new cv.Rect(0, 0, w, Math.min(shift.y, h)),
    shift.y < 0 && new cv.Rect(0, Math.max(h + shift.y, 0), w, Math.min(-shift.y, h)),
  ];
  for (const rect of strips) {
    if (!rect) continue;
    const roi = diff.roi(rect);
    roi.setTo(new cv.Scalar(0, 0, 0, 0));
    roi.delete();
  }
}

/**
 * Per-channel difference that ignores shifts up to `radius` px: a pixel only differs when it lies
 * outside the [min, max] range of the other image's neighbourhood. Checked in both directions so
 * additions and removals are both detected.
 */
function shiftTolerantDiff(
  cv: Cv,
  a: InstanceType<Cv["Mat"]>,
  b: InstanceType<Cv["Mat"]>,
  radius: number,
  out: InstanceType<Cv["Mat"]>,
  track: <T extends { delete(): void }>(m: T) => T,
): void {
  const kernel = track(
    cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(2 * radius + 1, 2 * radius + 1)),
  );
  const outside = (
    x: InstanceType<Cv["Mat"]>,
    y: InstanceType<Cv["Mat"]>,
    dst: InstanceType<Cv["Mat"]>,
  ) => {
    const lo = track(new cv.Mat());
    const hi = track(new cv.Mat());
    const above = track(new cv.Mat());
    const below = track(new cv.Mat());
    cv.erode(y, lo, kernel);
    cv.dilate(y, hi, kernel);
    cv.subtract(x, hi, above); // saturates at 0
    cv.subtract(lo, x, below);
    cv.max(above, below, dst);
    free(lo, hi, above, below);
  };
  const dAB = track(new cv.Mat());
  const dBA = track(new cv.Mat());
  outside(a, b, dAB);
  outside(b, a, dBA);
  cv.max(dAB, dBA, out);
  free(dAB, dBA, kernel);
}

/**
 * Compares two PNG images with OpenCV and returns image B with the changed areas outlined,
 * plus the binary mask and the list of changed regions.
 */
export async function diffPngs(
  bufferA: Buffer,
  bufferB: Buffer,
  options: DiffOptions,
): Promise<DiffResult> {
  const cv = await getCv();
  const sizeA = readPngSize(bufferA);
  const sizeB = readPngSize(bufferB);

  const mats: { delete(): void }[] = [];
  const track = <T extends { delete(): void }>(m: T): T => {
    mats.push(m);
    return m;
  };

  try {
    // Both images keep their own pixel scale (never stretched to each other); they are placed on a
    // common canvas, anchored top-left, and then aligned by translation. A shared factor only
    // downsizes oversized inputs.
    const canvasW = Math.max(sizeA.width, sizeB.width);
    const canvasH = Math.max(sizeA.height, sizeB.height);
    const scale = Math.min(1, options.maxSide / Math.max(canvasW, canvasH));
    const width = Math.max(1, Math.round(canvasW * scale));
    const height = Math.max(1, Math.round(canvasH * scale));
    const size = new cv.Size(width, height);
    const resized = sizeB.width !== sizeA.width || sizeB.height !== sizeA.height;

    // decoded one after the other so only one full-size bitmap is alive at a time
    const rgbA = track(scaleToRgb(cv, PNG.sync.read(bufferA), scale, size));
    const rgbB = track(scaleToRgb(cv, PNG.sync.read(bufferB), scale, size));

    let moved = 0;
    const buildMask = (b: Mat, shift: { x: number; y: number }): Mat => {
      const diff = track(new cv.Mat());
      if (options.tolerance > 0) {
        shiftTolerantDiff(cv, rgbA, b, options.tolerance, diff, track);
      } else {
        cv.absdiff(rgbA, b, diff);
      }
      zeroUncovered(cv, diff, shift);
      const gray = track(new cv.Mat());
      cv.cvtColor(diff, gray, cv.COLOR_RGB2GRAY);
      free(diff);
      const blurred = track(new cv.Mat());
      cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0);
      free(gray);
      const result = track(new cv.Mat());
      cv.threshold(blurred, result, options.threshold, 255, cv.THRESH_BINARY);
      free(blurred);
      return result;
    };

    let mask = buildMask(rgbB, { x: 0, y: 0 });
    let homography: HomographyInfo | null = null;
    let shift = { x: 0, y: 0 };
    let alignment: AlignInfo | null = null;
    if (options.align) {
      alignment = estimateShift(cv, rgbA, rgbB, track);
      if (alignment.applied) {
        // A global shift only helps when the whole page moved; keep it only if it reduces the diff.
        const candidate = { x: alignment.x, y: alignment.y };
        const warped = track(new cv.Mat());
        const m = track(cv.matFromArray(2, 3, cv.CV_64F, [1, 0, candidate.x, 0, 1, candidate.y]));
        cv.warpAffine(rgbB, warped, m, size, cv.INTER_NEAREST, cv.BORDER_REPLICATE);
        const shiftedMask = buildMask(warped, candidate);
        if (cv.countNonZero(shiftedMask) < cv.countNonZero(mask)) {
          mask = shiftedMask;
          shift = candidate;
          warped.copyTo(rgbB);
        } else {
          alignment = {
            ...alignment,
            applied: false,
            reason: "global shift did not reduce the diff",
          };
        }
      }

      // Rotation / scale: keep the homography only if it beats the best result so far.
      const estimate = estimateHomography(cv, rgbA, rgbB, track);
      const { matrix, ...info } = estimate;
      homography = info;
      if (estimate.applied && matrix) {
        const hm = track(cv.matFromArray(3, 3, cv.CV_64F, matrix));
        const warped = track(new cv.Mat());
        cv.warpPerspective(rgbB, warped, hm, size, cv.INTER_LINEAR, cv.BORDER_REPLICATE);
        // pixels of B that fall outside the warped image are not comparable
        const ones = track(new cv.Mat(height, width, cv.CV_8UC1, new cv.Scalar(255)));
        const coverage = track(new cv.Mat());
        cv.warpPerspective(ones, coverage, hm, size, cv.INTER_NEAREST, cv.BORDER_CONSTANT);
        const warpedMask = buildMask(warped, { x: 0, y: 0 });
        cv.bitwise_and(warpedMask, coverage, warpedMask);
        free(ones, coverage, hm);
        if (cv.countNonZero(warpedMask) < cv.countNonZero(mask)) {
          free(mask);
          mask = warpedMask;
          warped.copyTo(rgbB);
        } else {
          homography = { ...info, applied: false, reason: "homography did not reduce the diff" };
        }
        free(warped);
      }
      moved = clearMovedBlocks(cv, rgbA, rgbB, mask, track);
    }

    const differentPixels = cv.countNonZero(mask);

    // Merge nearby changed pixels into regions.
    const kernel = track(cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(9, 9)));
    const merged = track(new cv.Mat());
    cv.dilate(mask, merged, kernel);

    const contours = track(new cv.MatVector());
    const hierarchy = track(new cv.Mat());
    cv.findContours(merged, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    const regions: DiffRegion[] = [];
    const overlay = track(rgbB.clone());
    // Tint changed pixels red, then outline each region.
    const red = track(new cv.Mat(height, width, cv.CV_8UC3, new cv.Scalar(255, 0, 0)));
    const tinted = track(new cv.Mat());
    cv.addWeighted(rgbB, 0.4, red, 0.6, 0, tinted);
    tinted.copyTo(overlay, mask);

    for (let i = 0; i < contours.size(); i++) {
      const contour = contours.get(i);
      const rect = cv.boundingRect(contour);
      contour.delete();
      if (rect.width * rect.height < MIN_REGION_AREA) continue;
      regions.push({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    }
    regions.sort((a, b) => b.width * b.height - a.width * a.height);
    for (const r of regions.slice(0, MAX_REGIONS)) {
      cv.rectangle(
        overlay,
        new cv.Point(r.x, r.y),
        new cv.Point(r.x + r.width, r.y + r.height),
        new cv.Scalar(255, 0, 0, 255),
        2,
      );
    }

    return {
      width,
      height,
      resized,
      shift,
      alignment,
      homography,
      movedBlocks: moved,
      differentPixels,
      differencePercent: Number(((differentPixels / (width * height)) * 100).toFixed(3)),
      regions: regions.slice(0, MAX_REGIONS),
      highlightedPng: toPngBase64(cv, overlay),
      maskPng: toPngBase64(cv, mask),
    };
  } catch (e) {
    // opencv.js throws C++ exceptions as raw pointers; turn them into readable errors
    if (typeof e === "number") {
      const ex = (
        cv as unknown as { exceptionFromPtr?(p: number): { msg?: string } }
      ).exceptionFromPtr?.(e);
      throw new Error(`OpenCV error: ${ex?.msg ?? `code ${e}`}`);
    }
    throw e;
  } finally {
    for (const m of mats) {
      try {
        m.delete();
      } catch {
        // already released
      }
    }
  }
}
