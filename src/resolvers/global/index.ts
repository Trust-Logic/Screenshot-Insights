// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import Resolver from "@forge/resolver";
import { APP_BINDINGS } from "../../bindings";
import { FORGE_INJECTION_TOKENS } from "../../constants";
import { SearchImageController, SearchTextController } from "../../controllers";
import { withContainer } from "../../core/decorators";

const GLOBAL_BINDINGS = [
  ...APP_BINDINGS,
  { name: FORGE_INJECTION_TOKENS.SearchTextController, bind: SearchTextController },
  { name: FORGE_INJECTION_TOKENS.SearchImageController, bind: SearchImageController },
] as const;

/** Global page "Document search": its own function, it loads the models (embeddings, OCR). */
export const global = withContainer(...GLOBAL_BINDINGS)((container, resolver: Resolver) => {
  container
    .get<SearchTextController>(FORGE_INJECTION_TOKENS.SearchTextController)
    .register(resolver, container);
  container
    .get<SearchImageController>(FORGE_INJECTION_TOKENS.SearchImageController)
    .register(resolver, container);
});
