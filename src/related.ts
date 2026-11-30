// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { inArray } from "drizzle-orm";
import { findCandidates } from "./candidates";
import { forgeSQL } from "./db";
import { imageIndex } from "./entities";
import { publishIssueIndexed } from "./issueEvents";
import { getWindowCutoff } from "./settings";
import { compareIndexed, cosine, isRelevantMatch } from "./textDiff";

/** At most this many issues are told about one indexing, whatever the screenshots match. */
const MAX_ISSUES = 25;

/**
 * Tells the panels of the issues that a freshly indexed screenshot changes: its own issue, and the
 * issues that have a screenshot it matches (the same rule as the panel's own: `isRelevantMatch`),
 * because a panel that showed "no similar screenshots" has a match now. The events carry no data;
 * a panel asks `findSimilar` again. Never throws: telling the panels must not stop indexing.
 */
export async function notifyIssuePanels(attachmentIds: string[]): Promise<void> {
  if (attachmentIds.length === 0) return;
  try {
    const images = await forgeSQL
      .select({
        attachmentId: imageIndex.attachmentId,
        issueKey: imageIndex.issueKey,
        tokens: imageIndex.tokens,
        errorTokens: imageIndex.errorTokens,
        embedding: imageIndex.embedding,
      })
      .from(imageIndex)
      .where(inArray(imageIndex.attachmentId, attachmentIds));

    const issues = new Set(images.map((image) => image.issueKey));
    const since = await getWindowCutoff();
    for (const image of images) {
      for (const candidate of await findCandidates(image, image.issueKey, since)) {
        if (issues.size >= MAX_ISSUES) break;
        if (issues.has(candidate.issueKey)) continue;
        const whole = cosine(image.embedding, candidate.embedding);
        const match = compareIndexed(image, candidate, whole, false, candidate.chunkSimilarity);
        if (isRelevantMatch(match)) issues.add(candidate.issueKey);
      }
    }
    for (const issueKey of issues) await publishIssueIndexed(issueKey);
  } catch (e) {
    console.warn("Could not notify the issue panels:", e);
  }
}
