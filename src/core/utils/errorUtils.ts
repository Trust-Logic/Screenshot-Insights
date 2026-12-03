// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

type ForgeSqlError = Error & {
  code?: string;
  query?: string;
  cause?: Error & { code?: string; context?: { debug?: unknown } };
};

const MAX_MESSAGE_CHARS = 600;

/** The message shown on the admin page for any failure of an SQL query: never the SQL itself. */
const SQL_FAILED_MESSAGE = "An SQL query failed";

/** A failed Forge SQL / Drizzle query (they carry the query, or an SQL error code). */
const isSqlError = (error: unknown): boolean => {
  const e = error as ForgeSqlError;
  return (
    typeof e?.query === "string" ||
    /^Failed query:/i.test(String(e?.message ?? "")) ||
    String(e?.code ?? "").startsWith("SQL_") ||
    String(e?.cause?.code ?? "").startsWith("SQL_")
  );
};

/**
 * `message` is for the admin page: the reason, but for a failed SQL query only that it failed
 * (the query and the database's answer stay out of the page). `details` is for the log and has
 * everything, including what Forge SQL hides: its errors say only "Unknown SQL execution error"
 * and keep the real reason in `cause.context.debug`, which a plain log prints as `[Object]`.
 */
export function describeError(error: unknown): { message: string; details: string } {
  const e = error as ForgeSqlError;
  const reason = e?.cause ?? e;
  const base = reason instanceof Error ? reason.message : String(error);
  const code = reason?.code ? `${reason.code}: ` : "";
  const debug = e?.cause?.context?.debug;
  const debugText = debug === undefined ? "" : ` (${JSON.stringify(debug)})`;
  const full = `${code}${base}${debugText}`;
  const query = typeof e?.query === "string" ? `\nquery: ${e.query}` : "";
  return {
    message: isSqlError(error) ? SQL_FAILED_MESSAGE : full.slice(0, MAX_MESSAGE_CHARS),
    details: `${full.slice(0, MAX_MESSAGE_CHARS)}${query}`,
  };
}
