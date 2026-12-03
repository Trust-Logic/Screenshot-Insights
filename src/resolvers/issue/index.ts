// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import Resolver from "@forge/resolver";
import { APP_BINDINGS } from "../../bindings";
import { FORGE_INJECTION_TOKENS } from "../../constants";
import {
  FindSimilarController,
  IssueRealtimeTokenController,
  ScanIssueController,
} from "../../controllers";
import { withContainer } from "../../core/decorators";

const ISSUE_BINDINGS = [
  ...APP_BINDINGS,
  { name: FORGE_INJECTION_TOKENS.FindSimilarController, bind: FindSimilarController },
  {
    name: FORGE_INJECTION_TOKENS.IssueRealtimeTokenController,
    bind: IssueRealtimeTokenController,
  },
  { name: FORGE_INJECTION_TOKENS.ScanIssueController, bind: ScanIssueController },
] as const;

/** Issue panel: SQL reads, never loads the AI models. */
export const issue = withContainer(...ISSUE_BINDINGS)((container, resolver: Resolver) => {
  container
    .get<FindSimilarController>(FORGE_INJECTION_TOKENS.FindSimilarController)
    .register(resolver, container);
  container
    .get<IssueRealtimeTokenController>(FORGE_INJECTION_TOKENS.IssueRealtimeTokenController)
    .register(resolver, container);
  container
    .get<ScanIssueController>(FORGE_INJECTION_TOKENS.ScanIssueController)
    .register(resolver, container);
});
