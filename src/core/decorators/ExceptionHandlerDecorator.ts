// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { describeError } from "../utils/errorUtils";
import { isResolver } from "./ResolverDecorator";
import { isTrigger } from "./TriggerDecorator";

/**
 * For the `response` of a resolver: logs the failure with everything Forge SQL hides (see
 * describeError) and throws it again, so the page gets an error and shows it.
 */
export const exceptionHandler =
  () =>
  (_target: unknown, propertyKey: string, descriptor: PropertyDescriptor): PropertyDescriptor => {
    const original = descriptor.value;
    descriptor.value = async function (this: object, ...args: unknown[]) {
      if (!isResolver(this)) {
        throw new Error("@exceptionHandler can be used only with @resolver");
      }
      try {
        return await original.apply(this, args);
      } catch (e) {
        console.error(`The resolver ${propertyKey} failed: ${describeError(e).details}`);
        throw e;
      }
    };
    return descriptor;
  };

/**
 * For the `handler` of a trigger or a queue consumer: logs the failure and throws it again, so
 * Forge marks the run as failed (a queue then retries it).
 */
export const exceptionHandlerTrigger =
  (what: string) =>
  (_target: unknown, _propertyKey: string, descriptor: PropertyDescriptor): PropertyDescriptor => {
    const original = descriptor.value;
    descriptor.value = async function (this: object, ...args: unknown[]) {
      if (!isTrigger(this)) {
        throw new Error("@exceptionHandlerTrigger can be used only with @trigger");
      }
      try {
        return await original.apply(this, args);
      } catch (e) {
        console.error(`${what}: ${describeError(e).details}`);
        throw e;
      }
    };
    return descriptor;
  };
