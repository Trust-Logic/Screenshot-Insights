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

/** Hourly scheduled trigger -> discover queue -> index-batch queue (see SyncService). */
@trigger
class ScheduleTrigger {
  @diContainer(...APP_BINDINGS)
  private readonly _container!: Container;

  @withDiContainer("_container")
  @exceptionHandlerTrigger("The hourly scan could not be started")
  async handler(): Promise<void> {
    await this._container.get<SyncService>(FORGE_INJECTION_TOKENS.SyncService).startDiscovery();
  }
}

export default new ScheduleTrigger();
