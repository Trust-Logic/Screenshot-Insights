import { describe, expect, it } from "vitest";
import { describeError } from "../../../../src/core/utils/errorUtils";

describe("describeError", () => {
  // what Forge SQL throws: the reason is only in cause.context.debug
  const forgeSqlError = () =>
    Object.assign(new Error("Failed query: select ... limit ?"), {
      query: "select `attachment_id` from `index_task` limit ?",
      cause: Object.assign(new Error("Unknown SQL execution error"), {
        code: "SQL_EXECUTION_ERROR",
        context: { debug: { sqlMessage: "You have an error in your SQL syntax near '?'" } },
      }),
    });

  it("says only that an SQL query failed, with no SQL and no database answer, for the page", () => {
    const { message } = describeError(forgeSqlError());
    expect(message).toBe("An SQL query failed");
    for (const hidden of [
      "index_task",
      "select",
      "limit",
      "syntax",
      "SQL_EXECUTION_ERROR",
      "Unknown",
    ]) {
      expect(message).not.toContain(hidden);
    }
  });

  it("keeps the code, the debug field and the query for the log", () => {
    const { details } = describeError(forgeSqlError());
    expect(details).toContain("SQL_EXECUTION_ERROR");
    expect(details).toContain("Unknown SQL execution error");
    expect(details).toContain("You have an error in your SQL syntax near '?'");
    expect(details).toContain("query: select `attachment_id` from `index_task` limit ?");
  });

  it.each([
    [
      "a Drizzle error that carries the query",
      Object.assign(new Error("boom"), { query: "select 1" }),
    ],
    ["a message that starts with 'Failed query:'", new Error("Failed query: select 1")],
    [
      "an error code that starts with SQL_",
      Object.assign(new Error("x"), { code: "SQL_QUERY_TIMEOUT" }),
    ],
    [
      "a cause with an SQL_ code",
      Object.assign(new Error("x"), {
        cause: Object.assign(new Error("y"), { code: "SQL_EXECUTION_ERROR" }),
      }),
    ],
  ])("treats %s as an SQL failure", (_name, error) => {
    expect(describeError(error).message).toBe("An SQL query failed");
  });

  it("does not hide a failure that has nothing to do with SQL", () => {
    expect(describeError(new Error("Failed to search issues: 400")).message).toBe(
      "Failed to search issues: 400",
    );
    expect(describeError(new Error("OCR worker crashed")).message).toBe("OCR worker crashed");
  });

  it("describes a plain error by its message", () => {
    expect(describeError(new Error("network down"))).toEqual({
      message: "network down",
      details: "network down",
    });
  });

  it("describes a value that is not an error", () => {
    expect(describeError("odd").message).toBe("odd");
  });

  it("keeps the message short", () => {
    expect(describeError(new Error("x".repeat(5000))).message).toHaveLength(600);
  });
});
