// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";
import { createInterface } from "node:readline";

/** The `Ai` of src/ai.ts, answered by the real sidecar process (test/helpers/sidecarServer.mjs). */
export interface RealAi {
  recognizeTexts(images: Buffer[]): Promise<string[]>;
  getVector(text: string): Promise<number[]>;
  rerank(query: string, texts: string[]): Promise<number[]>;
  close(): void;
}

/** Starts the sidecar built by the vitest global setup and waits until its models are loaded. */
export async function startRealAi(): Promise<RealAi> {
  const child: ChildProcess = spawn("node", [resolve(import.meta.dirname, "sidecarServer.mjs")], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let next = 0;
  let ready: () => void;
  let failed: (e: Error) => void;
  const started = new Promise<void>((res, rej) => {
    ready = res;
    failed = rej;
  });
  child.on("exit", (code) => {
    const error = new Error(`the sidecar stopped (exit code ${code})`);
    failed(error);
    for (const request of pending.values()) request.reject(error);
  });
  createInterface({ input: child.stdout! }).on("line", (line) => {
    if (!line.startsWith("@@")) return;
    if (line === "@@ready") return ready();
    const message = JSON.parse(line.slice(2)) as { id: number; result?: unknown; error?: string };
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error !== undefined) request?.reject(new Error(message.error));
    else request?.resolve(message.result);
  });
  await started;

  const ask = <T>(request: Record<string, unknown>) =>
    new Promise<T>((res, rej) => {
      const id = ++next;
      pending.set(id, { resolve: res as (v: unknown) => void, reject: rej });
      child.stdin!.write(`${JSON.stringify({ id, ...request })}\n`);
    });
  return {
    recognizeTexts: (images) =>
      Promise.all(
        images.map((image) => ask<string>({ op: "ocr", base64: image.toString("base64") })),
      ),
    getVector: (text) => ask<number[]>({ op: "embed", text }),
    rerank: (query, texts) => ask<number[]>({ op: "rerank", query, texts }),
    close: () => child.kill(),
  };
}
