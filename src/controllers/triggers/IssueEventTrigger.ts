// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Container } from "inversify";
import { APP_BINDINGS } from "../../bindings";
import { FORGE_INJECTION_TOKENS } from "../../constants";
import {
  diContainer,
  exceptionHandlerTrigger,
  trigger,
  withDiContainer,
} from "../../core/decorators";
import type { SyncService } from "../../services";

/** A created or updated issue: only puts it on the index queue (light, no models). */
@trigger
class IssueEventTrigger {
  @diContainer(...APP_BINDINGS)
  private readonly _container!: Container;

  @withDiContainer("_container")
  @exceptionHandlerTrigger("The issue event failed")
  async handler(event: { issue?: { key?: string } }): Promise<void> {
    const key = event.issue?.key;
    if (key) {
      await this._container.get<SyncService>(FORGE_INJECTION_TOKENS.SyncService).enqueueIssue(key);
    }
  }
}

export default new IssueEventTrigger();
