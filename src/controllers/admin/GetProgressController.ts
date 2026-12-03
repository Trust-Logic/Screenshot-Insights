// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { JiraService } from "../../jira";
import type { Progress, ProgressService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { requireJiraAdmin } from "./requireJiraAdmin";

/**
 * Progress of the catch-up job, read from the tables. For Jira administrators only: the realtime
 * event only says "refresh", the page then asks for the state here.
 */
@injectable()
@resolver
export class GetProgressController extends ActualResolver<Progress> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.ProgressService) private readonly progress: ProgressService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.GET_PROGRESS;
  }

  @exceptionHandler()
  async response(): Promise<Progress> {
    await requireJiraAdmin(this.jira);
    return this.progress.getProgress();
  }
}
