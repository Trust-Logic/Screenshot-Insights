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
import type { SchemaService, SyncService } from "../../services";

/** Finds the images that are not indexed and marks them as index tasks (one page range per run). */
@trigger
class DiscoverConsumer {
  @diContainer(...APP_BINDINGS)
  private readonly _container!: Container;

  @withDiContainer("_container")
  @exceptionHandlerTrigger("The scan failed")
  async handler(event: { body?: { pageToken?: string } }): Promise<void> {
    await this._container.get<SchemaService>(FORGE_INJECTION_TOKENS.SchemaService).ensure();
    await this._container
      .get<SyncService>(FORGE_INJECTION_TOKENS.SyncService)
      .discover(event.body?.pageToken);
  }
}

export default new DiscoverConsumer();
