// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

/**
 * A stand-in for `forgeSQL`: every query is a chainable proxy that records its steps and, when
 * awaited, resolves to the next prepared result (an Error is thrown instead).
 */

export interface Step {
  name: string;
  args: unknown[];
}
export interface RecordedQuery {
  /** The first call: select, insert, update, delete, with ... */
  op: string;
  steps: Step[];
}

let results: unknown[] = [];
let queries: RecordedQuery[] = [];

const chain = (op: string, args: unknown[]) => {
  const query: RecordedQuery = { op, steps: [{ name: op, args }] };
  queries.push(query);
  const proxy: unknown = new Proxy(() => undefined, {
    get(_target, prop) {
      if (prop === "then") {
        const next = results.shift() ?? [];
        return (resolve: (v: unknown) => void, reject: (e: unknown) => void) =>
          next instanceof Error ? reject(next) : resolve(next);
      }
      return (...a: unknown[]) => {
        query.steps.push({ name: String(prop), args: a });
        return proxy;
      };
    },
  });
  return proxy;
};

export const forgeSQL = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === "$with")
        return () => ({ as: () => ({ attachmentId: "cte-a", embedding: "cte-e" }) });
      if (prop === "getDrizzleQueryBuilder") return () => forgeSQL;
      return (...args: unknown[]) => chain(String(prop), args);
    },
  },
) as Record<string, (...args: unknown[]) => unknown>;

/** Prepares the results of the next queries, in the order they are awaited. */
export function setDbResults(...next: unknown[]): void {
  results = [...next];
  queries = [];
}

export const recordedQueries = (): RecordedQuery[] => queries;

export const stepArgs = (query: RecordedQuery, name: string): unknown[] | undefined =>
  query.steps.find((s) => s.name === name)?.args;
