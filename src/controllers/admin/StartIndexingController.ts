// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { JiraService } from "../../jira";
import type { SyncService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { requireJiraAdmin } from "./requireJiraAdmin";

/** "Index now": the same scan the hourly trigger starts, so an administrator does not have to wait. */
@injectable()
@resolver
export class StartIndexingController extends ActualResolver<{ started: boolean }> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.SyncService) private readonly sync: SyncService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.START_INDEXING;
  }

  @exceptionHandler()
  async response() {
    await requireJiraAdmin(this.jira);
    await this.sync.startDiscovery();
    return { started: true };
  }
}
