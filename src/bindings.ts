// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { FORGE_INJECTION_TOKENS } from "./constants";
import { ImageChunkRepository, ImageIndexRepository, IndexTaskRepository } from "./database";
import { JiraService } from "./jira";
import {
  AiService,
  CandidateService,
  IndexerService,
  IssueEventsService,
  ProgressService,
  RelatedService,
  RovoService,
  SchemaService,
  SearchService,
  SettingsService,
  SimilarService,
  SyncService,
} from "./services";
import { ProgressStorage, SchemaVersionStorage, SettingsStorage } from "./storage";

/**
 * The composition root: every layer below the controllers (services, repositories, storage, Jira).
 * A container is made per call from these bindings plus the controllers of that entry point.
 */
export const APP_BINDINGS = [
  { name: FORGE_INJECTION_TOKENS.ImageIndexRepository, bind: ImageIndexRepository },
  { name: FORGE_INJECTION_TOKENS.ImageChunkRepository, bind: ImageChunkRepository },
  { name: FORGE_INJECTION_TOKENS.IndexTaskRepository, bind: IndexTaskRepository },
  { name: FORGE_INJECTION_TOKENS.JiraService, bind: JiraService },
  { name: FORGE_INJECTION_TOKENS.SettingsStorage, bind: SettingsStorage },
  { name: FORGE_INJECTION_TOKENS.ProgressStorage, bind: ProgressStorage },
  { name: FORGE_INJECTION_TOKENS.SchemaVersionStorage, bind: SchemaVersionStorage },
  { name: FORGE_INJECTION_TOKENS.AiService, bind: AiService },
  { name: FORGE_INJECTION_TOKENS.SettingsService, bind: SettingsService },
  { name: FORGE_INJECTION_TOKENS.SchemaService, bind: SchemaService },
  { name: FORGE_INJECTION_TOKENS.IssueEventsService, bind: IssueEventsService },
  { name: FORGE_INJECTION_TOKENS.ProgressService, bind: ProgressService },
  { name: FORGE_INJECTION_TOKENS.CandidateService, bind: CandidateService },
  { name: FORGE_INJECTION_TOKENS.RelatedService, bind: RelatedService },
  { name: FORGE_INJECTION_TOKENS.IndexerService, bind: IndexerService },
  { name: FORGE_INJECTION_TOKENS.SearchService, bind: SearchService },
  { name: FORGE_INJECTION_TOKENS.SimilarService, bind: SimilarService },
  { name: FORGE_INJECTION_TOKENS.SyncService, bind: SyncService },
  { name: FORGE_INJECTION_TOKENS.RovoService, bind: RovoService },
] as const;
