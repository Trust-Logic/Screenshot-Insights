// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { SyncService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { getIssueKey } from "./issueKey";

/** Issue panel: "scan this issue" puts it on the index queue. */
@injectable()
@resolver
export class ScanIssueController extends ActualResolver<void> {
  constructor(@inject(FORGE_INJECTION_TOKENS.SyncService) private readonly sync: SyncService) {
    super();
  }

  functionName(): string {
    return ResolverNames.SCAN_ISSUE;
  }

  @exceptionHandler()
  async response(req: Request): Promise<void> {
    await this.sync.enqueueIssue(getIssueKey(req));
  }
}
