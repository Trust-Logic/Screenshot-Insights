import { Container, inject, injectable } from "inversify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  diContainer,
  exceptionHandler,
  exceptionHandlerTrigger,
  isResolver,
  isTrigger,
  resolver,
  trigger,
  withDiContainer,
  withContainer,
} from "../../../../src/core/decorators";

beforeEach(() => vi.spyOn(console, "error").mockImplementation(() => undefined));

@injectable()
class Dep {
  value = 42;
}
@injectable()
class User {
  constructor(@inject("Dep") readonly dep: Dep) {}
}

describe("withContainer", () => {
  it("gives the handler a container with the bindings, then its own arguments", () => {
    const handler = withContainer(
      { name: "Dep", bind: Dep },
      { name: "User", bind: User },
    )((c: Container, n: number) => c.get<User>("User").dep.value + n);
    expect(handler(1)).toBe(43);
  });

  it("makes a new container for every call", () => {
    const seen: Container[] = [];
    const handler = withContainer({ name: "Dep", bind: Dep })((c: Container) => seen.push(c));
    handler();
    handler();
    expect(seen[0]).not.toBe(seen[1]);
  });
});

describe("diContainer and withDiContainer", () => {
  class Service {
    @diContainer({ name: "Dep", bind: Dep })
    private readonly _container!: Container;

    @withDiContainer("_container")
    async run(): Promise<number> {
      return this._container.get<Dep>("Dep").value;
    }

    @withDiContainer("_container")
    sync(): number {
      return this._container.get<Dep>("Dep").value;
    }

    peek = () => this._container;
  }

  it("has the container during a call, also an async one, and removes it afterwards", async () => {
    const service = new Service();
    expect(await service.run()).toBe(42);
    expect(service.sync()).toBe(42);
    expect(service.peek()).toBeUndefined();
  });
});

describe("resolver", () => {
  it("marks a class that has a response method", () => {
    @resolver
    class Good {
      async response() {
        return 1;
      }
    }
    expect(isResolver(new Good())).toBe(true);
    expect(isResolver(new Dep())).toBe(false);
  });

  it("refuses a class without a response method", () => {
    expect(() => resolver(class Bad {})).toThrow("@resolver can be used only");
  });
});

describe("trigger", () => {
  it("marks a class that has a handler method", () => {
    @trigger
    class Good {
      async handler() {}
    }
    expect(isTrigger(new Good())).toBe(true);
    expect(isTrigger(new Dep())).toBe(false);
  });

  it("refuses a class without a handler method", () => {
    expect(() => trigger(class Bad {})).toThrow("@trigger can be used only");
  });
});

describe("exceptionHandler", () => {
  @resolver
  class Res {
    constructor(private readonly fail: boolean) {}
    @exceptionHandler()
    async response() {
      if (this.fail) throw new Error("boom");
      return "ok";
    }
  }
  class NotRes {
    @exceptionHandler()
    async response() {
      return 1;
    }
  }

  it("passes the answer through", async () => {
    expect(await new Res(false).response()).toBe("ok");
  });

  it("logs the failure and throws it again", async () => {
    await expect(new Res(true).response()).rejects.toThrow("boom");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });

  it("works only on a resolver", async () => {
    await expect(new NotRes().response()).rejects.toThrow("only with @resolver");
  });
});

describe("exceptionHandlerTrigger", () => {
  @trigger
  class Trig {
    constructor(private readonly fail: boolean) {}
    @exceptionHandlerTrigger("The trigger failed")
    async handler(n: number) {
      if (this.fail) throw new Error("boom");
      return n * 2;
    }
  }
  class NotTrig {
    @exceptionHandlerTrigger("x")
    async handler() {
      return 1;
    }
  }

  it("passes the arguments and the answer through", async () => {
    expect(await new Trig(false).handler(2)).toBe(4);
  });

  it("logs the failure with the text and throws it again, so Forge marks the run as failed", async () => {
    await expect(new Trig(true).handler(1)).rejects.toThrow("boom");
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("The trigger failed: boom"));
  });

  it("works only on a trigger", async () => {
    await expect(new NotTrig().handler()).rejects.toThrow("only with @trigger");
  });
});
