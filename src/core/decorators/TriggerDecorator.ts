// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import "reflect-metadata";

/**
 * Marks a class as the handler of a trigger, a scheduled trigger, an event consumer or a Rovo
 * action: it must have a `handler` method.
 */
export const trigger = <T extends new (...args: any[]) => any>(ctor: T): T => {
  if (typeof ctor.prototype?.handler !== "function") {
    throw new Error(
      `@trigger can be used only on a class with a handler method (got: ${ctor.name})`,
    );
  }
  Reflect.defineMetadata("__isTrigger", true, ctor);
  return ctor;
};

export const isTrigger = (target: object): boolean =>
  Boolean(Reflect.getMetadata("__isTrigger", target.constructor));
