// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import type { JiraService } from "../../jira";

/** Throws unless the current user is a Jira administrator. */
export async function requireJiraAdmin(jira: JiraService): Promise<void> {
  if (!(await jira.isJiraAdmin())) {
    throw new Error("Only Jira administrators can change these settings");
  }
}
