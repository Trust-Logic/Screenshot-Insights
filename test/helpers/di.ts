// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import "reflect-metadata";
import { injectable } from "inversify";

/**
 * Bindings for a container whose services are hand-written fakes: `fakes` maps the name of an
 * injection token (FORGE_INJECTION_TOKENS) to the object that stands in for the service.
 */
export function fakeBindings(fakes: Record<string, object>) {
  return Object.entries(fakes).map(([name, fake]) => {
    @injectable()
    class Fake {
      constructor() {
        return fake;
      }
    }
    return { name: Symbol.for(name), bind: Fake };
  });
}
