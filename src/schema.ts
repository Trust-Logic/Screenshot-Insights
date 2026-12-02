// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import Resolver, { Request } from "@forge/resolver";
import { kvs } from "@forge/kvs";
import { applySchemaMigrations } from "forge-sql-orm";
import migration, { MIGRATION_VERSION } from "./migration";

/**
 * The event `avi:forge:installed:app` can come late, so the first calls to the app may find no
 * tables. The version of the schema that was applied is kept in KVS, and every entry point of the
 * app that reads the database first makes sure that it is the latest one: if it is not, the
 * migrations are applied right there (they only do what is still missing, so it is safe to repeat).
 * While that does not work yet, a resolver answers INSTALLING and the page shows a spinner.
 */
const VERSION_KEY = "schema_version";

/** What a resolver answers while the app is being installed; the page keeps a spinner and asks again. */
export const INSTALLING = { installing: true } as const;

let known = false;
let applying: Promise<void> | null = null;

/** Applies the migrations when KVS does not say that the schema is the latest. Throws if that fails. */
export function ensureSchema(): Promise<void> {
  if (known) return Promise.resolve();
  applying ??= (async () => {
    if (Number(await kvs.get<number | string>(VERSION_KEY)) !== MIGRATION_VERSION) {
      const response = await applySchemaMigrations(migration);
      // forge-sql-orm reports a failed migration as a 500 response, it does not throw
      if (response.statusCode !== 200) {
        throw new Error(`The schema migration failed (${response.statusCode}): ${response.body}`);
      }
      await kvs.set(VERSION_KEY, MIGRATION_VERSION);
    }
    known = true;
  })().finally(() => {
    applying = null;
  });
  return applying;
}

/** The schema is ready (it was made ready just now, if need be). False while the install is not done. */
export async function schemaReady(): Promise<boolean> {
  try {
    await ensureSchema();
    return true;
  } catch (e) {
    console.warn("The schema is not ready yet:", e instanceof Error ? e.message : e);
    return false;
  }
}

/** A resolver whose every function first makes sure that the schema is ready, else answers INSTALLING. */
export function guardedResolver(resolver: Resolver): Resolver {
  const define = resolver.define.bind(resolver);
  resolver.define = ((name: string, callback: (req: Request) => unknown) =>
    define(name, async (req: Request) =>
      (await schemaReady()) ? callback(req) : INSTALLING,
    )) as Resolver["define"];
  return resolver;
}
