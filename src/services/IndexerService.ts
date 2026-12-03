// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { inject, injectable } from "inversify";
import { FORGE_INJECTION_TOKENS } from "../constants";
import { readableAttachments } from "../core/utils/attachmentUtils";
import { chunkTexts, embeddingInput, extractErrorTokens, tokenize } from "../core/utils/textDiff";
import type {
  ImageChunkRepository,
  ImageIndexRepository,
  IndexTaskRepository,
  NewChunk,
} from "../database";
import type { JiraService } from "../jira";
import type { AiService } from "./AiService";
import type { RelatedService } from "./RelatedService";
import type { SettingsService } from "./SettingsService";

const MAX_FULL_TEXT = 200_000;
const cleanText = (raw: string): string => raw.replace(/\s+/g, " ").trim().slice(0, MAX_FULL_TEXT);

/** Images downloaded and read (OCR) together; also the granularity of the time budget. */
const GROUP_SIZE = 5;

export interface IndexFile {
  attachmentId: string;
  issueKey: string;
  filename: string;
  /** When the attachment was created in Jira. */
  created: Date;
}

/** OCR + embeddings of documents, stored in the index. */
@injectable()
export class IndexerService {
  constructor(
    @inject(FORGE_INJECTION_TOKENS.AiService) private readonly ai: AiService,
    @inject(FORGE_INJECTION_TOKENS.JiraService) private readonly jira: JiraService,
    @inject(FORGE_INJECTION_TOKENS.ImageIndexRepository)
    private readonly imageIndex: ImageIndexRepository,
    @inject(FORGE_INJECTION_TOKENS.ImageChunkRepository)
    private readonly imageChunks: ImageChunkRepository,
    @inject(FORGE_INJECTION_TOKENS.IndexTaskRepository)
    private readonly indexTasks: IndexTaskRepository,
    @inject(FORGE_INJECTION_TOKENS.SettingsService) private readonly settings: SettingsService,
    @inject(FORGE_INJECTION_TOKENS.RelatedService) private readonly related: RelatedService,
  ) {}

  /** Vectors of one image: the whole text (already known) and the quarters of its text. */
  private async chunkRows(
    attachmentId: string,
    issueKey: string,
    tokens: string,
    wholeEmbedding: number[],
    createdAt: Date,
  ): Promise<NewChunk[]> {
    const rows: NewChunk[] = [
      { attachmentId, issueKey, part: 0, embedding: wholeEmbedding, createdAt },
    ];
    for (const [part, text] of chunkTexts(tokens).entries()) {
      if (part === 0) continue;
      rows.push({
        attachmentId,
        issueKey,
        part,
        embedding: await this.ai.getVector(text),
        createdAt,
      });
    }
    return rows;
  }

  private async saveChunks(rows: NewChunk[]): Promise<void> {
    try {
      await this.imageChunks.insertAll(rows);
    } catch (e) {
      // a concurrent run stored the same chunks first (unique key); nothing to do
      console.warn(`Could not store chunks of ${rows[0]?.attachmentId}:`, e);
    }
  }

  /**
   * OCR + embeddings of the given images, stored in the index. Returns the attachments that are
   * now indexed (`done`) and those that could not be read (`failed`). Images left when `deadline`
   * has passed are in neither list, so the caller can pick them up again.
   */
  async indexFiles(
    files: IndexFile[],
    deadline = Number.POSITIVE_INFINITY,
  ): Promise<{ done: string[]; failed: string[] }> {
    const done: string[] = [];
    const failed: string[] = [];
    for (let from = 0; from < files.length; from += GROUP_SIZE) {
      if (Date.now() > deadline) break;
      const group = files.slice(from, from + GROUP_SIZE);
      const downloaded = await Promise.all(
        group.map(async (file) => {
          try {
            return await this.jira.downloadAttachment(file.attachmentId, "app");
          } catch (e) {
            console.warn(`Could not download ${file.attachmentId}:`, e);
            return null;
          }
        }),
      );
      const readable = group.filter((_, i) => downloaded[i]);
      for (const file of group) if (!readable.includes(file)) failed.push(file.attachmentId);
      if (readable.length === 0) continue;

      let texts: string[];
      try {
        texts = await this.ai.recognizeTexts(downloaded.filter((b): b is Buffer => b !== null));
      } catch (e) {
        console.warn("OCR failed for a group of images:", e);
        failed.push(...readable.map((f) => f.attachmentId));
        continue;
      }
      for (const [i, file] of readable.entries()) {
        const tokens = tokenize(texts[i]).join(" ");
        const embedding = await this.ai.getVector(embeddingInput(texts[i]));
        try {
          await this.imageIndex.insert({
            attachmentId: file.attachmentId,
            issueKey: file.issueKey,
            filename: file.filename.slice(0, 255),
            tokens,
            errorTokens: extractErrorTokens(texts[i]).join(" "),
            fullText: cleanText(texts[i]),
            embedding,
            createdAt: file.created,
          });
        } catch (e) {
          // a concurrent run indexed the same attachment first (unique key); it is indexed
          console.warn(`Could not index attachment ${file.attachmentId}:`, e);
          done.push(file.attachmentId);
          continue;
        }
        await this.saveChunks(
          await this.chunkRows(file.attachmentId, file.issueKey, tokens, embedding, file.created),
        );
        done.push(file.attachmentId);
      }
    }
    return { done, failed };
  }

  /**
   * Indexes the attachments (PNG, JPEG, PDF) of an issue that are not in the index yet (OCR +
   * embeddings). Idempotent, so it is safe to run on every issue event. Returns the number of
   * new images.
   */
  async indexIssue(issueKey: string): Promise<number> {
    const images = readableAttachments(
      await this.jira.fetchAttachments(issueKey, "app"),
      await this.settings.getWindowCutoff(),
    );
    if (images.length === 0) {
      return 0;
    }
    const known = await this.imageIndex.existingIds(images.map((a) => a.id));
    const fresh = images.filter((a) => !known.has(a.id));
    const { done } = await this.indexFiles(
      fresh.map((a) => ({
        attachmentId: a.id,
        issueKey,
        filename: a.filename,
        created: new Date(a.created),
      })),
    );
    if (done.length > 0) {
      // the hourly scan may have marked the same image as a task before this event came
      await this.indexTasks.deleteByAttachmentIds(done);
      // the panels of this issue and of the issues that have a match among the new images
      await this.related.notifyIssuePanels(done);
    }
    return done.length;
  }
}
