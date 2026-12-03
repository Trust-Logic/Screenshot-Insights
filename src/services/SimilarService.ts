// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { withDbMetrics } from "../database/DbObserver";
import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS } from "../constants";
import { readableAttachments } from "../core/utils/attachmentUtils";
import {
  compareIndexed,
  cosine,
  IndexedText,
  isRelevantMatch,
  StoredMatch,
} from "../core/utils/textDiff";
import type { ImageIndexRepository } from "../database";
import type { JiraService } from "../jira";
import type { CandidateService } from "./CandidateService";
import type { SettingsService } from "./SettingsService";

const MAX_MATCHES = 3;
const MAX_WORDS = 12;

interface SimilarMatch {
  /** The image of this issue and the similar image found in another issue. */
  attachmentId: string;
  filename: string;
  matchAttachmentId: string;
  matchFilename: string;
  issueKey: string;
  summary: string;
  status: string;
  similarity: number;
  wordOverlap: number;
  verdict: StoredMatch["verdict"];
  sameError: boolean;
  removed: string[];
  added: string[];
}

export interface SimilarResult {
  /** Attachments (PNG, JPEG, PDF) of this issue, and how many of them are not indexed yet. */
  imageCount: number;
  pending: number;
  matches: SimilarMatch[];
}

type WithVector = IndexedText & { embedding: number[] };

/** Images of other issues that look like the ones of an issue. */
@injectable()
export class SimilarService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.ImageIndexRepository)
    private readonly imageIndex: ImageIndexRepository,
    @inject(FORGE_INJECTION_TOKENS.CandidateService)
    private readonly candidates: CandidateService,
    @inject(FORGE_INJECTION_TOKENS.SettingsService) private readonly settings: SettingsService,
  ) {}

  /** Images of other issues that look like the ones of this issue (as the current user). */
  private async similarOf(issueKey: string): Promise<SimilarResult> {
    // images older than the admin's time window are not indexed, so they are not "pending"
    const since = await this.settings.getWindowCutoff();
    const images = readableAttachments(await this.jira.fetchAttachments(issueKey, "user"), since);
    const own = await this.imageIndex.findIndexed(images.map((a) => a.id));
    const pending = images.length - own.length;

    // Best candidate per other issue, across all indexed images of this issue.
    const best = new Map<
      string,
      SimilarMatch & { score: number; texts: { a: WithVector; b: WithVector } }
    >();
    for (const image of own) {
      for (const candidate of await this.candidates.findCandidates(image, issueKey, since)) {
        const whole = cosine(image.embedding, candidate.embedding);
        const match = compareIndexed(image, candidate, whole, false, candidate.chunkSimilarity);
        // "similar" alone is noisy (same app, same menu): a strong match or the same error text
        if (!isRelevantMatch(match)) continue;
        // a crop is far from the whole page: report the closest chunk, not the whole-text similarity
        const similarity = Math.max(whole, candidate.chunkSimilarity);
        const score = (match.verdict === "same" ? 1 : 0) + similarity + (match.sameError ? 0.1 : 0);
        if (score <= (best.get(candidate.issueKey)?.score ?? -1)) continue;
        best.set(candidate.issueKey, {
          attachmentId: image.attachmentId,
          filename: image.filename,
          matchAttachmentId: candidate.attachmentId,
          matchFilename: candidate.filename,
          issueKey: candidate.issueKey,
          summary: "",
          status: "",
          similarity,
          wordOverlap: match.wordOverlap,
          verdict: match.verdict,
          sameError: match.sameError,
          removed: [],
          added: [],
          texts: { a: image, b: candidate },
          score,
        });
      }
    }

    const ranked = [...best.values()].sort((a, b) => b.score - a.score);
    const matches: SimilarMatch[] = [];
    for (const { score: _score, texts, ...match } of ranked) {
      if (matches.length >= MAX_MATCHES) break;
      const info = await this.jira.fetchIssueSummary(match.issueKey);
      if (!info) continue;
      const words = compareIndexed(texts.a, texts.b, cosine(texts.a.embedding, texts.b.embedding));
      matches.push({
        ...match,
        ...info,
        removed: words.removed.slice(0, MAX_WORDS),
        added: words.added.slice(0, MAX_WORDS),
      });
    }
    return { imageCount: images.length, pending, matches };
  }

  /** The vector search is timed, a slow one is logged with its query plan. */
  findSimilarMatches(issueKey: string): Promise<SimilarResult> {
    return withDbMetrics("The similar issues search", () => this.similarOf(issueKey));
  }
}
