import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Muted, Note, ResultBox } from "../src/ui";

describe("Note", () => {
  it("shows a message with its title", () => {
    render(
      <Note tone="error" title="Something went wrong">
        Details here
      </Note>,
    );
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText("Details here")).toBeInTheDocument();
  });

  it("shows just a spinner and the title while loading without details", () => {
    render(<Note loading title="Loading…" />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("keeps the message and adds a spinner while loading with details", () => {
    render(
      <Note loading title="Reading…">
        Details
      </Note>,
    );
    expect(screen.getByText("Reading…")).toBeInTheDocument();
    expect(screen.getByText("Details")).toBeInTheDocument();
  });
});

describe("ResultBox", () => {
  it("shows the title and the content", () => {
    render(
      <ResultBox title="KEY-1 · Checkout fails" good>
        <span>content</span>
      </ResultBox>,
    );
    expect(screen.getByText("KEY-1 · Checkout fails")).toBeInTheDocument();
    expect(screen.getByText("content")).toBeInTheDocument();
  });

  it("works for a result that is not a confident match", () => {
    render(
      <ResultBox title="weak">
        <span>x</span>
      </ResultBox>,
    );
    expect(screen.getByText("weak")).toBeInTheDocument();
  });
});

describe("Muted", () => {
  it("renders its text", () => {
    render(<Muted>quiet</Muted>);
    expect(screen.getByText("quiet")).toBeInTheDocument();
  });
});
