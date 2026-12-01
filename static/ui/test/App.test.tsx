import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/SimilarImages", () => ({ SimilarImages: () => <div>similar images</div> }));

import { App } from "../src/App";

describe("App", () => {
  it("is the similar-images panel", () => {
    render(<App />);
    expect(screen.getByText("similar images")).toBeInTheDocument();
  });
});
