// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { withDbMetrics } from "../database/DbObserver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS } from "../constants";
import { compareIndexed, cosine, isRelevantMatch } from "../core/utils/textDiff";
import { ImageIndexRepository } from "../database";
import { CandidateService } from "./CandidateService";
import { IssueEventsService } from "./IssueEventsService";
import { SettingsService } from "./SettingsService";

/** At most this many issues are told about one indexing, whatever the images match. */
const MAX_ISSUES = 25;

@injectable()
export class RelatedService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.ImageIndexRepository)
    private readonly images: ImageIndexRepository,
    @inject(FORGE_INJECTION_TOKENS.CandidateService)
    private readonly candidates: CandidateService,
    @inject(FORGE_INJECTION_TOKENS.IssueEventsService)
    private readonly issueEvents: IssueEventsService,
    @inject(FORGE_INJECTION_TOKENS.SettingsService)
    private readonly settings: SettingsService,
  ) {}

  /**
   * Tells the panels of the issues that a freshly indexed image changes: its own issue, and the
   * issues that have an image it matches (the same rule as the panel's own: `isRelevantMatch`),
   * because a panel that showed "no similar images" has a match now. The events carry no data;
   * a panel asks `findSimilar` again. Never throws: telling the panels must not stop indexing.
   */
  private async notify(attachmentIds: string[]): Promise<void> {
    if (attachmentIds.length === 0) return;
    try {
      const images = await this.images.findIndexed(attachmentIds);

      const issues = new Set(images.map((image) => image.issueKey));
      const since = await this.settings.getWindowCutoff();
      for (const image of images) {
        for (const candidate of await this.candidates.findCandidates(
          image,
          image.issueKey,
          since,
        )) {
          if (issues.size >= MAX_ISSUES) break;
          if (issues.has(candidate.issueKey)) continue;
          const whole = cosine(image.embedding, candidate.embedding);
          const match = compareIndexed(image, candidate, whole, false, candidate.chunkSimilarity);
          if (isRelevantMatch(match)) issues.add(candidate.issueKey);
        }
      }
      for (const issueKey of issues) await this.issueEvents.publishIssueIndexed(issueKey);
    } catch (e) {
      console.warn("Could not notify the issue panels:", e);
    }
  }

  /** The candidates come from the vector search: it is timed, a slow one is logged. */
  notifyIssuePanels(attachmentIds: string[]): Promise<void> {
    return withDbMetrics("The panel notification", () => this.notify(attachmentIds));
  }
}
