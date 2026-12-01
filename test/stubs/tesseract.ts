// Stand-in for tesseract.js, see transformers.ts.
export interface Worker {
  recognize(image: Buffer): Promise<{ data: { text: string } }>;
  terminate(): Promise<unknown>;
}

export const createWorker = async (
  _language: string,
  _oem: number,
  _options: Record<string, unknown>,
): Promise<Worker> => {
  throw new Error("Replaced by vi.mock in the tests");
};
