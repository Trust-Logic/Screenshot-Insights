// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { createdSince, getWindowCutoff } from "./settings";
import { inArray } from "drizzle-orm";
import { getAi } from "./ai";
import { forgeSQL } from "./db";
import { imageChunk, imageIndex, indexTask } from "./entities";
import { notifyIssuePanels } from "./related";
import {
  downloadAttachment,
  fetchAttachments,
  MAX_ATTACHMENT_BYTES,
  imageAttachments,
} from "./jira";
import { chunkTexts, embeddingInput, extractErrorTokens, tokenize } from "./textDiff";

const MAX_FULL_TEXT = 200_000;
const cleanText = (raw: string): string => raw.replace(/\s+/g, " ").trim().slice(0, MAX_FULL_TEXT);

type ChunkRow = typeof imageChunk.$inferInsert;

/** Vectors of one image: the whole text (already known) and the quarters of its text. */
async function chunkRows(
  attachmentId: string,
  issueKey: string,
  tokens: string,
  wholeEmbedding: number[],
  createdAt: Date,
): Promise<ChunkRow[]> {
  const ai = await getAi();
  const texts = chunkTexts(tokens);
  const rows: ChunkRow[] = [
    { attachmentId, issueKey, part: 0, embedding: wholeEmbedding, createdAt },
  ];
  for (const [part, text] of texts.entries()) {
    if (part === 0) continue;
    rows.push({ attachmentId, issueKey, part, embedding: await ai.getVector(text), createdAt });
  }
  return rows;
}

async function saveChunks(rows: ChunkRow[]): Promise<void> {
  try {
    await forgeSQL.insert(imageChunk).values(rows);
  } catch (e) {
    // a concurrent run stored the same chunks first (unique key); nothing to do
    console.warn(`Could not store chunks of ${rows[0]?.attachmentId}:`, e);
  }
}

export interface IndexFile {
  attachmentId: string;
  issueKey: string;
  filename: string;
  /** When the attachment was created in Jira. */
  created: Date;
}

/** Images downloaded and read (OCR) together; also the granularity of the time budget. */
const GROUP_SIZE = 5;

/**
 * OCR + embeddings of the given images, stored in the index. Returns the attachments that are now
 * indexed (`done`) and those that could not be read (`failed`). Images left when `deadline` has
 * passed are in neither list, so the caller can pick them up again.
 */
export async function indexFiles(
  files: IndexFile[],
  deadline = Number.POSITIVE_INFINITY,
): Promise<{ done: string[]; failed: string[] }> {
  const done: string[] = [];
  const failed: string[] = [];
  const ai = await getAi();
  for (let from = 0; from < files.length; from += GROUP_SIZE) {
    if (Date.now() > deadline) break;
    const group = files.slice(from, from + GROUP_SIZE);
    const downloaded = await Promise.all(
      group.map(async (file) => {
        try {
          return await downloadAttachment(file.attachmentId, "app");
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
      texts = await ai.recognizeTexts(downloaded.filter((b): b is Buffer => b !== null));
    } catch (e) {
      console.warn("OCR failed for a group of images:", e);
      failed.push(...readable.map((f) => f.attachmentId));
      continue;
    }
    for (const [i, file] of readable.entries()) {
      const tokens = tokenize(texts[i]).join(" ");
      const embedding = await ai.getVector(embeddingInput(texts[i]));
      try {
        await forgeSQL.insert(imageIndex).values([
          {
            attachmentId: file.attachmentId,
            issueKey: file.issueKey,
            filename: file.filename.slice(0, 255),
            tokens,
            errorTokens: extractErrorTokens(texts[i]).join(" "),
            fullText: cleanText(texts[i]),
            embedding,
            createdAt: file.created,
          },
        ]);
      } catch (e) {
        // a concurrent run indexed the same attachment first (unique key); it is indexed
        console.warn(`Could not index attachment ${file.attachmentId}:`, e);
        done.push(file.attachmentId);
        continue;
      }
      await saveChunks(
        await chunkRows(file.attachmentId, file.issueKey, tokens, embedding, file.created),
      );
      done.push(file.attachmentId);
    }
  }
  return { done, failed };
}

/**
 * Indexes the image attachments (PNG, JPEG) of an issue that are not in the index yet (OCR + embeddings).
 * Idempotent, so it is safe to run on every issue event. Returns the number of new images.
 */
export async function indexIssue(issueKey: string): Promise<number> {
  const images = createdSince(
    imageAttachments(await fetchAttachments(issueKey, "app")).filter(
      (a) => a.size <= MAX_ATTACHMENT_BYTES,
    ),
    await getWindowCutoff(),
  );
  if (images.length === 0) {
    return 0;
  }
  const known = await forgeSQL
    .select({ attachmentId: imageIndex.attachmentId })
    .from(imageIndex)
    .where(
      inArray(
        imageIndex.attachmentId,
        images.map((a) => a.id),
      ),
    );
  const knownIds = new Set(known.map((row) => row.attachmentId));
  const fresh = images.filter((a) => !knownIds.has(a.id));
  const { done } = await indexFiles(
    fresh.map((a) => ({
      attachmentId: a.id,
      issueKey,
      filename: a.filename,
      created: new Date(a.created),
    })),
  );
  if (done.length > 0) {
    // the hourly scan may have marked the same screenshot as a task before this event came
    await forgeSQL.delete(indexTask).where(inArray(indexTask.attachmentId, done));
    // the panels of this issue and of the issues that have a match among the new screenshots
    await notifyIssuePanels(done);
  }
  return done.length;
}
