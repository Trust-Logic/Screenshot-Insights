// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { JiraService } from "../../jira";
import type { ProgressService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { requireJiraAdmin } from "./requireJiraAdmin";

/**
 * The token that lets this administrator follow the progress live (subscribe only). Without it
 * nobody can subscribe to the signed channel.
 */
@injectable()
@resolver
export class AdminRealtimeTokenController extends ActualResolver<unknown> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.ProgressService) private readonly progress: ProgressService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.GET_ADMIN_REALTIME_TOKEN;
  }

  @exceptionHandler()
  async response(): Promise<unknown> {
    await requireJiraAdmin(this.jira);
    return this.progress.signSubscribeToken();
  }
}
