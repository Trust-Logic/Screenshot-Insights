import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the real loader imports a real file: a tiny fake sidecar bundle in a temporary working directory
const g = globalThis as { __sidecarInits?: number; __sidecarFail?: boolean };
let dir: string;

const writeSidecar = () => {
  const folder = path.join(dir, "ai-lib/dist/dist");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, "index.mjs"),
    `export const initAI = async (base) => {
       globalThis.__sidecarInits = (globalThis.__sidecarInits ?? 0) + 1;
       if (globalThis.__sidecarFail) throw new Error("native runtime missing");
       return { base, recognizeTexts: async () => [], getVector: async () => [1] };
     };`,
  );
};
const freshLoader = async () => {
  vi.resetModules();
  return (await import("../src/ai")).getAi;
};

// The loader hides `import()` in `new Function` so the Forge bundler leaves it alone. Vitest's module
// runner has no dynamic-import callback for code made by `new Function`, so that one call is
// replaced by a plain `import()`; everything around it (path, caching, errors) is the real code.
const RealFunction = Function;
vi.stubGlobal(
  "Function",
  new Proxy(RealFunction, {
    construct(target, args, newTarget) {
      if (args[1] === "return import(modulePath)") {
        return (modulePath: string) => import(/* @vite-ignore */ modulePath);
      }
      return Reflect.construct(target, args, newTarget);
    },
  }),
);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sidecar-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  g.__sidecarInits = 0;
  g.__sidecarFail = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
afterAll(() => vi.unstubAllGlobals());

describe("getAi", () => {
  it("loads the sidecar from ai-lib/dist and starts it in the working directory", async () => {
    writeSidecar();
    const getAi = await freshLoader();
    const ai = (await getAi()) as unknown as { base: string };
    expect(ai.base).toBe(dir);
  });

  it("loads the sidecar once, however often it is asked", async () => {
    writeSidecar();
    const getAi = await freshLoader();
    const [a, b] = await Promise.all([getAi(), getAi()]);
    expect(await getAi()).toBe(a);
    expect(b).toBe(a);
    expect(g.__sidecarInits).toBe(1);
  });

  it("fails clearly when the sidecar bundle is missing, and logs whether the binding exists", async () => {
    const getAi = await freshLoader();
    await expect(getAi()).rejects.toThrow();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("native binding present: false"),
      expect.anything(),
    );
  });

  it("notices a native binding that is present", async () => {
    g.__sidecarFail = true;
    writeSidecar();
    const binding = path.join(
      dir,
      `ai-lib/dist/bin/napi-v6/${process.platform}/${process.arch}/onnxruntime_binding.node`,
    );
    fs.mkdirSync(path.dirname(binding), { recursive: true });
    fs.writeFileSync(binding, "");
    const getAi = await freshLoader();
    await expect(getAi()).rejects.toThrow("native runtime missing");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("native binding present: true"),
      expect.anything(),
    );
  });

  it("tries again after a failed start instead of caching the failure", async () => {
    g.__sidecarFail = true;
    writeSidecar();
    const getAi = await freshLoader();
    await expect(getAi()).rejects.toThrow("native runtime missing");
    g.__sidecarFail = false;
    await expect(getAi()).resolves.toBeDefined();
    expect(g.__sidecarInits).toBe(2);
  });
});
