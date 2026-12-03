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
import type { IndexerService, ProgressService, SchemaService } from "../../services";

/**
 * Async events API v2: the consumer is a plain function and the pushed data is `event.body`.
 * OCR + embeddings of the new documents of one issue (its own function: the models need memory).
 */
@trigger
class IndexQueueConsumer {
  @diContainer(...APP_BINDINGS)
  private readonly _container!: Container;

  @withDiContainer("_container")
  @exceptionHandlerTrigger("Could not index the issue")
  async handler(event: { body: { issueKey?: string } }): Promise<void> {
    const { issueKey } = event.body;
    if (!issueKey) return;
    await this._container.get<SchemaService>(FORGE_INJECTION_TOKENS.SchemaService).ensure();
    const indexed = await this._container
      .get<IndexerService>(FORGE_INJECTION_TOKENS.IndexerService)
      .indexIssue(issueKey);
    console.log(`Indexed ${indexed} new image(s) of ${issueKey}`);
    // new images changed the index: tell the admin page (nothing to tell for an issue
    // update that brought no new image, and that is the usual case)
    if (indexed > 0) {
      await this._container
        .get<ProgressService>(FORGE_INJECTION_TOKENS.ProgressService)
        .publishProgress();
    }
  }
}

export default new IndexQueueConsumer();
