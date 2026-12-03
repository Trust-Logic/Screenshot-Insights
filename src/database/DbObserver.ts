// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { FORGE_SQL_ORM } from "./DbUtils";

/** Database time (ms) of one function run above which a warning with the query plans is logged. */
export const SLOW_DB_MS = 2000;
/** Above this a debug line is logged. */
export const NOTICE_DB_MS = 1000;

/**
 * Runs `run` and measures what its SQL queries cost (forge-sql-orm `executeWithMetadata`): the
 * total database time and the size of the answers. A run above SLOW_DB_MS logs a warning and the
 * plan of every query (EXPLAIN ANALYZE), so a slow query shows up in the Forge logs with its plan;
 * above NOTICE_DB_MS it logs a short debug line. The result of `run` is returned unchanged.
 */
export function withDbMetrics<T>(name: string, run: () => Promise<T>): Promise<T> {
  return FORGE_SQL_ORM.executeWithMetadata(
    run,
    async (totalDbExecutionTime, totalResponseSize, printQueriesWithPlan) => {
      if (totalDbExecutionTime > SLOW_DB_MS) {
        console.warn(
          `${name} has a high database time: ${totalDbExecutionTime} ms, ${totalResponseSize} bytes`,
        );
        await printQueriesWithPlan();
      } else if (totalDbExecutionTime > NOTICE_DB_MS) {
        console.debug(`${name} database time: ${totalDbExecutionTime} ms`);
      }
    },
  );
}
