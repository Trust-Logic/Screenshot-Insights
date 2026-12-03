// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

export const FORGE_INJECTION_TOKENS = {
  // database
  ImageIndexRepository: Symbol.for("ImageIndexRepository"),
  ImageChunkRepository: Symbol.for("ImageChunkRepository"),
  IndexTaskRepository: Symbol.for("IndexTaskRepository"),
  // jira, storage
  JiraService: Symbol.for("JiraService"),
  SettingsStorage: Symbol.for("SettingsStorage"),
  ProgressStorage: Symbol.for("ProgressStorage"),
  SchemaVersionStorage: Symbol.for("SchemaVersionStorage"),
  // services
  AiService: Symbol.for("AiService"),
  SettingsService: Symbol.for("SettingsService"),
  SchemaService: Symbol.for("SchemaService"),
  IssueEventsService: Symbol.for("IssueEventsService"),
  ProgressService: Symbol.for("ProgressService"),
  CandidateService: Symbol.for("CandidateService"),
  RelatedService: Symbol.for("RelatedService"),
  IndexerService: Symbol.for("IndexerService"),
  SearchService: Symbol.for("SearchService"),
  SimilarService: Symbol.for("SimilarService"),
  SyncService: Symbol.for("SyncService"),
  RovoService: Symbol.for("RovoService"),
  // resolver controllers
  FindSimilarController: Symbol.for("FindSimilarController"),
  IssueRealtimeTokenController: Symbol.for("IssueRealtimeTokenController"),
  ScanIssueController: Symbol.for("ScanIssueController"),
  SearchTextController: Symbol.for("SearchTextController"),
  SearchImageController: Symbol.for("SearchImageController"),
  GetSettingsController: Symbol.for("GetSettingsController"),
  SaveSettingsController: Symbol.for("SaveSettingsController"),
  GetProgressController: Symbol.for("GetProgressController"),
  AdminRealtimeTokenController: Symbol.for("AdminRealtimeTokenController"),
  StartIndexingController: Symbol.for("StartIndexingController"),
  // trigger and consumer controllers
  IssueEventTrigger: Symbol.for("IssueEventTrigger"),
  IndexQueueConsumer: Symbol.for("IndexQueueConsumer"),
  ScheduleTrigger: Symbol.for("ScheduleTrigger"),
  DiscoverConsumer: Symbol.for("DiscoverConsumer"),
  IndexBatchConsumer: Symbol.for("IndexBatchConsumer"),
  SchemaMigrationTrigger: Symbol.for("SchemaMigrationTrigger"),
};
