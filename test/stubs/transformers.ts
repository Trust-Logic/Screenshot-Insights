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

type Inputs = Record<string, unknown>;

export const AutoTokenizer = {
  from_pretrained: async (
    _name: string,
  ): Promise<(text: string | string[], options?: Record<string, unknown>) => Promise<Inputs>> => {
    throw new Error("Replaced by vi.mock in the tests");
  },
};

export const AutoModelForSequenceClassification = {
  from_pretrained: async (
    _name: string,
    _options?: Record<string, unknown>,
  ): Promise<(inputs: Inputs) => Promise<{ logits: { data: ArrayLike<number> } }>> => {
    throw new Error("Replaced by vi.mock in the tests");
  },
};
