// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { SimilarResult, SimilarService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { getIssueKey } from "./issueKey";

/** Issue panel: the images of other issues that look like the ones of this issue. */
@injectable()
@resolver
export class FindSimilarController extends ActualResolver<SimilarResult> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.SimilarService) private readonly similar: SimilarService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.FIND_SIMILAR;
  }

  @exceptionHandler()
  async response(req: Request): Promise<SimilarResult> {
    return this.similar.findSimilarMatches(getIssueKey(req));
  }
}
