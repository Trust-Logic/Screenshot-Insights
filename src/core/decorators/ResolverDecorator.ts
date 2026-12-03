// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import "reflect-metadata";

/** Marks a class as a resolver controller (it must have a `response` method). */
export const resolver = <T extends new (...args: any[]) => any>(constructor: T): T => {
  if (typeof constructor.prototype?.response !== "function") {
    throw new Error(`@resolver can be used only on an ActualResolver (got: ${constructor.name})`);
  }
  Reflect.defineMetadata("__isResolver", true, constructor);
  return constructor;
};

export const isResolver = (target: object): boolean =>
  Boolean(Reflect.getMetadata("__isResolver", target.constructor));
