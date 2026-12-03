// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { SearchResponse, SearchService } from "../../services";
import { ActualResolver } from "../ActualResolver";

const MAX_QUERY_CHARS = 200;

/** Global page: search by the words typed by the user. */
@injectable()
@resolver
export class SearchTextController extends ActualResolver<SearchResponse> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.SearchService) private readonly search: SearchService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.SEARCH_TEXT;
  }

  @exceptionHandler()
  async response(req: Request<{ query: string }>): Promise<SearchResponse> {
    return this.search.searchByText(String(req.payload.query ?? "").slice(0, MAX_QUERY_CHARS));
  }
}
