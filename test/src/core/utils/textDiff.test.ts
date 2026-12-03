import { describe, expect, it } from "vitest";
import {
  chunkTexts,
  compareIndexed,
  cosine,
  isRelevantMatch,
  embeddingInput,
  extractErrorTokens,
  tokenize,
} from "../../../../src/core/utils/textDiff";

const page = "dashboard project settings billing invoices members permissions audit export";
const words = (text: string) => text.split(" ");

describe("tokenize", () => {
  it("lower-cases and keeps only word-like tokens of 3+ characters", () => {
    expect(tokenize("Error: Payment FAILED! ok x 12 /api/v1")).toEqual([
      "error:",
      "payment",
      "failed",
      "api/v1",
    ]);
  });

  it("returns an empty list when there are no words", () => {
    expect(tokenize("-- !! ?? a b")).toEqual([]);
    expect(tokenize("")).toEqual([]);
  });

  it("builds the embedding input from the tokens", () => {
    expect(embeddingInput("Hello,  WORLD ##")).toBe("hello world");
  });
});

describe("cosine", () => {
  it("is the dot product of normalised vectors", () => {
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([0.6, 0.8], [0.8, 0.6])).toBeCloseTo(0.96);
  });
});

describe("extractErrorTokens", () => {
  it("keeps only the lines that look like an error message", () => {
    const text = "Welcome back\nError 500: Something went wrong\nProfile settings";
    expect(extractErrorTokens(text)).toEqual(tokenize("Error 500: Something went wrong"));
  });

  it("is empty when no line looks like an error", () => {
    expect(extractErrorTokens("Welcome back\nProfile settings")).toEqual([]);
  });
});

describe("chunkTexts", () => {
  it("keeps a short text as one chunk", () => {
    expect(chunkTexts("one two three")).toEqual(["one two three"]);
  });

  it("adds four quarters to a long text", () => {
    const tokens = Array.from({ length: 16 }, (_, i) => `w${i}`).join(" ");
    const chunks = chunkTexts(tokens);
    expect(chunks).toHaveLength(5);
    expect(chunks[0]).toBe(tokens);
    expect(chunks.slice(1).map((c) => words(c).length)).toEqual([4, 4, 4, 4]);
    expect(chunks.slice(1).join(" ")).toBe(tokens);
  });
});

describe("compareIndexed", () => {
  const same = { tokens: page, errorTokens: "" };

  it("calls identical text with a close embedding the same screen", () => {
    const match = compareIndexed(same, same, 0.98);
    expect(match.verdict).toBe("same");
    expect(match.wordOverlap).toBe(1);
    expect(match.removed).toEqual([]);
    expect(match.added).toEqual([]);
  });

  it("calls different text different", () => {
    const other = {
      tokens: "login password forgot register welcome email account",
      errorTokens: "",
    };
    expect(compareIndexed(same, other, 0.2).verdict).toBe("different");
  });

  it("calls partly similar text similar", () => {
    const other = {
      tokens: `${words(page).slice(0, 5).join(" ")} reports teams roles labels`,
      errorTokens: "",
    };
    const match = compareIndexed(same, other, 0.8, false);
    expect(match.verdict).toBe("similar");
  });

  it("reports removed and added words", () => {
    const changed = { tokens: page.replace("billing", "payments"), errorTokens: "" };
    const match = compareIndexed(same, changed, 0.95);
    expect(match.removed).toEqual(["billing"]);
    expect(match.added).toEqual(["payments"]);
  });

  it("skips the word diff when asked", () => {
    const changed = { tokens: page.replace("billing", "payments"), errorTokens: "" };
    const match = compareIndexed(same, changed, 0.95, false);
    expect(match.removed).toEqual([]);
    expect(match.added).toEqual([]);
  });

  it("treats a crop of a page as the same screen", () => {
    const crop = { tokens: words(page).slice(0, 8).join(" "), errorTokens: "" };
    const match = compareIndexed(crop, same, 0.4, false, 0.8);
    expect(match.verdict).toBe("same");
    expect(match.containment).toBe(1);
  });

  it("does not call a tiny text a crop", () => {
    const tiny = { tokens: "dashboard project settings", errorTokens: "" };
    const match = compareIndexed(tiny, same, 0.4, false, 0.8);
    expect(match.verdict).toBe("different");
  });

  it("accepts a crop without the embedding when its words and word pairs are contained", () => {
    const crop = { tokens: words(page).slice(0, 8).join(" "), errorTokens: "" };
    expect(compareIndexed(crop, same, 0.1, false, 0).verdict).toBe("same");
  });

  it("recognises the same error text", () => {
    const a = {
      tokens: "login form email password",
      errorTokens: "error 500 something went wrong",
    };
    const b = {
      tokens: "invoice table amount date",
      errorTokens: "error 500 something went wrong",
    };
    const match = compareIndexed(a, b, 0.65, false);
    expect(match.sameError).toBe(true);
    expect(match.errorOverlap).toBe(1);
    expect(match.verdict).toBe("similar");
  });

  it("has no error overlap when one image shows no error", () => {
    const a = { tokens: page, errorTokens: "error 500" };
    const match = compareIndexed(a, same, 0.9, false);
    expect(match.errorOverlap).toBeNull();
    expect(match.sameError).toBe(false);
  });

  it("keeps the similarity it was given", () => {
    expect(compareIndexed(same, same, 0.42, false).semanticSimilarity).toBe(0.42);
  });
});

describe("isRelevantMatch: the rule of the panel and of the notification of related issues", () => {
  const page = "dashboard project settings billing invoices members permissions audit export";
  const other = "login password forgot register welcome email account profile avatar";

  it("accepts a strong match", () => {
    const match = compareIndexed(
      { tokens: page, errorTokens: "" },
      { tokens: page, errorTokens: "" },
      0.98,
      false,
    );
    expect(isRelevantMatch(match)).toBe(true);
  });

  it("accepts the same error text on another screen", () => {
    const a = {
      tokens: "login form email password",
      errorTokens: "error 500 something went wrong",
    };
    const b = {
      tokens: "invoice table amount date",
      errorTokens: "error 500 something went wrong",
    };
    expect(isRelevantMatch(compareIndexed(a, b, 0.65, false))).toBe(true);
  });

  it("refuses a different screen", () => {
    const match = compareIndexed(
      { tokens: page, errorTokens: "" },
      { tokens: other, errorTokens: "" },
      0.2,
      false,
    );
    expect(isRelevantMatch(match)).toBe(false);
  });

  it("refuses a 'similar' that is not close enough: the same app, the same menu", () => {
    const partly = {
      tokens: `${page.split(" ").slice(0, 5).join(" ")} reports teams roles labels`,
      errorTokens: "",
    };
    const match = compareIndexed({ tokens: page, errorTokens: "" }, partly, 0.8, false);
    expect(match.verdict).toBe("similar");
    expect(isRelevantMatch(match)).toBe(false);
  });

  it("accepts a 'similar' with a close embedding (0.85 and over)", () => {
    const partly = {
      tokens: `${page.split(" ").slice(0, 5).join(" ")} reports teams roles labels`,
      errorTokens: "",
    };
    const match = compareIndexed({ tokens: page, errorTokens: "" }, partly, 0.9, false);
    expect(match.verdict).toBe("similar");
    expect(isRelevantMatch(match)).toBe(true);
  });
});
