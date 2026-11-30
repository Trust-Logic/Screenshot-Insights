// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { createdSince, getWindowCutoff } from "./settings";
import { inArray } from "drizzle-orm";
import { getAi } from "./ai";
import { forgeSQL } from "./db";
import { imageChunk, imageIndex } from "./entities";
import { downloadAttachment, fetchAttachments, MAX_ATTACHMENT_BYTES, pngAttachments } from "./jira";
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

/**
 * Indexes the PNG attachments of an issue that are not in the index yet (OCR + embeddings).
 * Idempotent, so it is safe to run on every issue event. Returns the number of new images.
 */
export async function indexIssue(issueKey: string): Promise<number> {
  const images = createdSince(
    pngAttachments(await fetchAttachments(issueKey, "app")).filter(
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
  if (fresh.length === 0) {
    return 0;
  }

  const ai = await getAi();
  const buffers = await Promise.all(fresh.map((a) => downloadAttachment(a.id, "app")));
  const texts = await ai.recognizeTexts(buffers);
  let inserted = 0;
  for (const [i, attachment] of fresh.entries()) {
    const createdAt = new Date(attachment.created);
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
          createdAt,
        },
      ]);
      inserted++;
    } catch (e) {
      // a concurrent event indexed the same attachment first (unique key); nothing to do
      console.warn(`Could not index attachment ${attachment.id}:`, e);
      continue;
    }
    await saveChunks(await chunkRows(attachment.id, issueKey, tokens, embedding, createdAt));
  }
  return inserted;
}
