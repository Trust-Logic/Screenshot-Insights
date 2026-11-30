# Screenshot Insights — OpenCV + OCR + Vector Search for Jira

> Codegeist project.

A Jira Forge app that works with **screenshots attached to issues**. It does three things:

1. **Image diff** – compares two PNG attachments with OpenCV (WASM) and highlights what changed.
2. **Similar screenshots** – finds attachments in *other* issues that show the same screen, a crop of it, or the same error text.
3. **Screenshot search** – a global page that finds screenshots by typed words or by uploading a screenshot.

Everything runs inside Forge: OpenCV (`@techstark/opencv-js`), OCR (`tesseract.js`), sentence embeddings (`all-MiniLM-L6-v2` via ONNX) and the storage/vector search (**Forge SQL + TiDB `VECTOR`** through `forge-sql-orm` and Drizzle).

## How it works

### Indexing (background)

`avi:jira:created:issue` / `avi:jira:updated:issue` → `onIssueEvent` puts the issue key on the `index-queue` → `indexConsumer` (`src/indexer.ts`):

1. Lists the issue's PNG attachments (≤ 8 MB) and skips the ones already indexed.
2. Runs **OCR** (Tesseract, English) on the new images.
3. Keeps word-like tokens, the lines that look like an **error message**, and the full text.
4. Computes a **384-dim MiniLM embedding** of the whole text and of its four quarters (so a small crop can still match the page that contains it).
5. Stores everything in two tables (see [Data model](#data-model)). Inserts are idempotent (unique key on the attachment id).

### Similar images (issue panel)

`findSimilar` (`src/index.ts`, `src/candidates.ts`, `src/textDiff.ts`):

- Every chunk vector of the issue's images is searched with `VEC_COSINE_DISTANCE` among the chunks of **other** issues (plus a whole-text nearest-neighbour safety net).
- Candidates are re-scored with the words: Jaccard overlap, containment of a crop in a larger text, shared word pairs, and shared error tokens → verdict `same` / `similar` / `different`.
- The best match per issue (max 3) is shown with removed/added words. You can open the pixel diff, link the issues (`Relates`) or jump to the issue. Issues the user cannot see are dropped (the issue is loaded as the user).

### Search (global page)

`searchText` / `searchImage` (`src/search.ts`):

- **Text** – SQL `LIKE` on the stored OCR text + semantic search over the vectors, fused with **Reciprocal Rank Fusion**.
- **Image** – the uploaded screenshot (≤ 6 MB) is OCR'd and matched exactly like an indexed image (whole text + quarters).

### Image diff

`compare` → `diffPngs` (`src/opencv.ts`) – everything is done with OpenCV.js:

- images are placed on a common canvas (never stretched), oversized ones are downscaled (`MAX_SIDE = 1280`);
- alignment: phase-correlation translation, and ORB features + RANSAC **homography** for rotation/scale;
- **shift-tolerant** per-channel diff (ignores shifts up to `tolerance` px) and a threshold on the blurred gray diff;
- blocks that merely moved (content reflow) are detected and cleared;
- result: image B with changed areas outlined, a binary mask, the list of regions and the difference percentage.

## Architecture notes

The memory limits of Forge functions drive the layout. One bundle, several functions (`manifest.yml`):

| Function | Handler | Purpose |
| --- | --- | --- |
| `resolver` | `index.handler` | Issue panel: OpenCV diff, similar-image lookup, linking. **Never loads the AI models.** |
| `searchResolver` | `index.handlerSearch` | Global page: embeddings + OCR of the query. Never loads OpenCV. |
| `onIssueEvent` | `index.handlerIssueEvent` | Light trigger, only enqueues the issue. |
| `indexConsumer` | `index.handlerIndexQueue` | OCR + embeddings, writes the index (300 s timeout). Also runs the backfills. |
| `runSchemaMigration` | `index.handlerMigration` | Applies migrations on app install/upgrade. |

Other details:

- **AI sidecar (`ai-lib/`)** – the native ONNX runtime, the Tesseract worker script and the models cannot go through the Forge bundler. They are built separately with Vite/esbuild and shipped via `app.package.extraFiles` (`models/**`, `ocr-data/**`, `ai-lib/dist/**`). `src/ai.ts` loads the sidecar lazily with a dynamic `import()`.
- OpenCV.js (13 MB) is `require`d lazily in `getCv()`, so functions that never diff images don't pay for it on cold start.
- The OCR worker lives only for one `recognizeTexts` call, so its memory is freed before the next step.
- Runtime is `nodejs24.x` on `arm64`.

## Data model

Defined with Drizzle in `src/entities/schema.ts`, migrations in `src/migration/`.

| Table | Columns |
| --- | --- |
| `image_index` | `id`, `attachment_id` (unique), `issue_key`, `filename`, `tokens`, `error_tokens`, `full_text` (nullable), `embedding VECTOR(384)` |
| `image_chunk` | `id`, `attachment_id`, `issue_key`, `part` (0 = whole text, 1–4 = quarters), `embedding VECTOR(384)`; unique on (`attachment_id`, `part`) |

Migrations: `v1` creates `image_index`, `v2` adds `image_chunk`, `v3` adds `full_text`. Rows indexed before a column/table existed are filled by the backfill jobs (`backfillChunks`, `backfillText`), which re-queue themselves until nothing is left.

## Resolvers

| Function | Resolver | Description |
| --- | --- | --- |
| `resolver` | `compare` | `{ attachmentA, attachmentB, threshold?, tolerance?, align? }` → `DiffResult` |
| `resolver` | `findSimilar` | Similar images of the current issue's PNG attachments |
| `resolver` | `scanIssue` | Queue the current issue for (re)indexing |
| `resolver` | `linkIssue` | Create a `Relates` link to another issue |
| `searchResolver` | `searchText` | `{ query }` (max 200 chars) |
| `searchResolver` | `searchImage` | `{ imageBase64 }` (max 6 MB) |

`handlerDebugIndex` in `src/index.ts` is a development helper (list the index, reset/re-index an issue, dump candidate metrics, run backfills). It is **not** wired in `manifest.yml` (it has no authentication), so add a web trigger only temporarily if you need it.

## Project structure

```
manifest.yml            Forge modules, functions, SQL, extraFiles
src/
  index.ts              resolvers, queue consumer, trigger, debug helper
  opencv.ts             image diff (alignment, tolerant diff, regions)
  indexer.ts            OCR + embeddings -> image_index / image_chunk, backfills
  candidates.ts         vector search for similar images
  search.ts             text / image search (LIKE + vectors, RRF)
  textDiff.ts           tokenizing, word/phrase overlap, verdict heuristics
  ai.ts                 lazy loader of the AI sidecar
  jira.ts               attachments / issue summary helpers
  entities/, migration/ Drizzle schema and SQL migrations
ai-lib/                 sidecar bundle: transformers.js (ONNX) + tesseract.js
models/                 all-MiniLM-L6-v2 (local, no network access at runtime)
ocr-data/               eng.traineddata
static/ui/               Custom UI (React + Atlaskit + Vite)
```

## Prerequisites

- Node.js 24 and the [Forge CLI](https://developer.atlassian.com/platform/forge/getting-started/) (`forge login`)
- A Jira Cloud site for development
- The model files in `models/all-MiniLM-L6-v2/` (including `onnx/model_quantized.onnx`) and `ocr-data/eng.traineddata`. Both are committed to the repository. The model comes from [Xenova/all-MiniLM-L6-v2](https://huggingface.co/Xenova/all-MiniLM-L6-v2) if you need to re-download it.

## Setup and deploy

```bash
npm install

# register your own copy of the app (replaces app.id in manifest.yml)
forge register

# build the AI sidecar (arm64) + the Custom UI, then deploy
npm run deploy:dev
forge install -e development -p Jira
```

Separate steps if you need them:

```bash
npm run build:sidecar   # ai-lib: Vite bundle + OCR worker + onnxruntime arm64 binary
npm run build:ui        # static/ui
```

The schema migration runs automatically on install/upgrade. After installing, existing issues are indexed when they are created/updated, or click **Scan** in the issue panel.

## Local development

```bash
npm --prefix ai-lib install && npm --prefix ai-lib run build:tunnel   # sidecar for forge tunnel
npm --prefix static/ui install
npm --prefix static/ui run start                       # Custom UI on port 3099
forge tunnel
```

Other scripts: `npm run build:ci` / `build:husky` (type-check), `npm run knip` (unused code), `npm run forge:debug`.

## Tuning

The similarity logic is heuristic, not a calibrated classifier. Thresholds live in `src/textDiff.ts` (`judge`, `SAME_ERROR_OVERLAP`, `CROP_*`), `src/index.ts` (`MIN_SIMILAR`, `CANDIDATES_PER_IMAGE`, `MAX_MATCHES`) and `src/search.ts` (`MIN_SEMANTIC`, `MIN_IMAGE_SIMILARITY`). Diff defaults: `threshold = 30`, `tolerance = 2` px (max 10).

## Limitations

- Only PNG attachments up to 8 MB are indexed; OCR is English only.
- OCR and the embedding model are CPU-only, so indexing is slow for many large screenshots (hence the queue).
- Search quality depends on how much readable text a screenshot has; purely graphical images are not matched.

## Built with

[forge-sql-orm](https://github.com/vzakharchenko/forge-sql-orm) (Drizzle + Forge SQL, `vecCosineDistance`, `applySchemaMigrations`).

## License

MIT
