// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS } from "../constants";
import { ImageChunkRepository, ImageIndexRepository } from "../database";

/** Nearest chunk rows taken per query vector; an image contributes up to 5 query vectors. */
const CHUNK_HITS = 25;
/** Nearest whole-text rows: a safety net for images that have no chunk vectors yet. */
const WHOLE_HITS = 30;

export interface Candidate {
  attachmentId: string;
  issueKey: string;
  filename: string;
  tokens: string;
  errorTokens: string;
  embedding: number[];
  /** Best similarity between any chunk of the query image and any chunk of this candidate. */
  chunkSimilarity: number;
}

@injectable()
export class CandidateService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.ImageIndexRepository)
    private readonly images: ImageIndexRepository,
    @inject(FORGE_INJECTION_TOKENS.ImageChunkRepository)
    private readonly chunks: ImageChunkRepository,
  ) {}

  /**
   * Images of other issues that may show the same screen or a part of it. Every chunk of the image
   * (whole text, then its quarters) is searched among the chunks of the other images, so a small
   * crop finds the page whose quarter contains it. The words then decide (see compareIndexed).
   */
  async findCandidates(
    image: {
      attachmentId?: string;
      embedding: number[];
      /** Chunk vectors of an image that is not in the index (an image searched by the user). */
      vectors?: number[][];
    },
    excludeIssueKey: string,
    /** Only images created on or after this date are searched. */
    since: Date,
  ): Promise<Candidate[]> {
    const own = image.attachmentId ? await this.chunks.embeddingsOf(image.attachmentId) : [];
    const queries = own.length > 0 ? own : (image.vectors ?? [image.embedding]);

    const best = new Map<string, number>();
    const note = (attachmentId: string, distance: number) =>
      best.set(attachmentId, Math.max(best.get(attachmentId) ?? -1, 1 - distance));

    await Promise.all([
      ...queries.map(async (vector) => {
        for (const row of await this.chunks.nearest(vector, since, CHUNK_HITS, excludeIssueKey)) {
          note(row.attachmentId, row.distance);
        }
      }),
      (async () => {
        for (const row of await this.images.nearest(
          image.embedding,
          since,
          WHOLE_HITS,
          excludeIssueKey,
        )) {
          note(row.attachmentId, row.distance);
        }
      })(),
    ]);

    if (best.size === 0) return [];
    const rows = await this.images.findIndexed([...best.keys()]);
    return rows.map((row) => ({
      attachmentId: row.attachmentId,
      issueKey: row.issueKey,
      filename: row.filename,
      tokens: row.tokens,
      errorTokens: row.errorTokens,
      embedding: row.embedding,
      chunkSimilarity: best.get(row.attachmentId) ?? 0,
    }));
  }
}
