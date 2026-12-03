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
import type { SchemaService } from "../../services";

/** On install and upgrade, and every hour: applies the migrations unless KVS says they are applied. */
@trigger
class SchemaMigrationTrigger {
  @diContainer(...APP_BINDINGS)
  private readonly _container!: Container;

  @withDiContainer("_container")
  @exceptionHandlerTrigger("The schema migration failed")
  async handler(): Promise<void> {
    await this._container.get<SchemaService>(FORGE_INJECTION_TOKENS.SchemaService).ensure();
  }
}

export default new SchemaMigrationTrigger();
