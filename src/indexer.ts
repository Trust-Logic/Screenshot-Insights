// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { eq, inArray, sql } from "drizzle-orm";
import { formatLimitOffset } from "forge-sql-orm";
import { getAi } from "./ai";
import { forgeSQL } from "./db";
import { imageChunk, imageIndex } from "./entities";
import { downloadAttachment, fetchAttachments, MAX_ATTACHMENT_BYTES, pngAttachments } from "./jira";
import { chunkTexts, embeddingInput, extractErrorTokens, tokenize } from "./textDiff";

const MAX_FULL_TEXT = 200_000;
export const cleanText = (raw: string): string =>
  raw.replace(/\s+/g, " ").trim().slice(0, MAX_FULL_TEXT);

type ChunkRow = typeof imageChunk.$inferInsert;

/** Vectors of one image: the whole text (already known) and the quarters of its text. */
async function chunkRows(
  attachmentId: string,
  issueKey: string,
  tokens: string,
  wholeEmbedding: number[],
): Promise<ChunkRow[]> {
  const ai = await getAi();
  const texts = chunkTexts(tokens);
  const rows: ChunkRow[] = [{ attachmentId, issueKey, part: 0, embedding: wholeEmbedding }];
  for (const [part, text] of texts.entries()) {
    if (part === 0) continue;
    rows.push({ attachmentId, issueKey, part, embedding: await ai.getVector(text) });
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

/**
 * Indexes the PNG attachments of an issue that are not in the index yet (OCR + embeddings).
 * Idempotent, so it is safe to run on every issue event. Returns the number of new images.
 */
export async function indexIssue(issueKey: string): Promise<number> {
  const images = pngAttachments(await fetchAttachments(issueKey, "app")).filter(
    (a) => a.size <= MAX_ATTACHMENT_BYTES,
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
  if (fresh.length === 0) {
    return 0;
  }

  const ai = await getAi();
  const buffers = await Promise.all(fresh.map((a) => downloadAttachment(a.id, "app")));
  const texts = await ai.recognizeTexts(buffers);
  let inserted = 0;
  for (const [i, attachment] of fresh.entries()) {
    const tokens = tokenize(texts[i]).join(" ");
    const embedding = await ai.getVector(embeddingInput(texts[i]));
    try {
      await forgeSQL.insert(imageIndex).values([
        {
          attachmentId: attachment.id,
          issueKey,
          filename: attachment.filename.slice(0, 255),
          tokens,
          errorTokens: extractErrorTokens(texts[i]).join(" "),
          fullText: cleanText(texts[i]),
          embedding,
        },
      ]);
      inserted++;
    } catch (e) {
      // a concurrent event indexed the same attachment first (unique key); nothing to do
      console.warn(`Could not index attachment ${attachment.id}:`, e);
      continue;
    }
    await saveChunks(await chunkRows(attachment.id, issueKey, tokens, embedding));
  }
  return inserted;
}

const NO_CHUNKS = sql`${imageIndex.attachmentId} not in (select attachment_id from image_chunk)`;

/**
 * Adds the chunk vectors to images indexed before chunks existed. Works from the stored words, so
 * no OCR is needed. Returns how many images were processed and how many are still missing chunks.
 */
export async function backfillChunks(
  budgetMs = 200_000,
): Promise<{ done: number; remaining: number }> {
  const started = Date.now();
  let done = 0;
  while (Date.now() - started < budgetMs) {
    const rows = await forgeSQL
      .select({
        attachmentId: imageIndex.attachmentId,
        issueKey: imageIndex.issueKey,
        tokens: imageIndex.tokens,
        embedding: imageIndex.embedding,
      })
      .from(imageIndex)
      .where(NO_CHUNKS)
      .limit(formatLimitOffset(10));
    if (rows.length === 0) break;
    for (const row of rows) {
      await saveChunks(await chunkRows(row.attachmentId, row.issueKey, row.tokens, row.embedding));
      done++;
    }
  }
  const [{ remaining }] = await forgeSQL
    .select({ remaining: sql<number>`count(*)` })
    .from(imageIndex)
    .where(NO_CHUNKS);
  return { done, remaining: Number(remaining) };
}

const NO_TEXT = sql`${imageIndex.fullText} is null`;

/**
 * Stores the full OCR text of images indexed before it was kept. Needs OCR again (the attachment
 * is downloaded), so it works in small batches within the time budget.
 */
export async function backfillText(
  budgetMs = 200_000,
): Promise<{ done: number; remaining: number }> {
  const started = Date.now();
  let done = 0;
  const ai = await getAi();
  while (Date.now() - started < budgetMs) {
    const rows = await forgeSQL
      .select({ attachmentId: imageIndex.attachmentId })
      .from(imageIndex)
      .where(NO_TEXT)
      .limit(formatLimitOffset(3));
    if (rows.length === 0) break;
    for (const row of rows) {
      let text = "";
      try {
        const [recognized] = await ai.recognizeTexts([
          await downloadAttachment(row.attachmentId, "app"),
        ]);
        text = cleanText(recognized);
      } catch (e) {
        // deleted or unreadable attachment: store an empty text so it is not retried forever
        console.warn(`Could not read ${row.attachmentId} again:`, e);
      }
      await forgeSQL
        .update(imageIndex)
        .set({ fullText: text })
        .where(eq(imageIndex.attachmentId, row.attachmentId));
      done++;
    }
  }
  const [{ remaining }] = await forgeSQL
    .select({ remaining: sql<number>`count(*)` })
    .from(imageIndex)
    .where(NO_TEXT);
  return { done, remaining: Number(remaining) };
}
