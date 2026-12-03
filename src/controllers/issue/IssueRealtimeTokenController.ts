// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { JiraService } from "../../jira";
import type { IssueEventsService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { getIssueKey } from "./issueKey";

/**
 * The token that lets the panel of this issue follow its matches live (subscribe, this issue
 * only). Only a user who can see the issue gets one: the issue is loaded as the user.
 */
@injectable()
@resolver
export class IssueRealtimeTokenController extends ActualResolver<unknown> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.IssueEventsService)
    private readonly events: IssueEventsService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.GET_ISSUE_REALTIME_TOKEN;
  }

  @exceptionHandler()
  async response(req: Request): Promise<unknown> {
    const issueKey = getIssueKey(req);
    if (!(await this.jira.fetchIssueSummary(issueKey))) {
      throw new Error("You cannot see this issue");
    }
    return this.events.signIssueSubscribeToken(issueKey);
  }
}
