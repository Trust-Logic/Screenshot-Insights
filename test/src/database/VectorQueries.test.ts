import { beforeEach, describe, expect, it, vi } from "vitest";

// A real Drizzle query builder whose driver only records the SQL it is asked to run.
const driver = vi.hoisted(() => ({
  calls: [] as { sql: string; params: unknown[] }[],
  rows: [] as unknown[][],
}));
vi.mock("../../../src/database/DbUtils", async () => {
  const { drizzle } = await import("drizzle-orm/mysql-proxy");
  const db = drizzle(async (sql, params) => {
    driver.calls.push({ sql, params });
    return { rows: driver.rows };
  });
  return { FORGE_SQL_ORM: { getDrizzleQueryBuilder: () => db } };
});

import { nearestChunkRows, nearestImageRows } from "../../../src/database/VectorQueries";

const since = new Date("2026-08-30T00:00:00Z");
const vector = [0.1, 0.2, 0.3];

beforeEach(() => {
  driver.calls.length = 0;
  driver.rows = [];
});

describe.each([
  ["nearestChunkRows", nearestChunkRows, "recent_chunk", "image_chunk"],
  ["nearestImageRows", nearestImageRows, "recent_image", "image_index"],
])("%s", (_name, nearest, cte, table) => {
  it("returns the rows the query gives, nearest first", async () => {
    driver.rows = [
      ["a", 0.1],
      ["b", 0.4],
    ];
    expect(await nearest(vector, since, 5, "KEY-1")).toEqual([
      { attachmentId: "a", distance: 0.1 },
      { attachmentId: "b", distance: 0.4 },
    ]);
  });

  it("filters first (a CTE on created_at and the excluded issue), then ranks by distance", async () => {
    await nearest(vector, since, 7, "KEY-1");
    const { sql, params } = driver.calls[0];
    const filter = `with \`${cte}\` as (select \`attachment_id\`, \`embedding\` from \`${table}\` where (\`${table}\`.\`created_at\` >= ? and \`${table}\`.\`issue_key\` <> ?))`;
    expect(sql.startsWith(filter)).toBe(true);
    // the vector distance is only computed over the CTE, never over the table
    expect(sql).toContain(`VEC_COSINE_DISTANCE(\`${cte}\`.\`embedding\`, VEC_FROM_TEXT(?))`);
    expect(sql).toContain(`from \`${cte}\` order by distance asc limit 7`);
    expect(params[0]).toMatch(/^2026-08-30 \d\d:\d\d:\d\d\.000$/);
    expect(params[1]).toBe("KEY-1");
    expect(params[2]).toBe("[0.1,0.2,0.3]");
  });

  it("does not exclude an issue when none is given", async () => {
    await nearest(vector, since, 7);
    const { sql, params } = driver.calls[0];
    expect(sql).not.toContain("issue_key");
    expect(params[0]).toMatch(/^2026-08-30/);
    expect(params).toHaveLength(2);
  });
});
