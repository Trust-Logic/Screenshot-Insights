// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import Resolver, { Request } from "@forge/resolver";
import { Container } from "inversify";
import { FORGE_INJECTION_TOKENS } from "../constants";
import type { SchemaService } from "../services/SchemaService";
import { INSTALLING } from "../services/SchemaService";

/**
 * A resolver function of a page. `register` defines it on a Forge Resolver; every call first makes
 * sure that the schema is ready (the install event can come late) and answers INSTALLING while
 * it is not, so the page shows a spinner and asks again.
 */
export abstract class ActualResolver<T = unknown> {
  abstract functionName(): string;
  abstract response(req: Request<any>): Promise<T>;

  register(resolver: Resolver, container: Container): void {
    resolver.define(this.functionName(), async (req: Request) => {
      const schema = container.get<SchemaService>(FORGE_INJECTION_TOKENS.SchemaService);
      return (await schema.isReady()) ? this.response(req) : INSTALLING;
    });
  }
}
