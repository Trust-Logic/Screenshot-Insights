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

/** OCR + embeddings of one batch of tasks, then queues the next batch. */
@trigger
class IndexBatchConsumer {
  @diContainer(...APP_BINDINGS)
  private readonly _container!: Container;

  @withDiContainer("_container")
  @exceptionHandlerTrigger("The batch failed")
  async handler(): Promise<void> {
    await this._container.get<SchemaService>(FORGE_INJECTION_TOKENS.SchemaService).ensure();
    await this._container.get<SyncService>(FORGE_INJECTION_TOKENS.SyncService).indexBatch();
  }
}

export default new IndexBatchConsumer();
