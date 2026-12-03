// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS, ResolverNames } from "../../constants";
import { exceptionHandler, resolver } from "../../core/decorators";
import type { JiraService } from "../../jira";
import { isWindowOption, WINDOW_MONTH_OPTIONS } from "../../services";
import type { SettingsService } from "../../services";
import { ActualResolver } from "../ActualResolver";
import { requireJiraAdmin } from "./requireJiraAdmin";

/** Admin page: saves the look-back window (Jira administrators only). */
@injectable()
@resolver
export class SaveSettingsController extends ActualResolver<{ windowMonths: number }> {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.SettingsService) private readonly settings: SettingsService,
  ) {
    super();
  }

  functionName(): string {
    return ResolverNames.SAVE_SETTINGS;
  }

  @exceptionHandler()
  async response(req: Request<{ windowMonths: number }>) {
    await requireJiraAdmin(this.jira);
    const months = Number(req.payload.windowMonths);
    if (!isWindowOption(months)) {
      throw new Error(`Choose one of ${WINDOW_MONTH_OPTIONS.join(", ")} months`);
    }
    await this.settings.setWindowMonths(months);
    return { windowMonths: months };
  }
}
