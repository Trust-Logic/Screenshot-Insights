// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import "reflect-metadata";
import { Container } from "inversify";

type Token = string | symbol;
type Ctor<T> = new (...args: any[]) => T;

export type Binding<T = any> = {
  name: Token;
  bind: Ctor<T>;
};

const newContainer = (bindings: readonly Binding[]): Container => {
  const container = new Container();
  for (const b of bindings) container.bind(b.name as any).to(b.bind as any);
  return container;
};

/**
 * Function wrapper (works with `export const handler = ...`): a container with the bindings is
 * made per call and given to the handler as the first argument, then the call's own arguments.
 */
export function withContainer(...bindings: readonly Binding[]) {
  return function <TArgs extends any[], TResult>(
    handler: (container: Container, ...args: TArgs) => TResult,
  ): (...args: TArgs) => TResult {
    return (...args: TArgs) => handler(newContainer(bindings), ...args);
  };
}

const DI_META = "__di_bindings__";

/** Property decorator: stores the bindings on the class constructor for a given field. */
export function diContainer(...bindings: readonly Binding[]) {
  return function (target: any, propertyKey: string | symbol) {
    const ctor = target.constructor;
    if (!ctor[DI_META]) ctor[DI_META] = new Map<string | symbol, readonly Binding[]>();
    (ctor[DI_META] as Map<string | symbol, readonly Binding[]>).set(propertyKey, bindings);
  };
}

/**
 * Method decorator: makes a container per call from the bindings of `@diContainer(field)`, and
 * puts it into `this[field]` until the call (a promise too) has finished.
 */
export function withDiContainer(field: string | symbol = "_container") {
  return function <TFunc extends (...args: any[]) => any>(
    target: any,
    _methodKey: string | symbol,
    descriptor: TypedPropertyDescriptor<TFunc>,
  ) {
    const original = descriptor.value!;
    descriptor.value = function (this: any, ...args: Parameters<TFunc>) {
      const map: Map<string | symbol, readonly Binding[]> | undefined = target.constructor[DI_META];
      const previous = this[field];
      this[field] = newContainer(map?.get(field) ?? []);
      const result = original.apply(this, args);
      if (result && typeof result.then === "function") {
        return (result as Promise<unknown>).finally(() => {
          this[field] = previous;
        }) as ReturnType<TFunc>;
      }
      this[field] = previous;
      return result;
    } as TFunc;
    return descriptor;
  };
}
