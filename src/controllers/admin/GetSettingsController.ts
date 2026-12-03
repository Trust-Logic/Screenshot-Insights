// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { SettingsService } from "../../services";
import { ActualResolver } from "../ActualResolver";

/** Admin page: the settings (anyone who opens the page may read them). */
@injectable()
@resolver
export class GetSettingsController extends ActualResolver<{
  windowMonths: number;
  windowOptions: number[];
}> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.SettingsService) private readonly settings: SettingsService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.GET_SETTINGS;
  }

  @exceptionHandler()
  async response() {
    return this.settings.getSettings();
  }
}
