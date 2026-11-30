// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { diffWords } from "diff";

export type Verdict = "same" | "similar" | "different";

export interface TextComparison {
  verdict: Verdict;
  /** Share of identical words (Jaccard) in the two texts, 0-1. */
  wordOverlap: number;
  /** Cosine similarity of the MiniLM embeddings of the two texts, -1..1. */
  semanticSimilarity: number;
  removed: string[];
  added: string[];
}

// OCR turns icons and edges into short garbage, so keep only word-like tokens.
export const tokenize = (text: string): string[] =>
  text.toLowerCase().match(/[a-z0-9][a-z0-9\-:./]{2,}/g) ?? [];

export function overlap(a: string[], b: string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  let common = 0;
  for (const w of setA) if (setB.has(w)) common++;
  const union = setA.size + setB.size - common;
  return union === 0 ? 1 : common / union;
}

export const cosine = (a: number[], b: number[]): number => a.reduce((s, x, i) => s + x * b[i], 0);

// Thresholds are heuristics from a handful of screenshot pairs (same page 0.93 / 0.99,
// another page of the same app 0.13 / 0.50), not a calibrated classifier.
export function judge(wordOverlap: number, semantic: number): Verdict {
  if (wordOverlap >= 0.7 && semantic >= 0.9) return "same";
  if (wordOverlap < 0.3 || semantic < 0.7) return "different";
  return "similar";
}

export function compareTexts(
  textA: string,
  textB: string,
  vectorA: number[],
  vectorB: number[],
): TextComparison {
  const a = tokenize(textA);
  const b = tokenize(textB);
  const wordOverlap = overlap(a, b);
  const semanticSimilarity = cosine(vectorA, vectorB);
  const removed: string[] = [];
  const added: string[] = [];
  for (const part of diffWords(a.join(" "), b.join(" "))) {
    const words = part.value.trim().split(/\s+/).filter(Boolean);
    if (part.added) added.push(...words);
    else if (part.removed) removed.push(...words);
  }
  return {
    verdict: judge(wordOverlap, semanticSimilarity),
    wordOverlap,
    semanticSimilarity,
    removed,
    added,
  };
}

/** The text embedding input: cleaned tokens, so OCR noise does not dominate. */
export const embeddingInput = (text: string): string => tokenize(text).join(" ");

const ERROR_LINE =
  /\b(error|errors|failed|failure|exception|unable|cannot|can't|couldn't|denied|forbidden|unauthori[sz]ed|invalid|timeout|timed out|not found|something went wrong|oops|fatal|warning|expecting|expected|unexpected|but got|must|required|not allowed|not supported|unknown|no results|40\d|50\d)\b/i;

/**
 * Tokens of the OCR lines that look like an error message. The whole-page embedding dilutes a
 * short error among the other text, so it is kept as a separate signal.
 */
export function extractErrorTokens(rawText: string): string[] {
  return rawText
    .split("\n")
    .filter((line) => ERROR_LINE.test(line))
    .flatMap(tokenize);
}

export interface IndexedText {
  tokens: string;
  errorTokens: string;
}

export interface StoredMatch extends TextComparison {
  /** Share of the words of the smaller text that also occur in the other one (0-1). */
  containment: number;
  /** Same for consecutive word pairs (0-1). */
  phraseContainment: number;
  /** Overlap of the error-message words, null when either image shows no error text. */
  errorOverlap: number | null;
  sameError: boolean;
}

const SAME_ERROR_OVERLAP = 0.6;
// A crop of a screen: almost all words of the smaller text are in the other one. Needs enough words
// to be meaningful (three words are "contained" in everything) and a loosely similar embedding.
const MIN_CROP_WORDS = 8;
const CROP_CONTAINMENT = 0.65;
const CROP_MIN_SIMILARITY = 0.55;
// A tiny crop (a table header, one row) has an embedding far from the whole page's, so a crop is
// also accepted without the embedding when its words AND word pairs are contained in the other text.
const CROP_STRICT_CONTAINMENT = 0.7;
const CROP_PHRASE_CONTAINMENT = 0.5;

function shingles(words: string[], k: number): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + k <= words.length; i++) out.add(words.slice(i, i + k).join(" "));
  return out;
}

/** Containment of the smaller of two sets in the other one. */
function containmentOfSets(a: Set<string>, b: Set<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size === 0) return 0;
  let common = 0;
  for (const w of small) if (large.has(w)) common++;
  return common / small.size;
}

/** Same for consecutive word pairs: words may be shared by every page of an app, phrases are not. */
export const phraseContainment = (a: string[], b: string[]): number =>
  containmentOfSets(shingles(a, 2), shingles(b, 2));

export function containment(a: string[], b: string[]): number {
  const setA = new Set(a);
  const setB = new Set(b);
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  if (small.size === 0) return 0;
  let common = 0;
  for (const w of small) if (large.has(w)) common++;
  return common / small.size;
}

/** Compares two indexed images from their stored OCR tokens and embedding similarity. */
export function compareIndexed(
  a: IndexedText,
  b: IndexedText,
  similarity: number,
  withDiff = true,
  /** Best similarity between any chunk (whole text or a quarter) of the two images. */
  chunkSimilarity = 0,
): StoredMatch {
  const wordsA = a.tokens.split(" ").filter(Boolean);
  const wordsB = b.tokens.split(" ").filter(Boolean);
  const errorsA = a.errorTokens.split(" ").filter(Boolean);
  const errorsB = b.errorTokens.split(" ").filter(Boolean);
  const wordOverlap = overlap(wordsA, wordsB);
  const errorOverlap = errorsA.length && errorsB.length ? overlap(errorsA, errorsB) : null;
  const sameError = errorOverlap !== null && errorOverlap >= SAME_ERROR_OVERLAP;
  const contained = containment(wordsA, wordsB);
  const enoughWords = Math.min(new Set(wordsA).size, new Set(wordsB).size) >= MIN_CROP_WORDS;
  const phrases = phraseContainment(wordsA, wordsB);
  const isCrop =
    enoughWords &&
    ((contained >= CROP_CONTAINMENT &&
      Math.max(similarity, chunkSimilarity) >= CROP_MIN_SIMILARITY) ||
      (contained >= CROP_STRICT_CONTAINMENT && phrases >= CROP_PHRASE_CONTAINMENT));
  let verdict = isCrop ? "same" : judge(wordOverlap, similarity);
  if (sameError && verdict === "different" && similarity >= 0.6) verdict = "similar";
  const removed: string[] = [];
  const added: string[] = [];
  if (withDiff) {
    for (const part of diffWords(wordsA.join(" "), wordsB.join(" "))) {
      const words = part.value.trim().split(/\s+/).filter(Boolean);
      if (part.added) added.push(...words);
      else if (part.removed) removed.push(...words);
    }
  }
  return {
    verdict,
    wordOverlap,
    semanticSimilarity: similarity,
    containment: contained,
    phraseContainment: phrases,
    removed,
    added,
    errorOverlap,
    sameError,
  };
}

const MIN_WORDS_FOR_PARTS = 12;

/**
 * Texts to embed for one image: the whole text first, then its four quarters (by word position).
 * Short texts stay one chunk.
 */
export function chunkTexts(tokens: string): string[] {
  const words = tokens.split(" ").filter(Boolean);
  const parts = [words.join(" ")];
  if (words.length < MIN_WORDS_FOR_PARTS) return parts;
  for (let i = 0; i < 4; i++) {
    const from = Math.floor((i * words.length) / 4);
    const to = Math.floor(((i + 1) * words.length) / 4);
    parts.push(words.slice(from, to).join(" "));
  }
  return parts;
}
