import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Plugin, UserConfig } from "vite";
import factory from "../ai-lib/vite.config";

const build = (mode: string): UserConfig =>
  (factory as unknown as (config: { mode: string }) => UserConfig)({ mode });
const transformOf = (plugin: Plugin) =>
  plugin.transform as unknown as (code: string, id: string) => { code: string } | null;

describe("the sidecar build configuration", () => {
  it.each(["", "dev", "production", "production:arm", "staging"])(
    "refuses the unknown mode '%s'",
    (mode) => {
      expect(() => build(mode)).toThrow("Unknown mode");
    },
  );

  it.each(["production:arm64", "production:x86_64", "tunnel", " Tunnel "])(
    "accepts the mode '%s'",
    (mode) => {
      expect(() => build(mode)).not.toThrow();
    },
  );

  it("bundles everything for a deployed build and inlines the native runtime", () => {
    const config = build("production:arm64");
    expect(config.ssr?.noExternal).toBe(true);
    expect(config.plugins).toHaveLength(1);
    expect((config.plugins as Plugin[])[0].name).toBe("inline-onnxruntime-node");
  });

  it("keeps the dependencies in node_modules for forge tunnel", () => {
    const config = build("tunnel");
    expect(config.plugins).toEqual([]);
    expect(config.ssr?.noExternal).toContain("@huggingface/transformers");
  });

  it("builds one ES module for Node 24 from src/index.ts", () => {
    const config = build("production:arm64");
    expect(config.build?.target).toBe("node24");
    expect(config.build?.ssr).toBe(true);
    expect(config.build?.lib).toMatchObject({ formats: ["es"], fileName: "index" });
    const lib = config.build?.lib as { entry: string };
    expect(lib.entry).toMatch(/ai-lib\/src\/index\.ts$/);
    expect(config.build?.rollupOptions?.output).toMatchObject({
      entryFileNames: "dist/index.mjs",
      inlineDynamicImports: true,
    });
  });

  it("replaces sharp with an empty stub", () => {
    const alias = (build("tunnel").resolve?.alias ?? {}) as Record<string, string>;
    expect(alias.sharp).toBe(path.resolve(__dirname, "../ai-lib/src/sharp-stub.ts"));
  });

  it("gives the bundled CommonJS code its __dirname", () => {
    const output = build("production:arm64").build?.rollupOptions?.output as { banner: string };
    expect(output.banner).toContain("const __dirname");
    expect(output.banner).toContain("const __filename");
  });

  describe("the onnxruntime inlining plugin", () => {
    const plugin = () => (build("production:arm64").plugins as Plugin[])[0];
    const call = 'requireFromHere("onnxruntime-node")';

    it("turns the runtime-resolved require into a static import", () => {
      const result = transformOf(plugin())(`const ort = ${call};`, "/x/transformers.node.mjs");
      expect(result?.code).toContain('import * as __ortNode from "onnxruntime-node";');
      expect(result?.code).toContain("(__ortNode.default ?? __ortNode)");
      expect(result?.code).not.toContain(call);
    });

    it("leaves other files alone", () => {
      expect(transformOf(plugin())(`const ort = ${call};`, "/x/other.mjs")).toBeNull();
    });

    it("leaves the transformers file alone when it has no such call", () => {
      expect(transformOf(plugin())("const a = 1;", "/x/transformers.node.mjs")).toBeNull();
    });
  });
});
