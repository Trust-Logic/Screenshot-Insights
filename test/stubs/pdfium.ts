// Stand-in for @hyzyla/pdfium/inline: the sidecar tests replace it with vi.mock, and this file keeps
// them independent of the sidecar's own node_modules (see `resolve.alias` in vitest.config.mts and
// `paths` in tsconfig.json).
interface Page {
  getOriginalSize(): { originalWidth: number; originalHeight: number };
  render(options: {
    scale: number;
    render: (bitmap: { width: number; height: number; data: Uint8Array }) => Promise<Uint8Array>;
  }): Promise<{ data: Uint8Array }>;
  close(): void;
}
interface Document {
  getPageCount(): number;
  getPage(index: number): Page;
  destroy(): void;
}

export class PDFiumLibrary {
  static init(_options?: { disableBase64Warning?: boolean }): Promise<PDFiumLibrary> {
    throw new Error("Replaced by vi.mock in the tests");
  }
  loadDocument(_data: Uint8Array, _password?: string): Promise<Document> {
    throw new Error("Replaced by vi.mock in the tests");
  }
}
