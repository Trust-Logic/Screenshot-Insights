// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Container } from "inversify";
import { describe, expect, it, vi } from "vitest";
import { FORGE_INJECTION_TOKENS } from "../../../src/constants";
import { ActualResolver } from "../../../src/controllers";
import { INSTALLING } from "../../../src/services/SchemaService";

class Echo extends ActualResolver<string> {
  readonly answer = vi.fn(async (req: { payload: string }) => `echo ${req.payload}`);
  functionName() {
    return "echo";
  }
  response(req: never) {
    return this.answer(req);
  }
}

const setup = (ready: boolean) => {
  const container = new Container();
  container
    .bind(FORGE_INJECTION_TOKENS.SchemaService)
    .toConstantValue({ isReady: async () => ready });
  const define = vi.fn();
  const resolver = new Echo();
  resolver.register({ define } as never, container);
  const [name, callback] = define.mock.calls[0];
  return { name, callback: callback as (req: unknown) => Promise<unknown>, resolver };
};

describe("ActualResolver", () => {
  it("defines the function under its name and answers when the schema is ready", async () => {
    const { name, callback, resolver } = setup(true);
    expect(name).toBe("echo");
    expect(await callback({ payload: "hi" })).toBe("echo hi");
    expect(resolver.answer).toHaveBeenCalled();
  });

  it("answers INSTALLING and does not run while the schema is not ready", async () => {
    const { callback, resolver } = setup(false);
    expect(await callback({ payload: "hi" })).toBe(INSTALLING);
    expect(INSTALLING).toEqual({ installing: true });
    expect(resolver.answer).not.toHaveBeenCalled();
  });
});
