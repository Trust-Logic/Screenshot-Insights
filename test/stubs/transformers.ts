// Stand-in for @huggingface/transformers: the sidecar tests replace it with vi.mock, and this file
// keeps them independent of the sidecar's own node_modules (see `resolve.alias` in vitest.config.mts
// and `paths` in tsconfig.json).
type Extractor = (
  text: string,
  options: Record<string, unknown>,
) => Promise<{ data: ArrayLike<number> }>;

export const env: Record<string, unknown> = {};

export const pipeline = async (
  _task: string,
  _model: string,
  _options?: Record<string, unknown>,
): Promise<Extractor> => {
  throw new Error("Replaced by vi.mock in the tests");
};
