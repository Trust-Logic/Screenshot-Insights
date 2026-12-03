// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { Request } from "@forge/resolver";

type IssueContext = { extension?: { issue?: { key?: string } } };

/** The key of the issue whose panel called the resolver. */
export function getIssueKey(req: Request): string {
  const key = (req.context as IssueContext).extension?.issue?.key;
  if (!key) {
    throw new Error("This resolver must be called from an issue panel");
  }
  return key;
}
