// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { SearchResponse, SearchService } from "../../services";
import { ActualResolver } from "../ActualResolver";

const MAX_QUERY_IMAGE_BYTES = 6 * 1024 * 1024;

/** Global page: search by an image that the user pasted or dropped. */
@injectable()
@resolver
export class SearchImageController extends ActualResolver<SearchResponse> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.SearchService) private readonly search: SearchService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.SEARCH_IMAGE;
  }

  @exceptionHandler()
  async response(req: Request<{ imageBase64: string }>): Promise<SearchResponse> {
    const image = Buffer.from(String(req.payload.imageBase64 ?? ""), "base64");
    if (image.length === 0 || image.length > MAX_QUERY_IMAGE_BYTES) {
      throw new Error("Use an image up to 6 MB");
    }
    return this.search.searchByImage(image);
  }
}
