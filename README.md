# Screenshot Insights — OCR + Vector Search for Jira

> Codegeist project.

A Jira Forge app that works with **screenshots attached to issues**. It does two things:

1. **Similar screenshots** – finds attachments in _other_ issues that show the same screen, a crop of it, or the same error text.
2. **Screenshot search** – a global page that finds screenshots by typed words or by uploading a screenshot.

Everything runs inside Forge: OCR (`tesseract.js`), sentence embeddings (`all-MiniLM-L6-v2` via ONNX) and the storage/vector search (**Forge SQL + TiDB `VECTOR`** through `forge-sql-orm` and Drizzle).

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
- The best match per issue (max 3) is shown with removed/added words. You can link the issues (`Relates`) or jump to the issue. Issues the user cannot see are dropped (the issue is loaded as the user).

### Search (global page)

`searchText` / `searchImage` (`src/search.ts`):

- **Text** – SQL `LIKE` on the stored OCR text + semantic search over the vectors, fused with **Reciprocal Rank Fusion**.
- **Image** – the uploaded screenshot (≤ 6 MB) is OCR'd and matched exactly like an indexed image (whole text + quarters).

## Architecture notes

The memory limits of Forge functions drive the layout. One bundle, several functions (`manifest.yml`):

| Function             | Handler                   | Purpose                                                                    |
| -------------------- | ------------------------- | -------------------------------------------------------------------------- |
| `resolver`           | `index.handler`           | Issue panel: similar-image lookup, linking. **Never loads the AI models.** |
| `searchResolver`     | `index.handlerSearch`     | Global page: embeddings + OCR of the query.                                |
| `adminResolver`      | `index.handlerAdmin`      | Admin / configure page: reads and saves the settings.                      |
| `onIssueEvent`       | `index.handlerIssueEvent` | Light trigger, only enqueues the issue.                                    |
| `indexConsumer`      | `index.handlerIndexQueue` | OCR + embeddings, writes the index (300 s timeout).                        |
| `runSchemaMigration` | `index.handlerMigration`  | Applies migrations on app install/upgrade.                                 |

Other details:

- **AI sidecar (`ai-lib/`)** – the native ONNX runtime, the Tesseract worker script and the models cannot go through the Forge bundler. They are built separately with Vite/esbuild and shipped via `app.package.extraFiles` (`models/**`, `ocr-data/**`, `ai-lib/dist/**`). `src/ai.ts` loads the sidecar lazily with a dynamic `import()`.
- The OCR worker lives only for one `recognizeTexts` call, so its memory is freed before the next step.
- Runtime is `nodejs24.x` on `arm64`.

## Data model

Defined with Drizzle in `src/entities/schema.ts`, migrations in `src/migration/`.

| Table         | Columns                                                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image_index` | `id` (random UUID), `attachment_id` (unique), `issue_key`, `filename`, `tokens`, `error_tokens`, `full_text` (nullable), `embedding VECTOR(384)`, `created_at` (indexed)        |
| `image_chunk` | `id` (random UUID), `attachment_id`, `issue_key`, `part` (0 = whole text, 1–4 = quarters), `embedding VECTOR(384)`, `created_at` (indexed); unique on (`attachment_id`, `part`) |

There is a single migration, `v1`, that creates both tables with their indexes. The primary keys are random UUIDs (`VARBINARY(16)`), not `AUTO_INCREMENT`, so there are no write hotspots in TiDB; `created_at` is the date of the attachment in Jira.

## Resolvers

| Function         | Resolver       | Description                                              |
| ---------------- | -------------- | -------------------------------------------------------- |
| `resolver`       | `findSimilar`  | Similar images of the current issue's PNG attachments    |
| `resolver`       | `scanIssue`    | Queue the current issue for (re)indexing                 |
| `resolver`       | `linkIssue`    | Create a `Relates` link to another issue                 |
| `searchResolver` | `searchText`   | `{ query }` (max 200 chars)                              |
| `searchResolver` | `searchImage`  | `{ imageBase64 }` (max 6 MB)                             |
| `adminResolver`  | `getSettings`  | `{ windowMonths, windowOptions }`                        |
| `adminResolver`  | `saveSettings` | `{ windowMonths }` (3, 6 or 9); Jira administrators only |

`handlerDebugIndex` in `src/index.ts` is a development helper (list the index, reset/re-index an issue, dump candidate metrics). It is **not** wired in `manifest.yml` (it has no authentication), so add a web trigger only temporarily if you need it.

## Project structure

```
manifest.yml            Forge modules, functions, SQL, extraFiles
src/
  index.ts              resolvers, queue consumer, trigger, debug helper
  indexer.ts            OCR + embeddings -> image_index / image_chunk
  candidates.ts         candidates for similar images (vector search + re-scoring input)
  vectorSearch.ts       nearest vectors: created_at filter first (CTE), then VEC_COSINE_DISTANCE
  search.ts             text / image search (LIKE + vectors, RRF)
  textDiff.ts           tokenizing, word/phrase overlap, verdict heuristics
  ai.ts                 lazy loader of the AI sidecar
  settings.ts           admin settings (look-back window) in Forge KVS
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

A **husky** pre-commit hook formats the staged files (oxfmt), then runs `oxlint` and `knip`; it is installed by `npm install`.

Other scripts: `npm run format` / `format:check` (oxfmt), `npm run lint` / `lint:fix` (oxlint), `npm run knip` (unused code), `npm run check` (all checks + type-check), `npm run forge:debug`.

## Tuning

The similarity logic is heuristic, not a calibrated classifier. Thresholds live in `src/textDiff.ts` (`judge`, `SAME_ERROR_OVERLAP`, `CROP_*`), `src/index.ts` (`MIN_SIMILAR`, `CANDIDATES_PER_IMAGE`, `MAX_MATCHES`) and `src/search.ts` (`MIN_SEMANTIC`, `MIN_IMAGE_SIMILARITY`). Diff defaults: `threshold = 30`, `tolerance = 2` px (max 10).

## Admin page

**Jira settings → Apps → Screenshot Insights** (`jira:adminPage`, also the app's _Configure_ page) sets how far back screenshots are looked at: **3 months (default)**, 6 or 9 months. Only attachments created within that period are indexed, and every search (similar screenshots, text and image search) looks only at rows whose `created_at` is inside it: the rows are filtered first (a CTE over `created_at`, which is indexed), and only then ranked with `VEC_COSINE_DISTANCE`. The text `LIKE` search uses the same filter. The setting is stored in Forge KVS (`@forge/kvs`, scope `storage:app`) and only Jira administrators can save it. Rows that fall out of the window are not deleted yet (a cleanup of older rows is planned), they are only ignored.

## Permissions (scopes)

Declared in `manifest.yml` under `permissions.scopes`. The app asks for nothing else, and no data leaves Atlassian (no `external` egress).

| Scope                  | Why it is needed                                                                                                                                                                                                                                                                                                                         |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read:jira-work`       | Reads the issue data through the Jira REST API: the list of attachments (`fields=attachment`) to index and show, the summary and status of a matched issue (loaded as the viewing user, so issues they cannot see are dropped), the existing issue links, and the `mypermissions` check that only Jira administrators can save settings. |
| `write:jira-work`      | Creates the `Relates` issue link when the user clicks **Link as related** (`POST /rest/api/3/issueLink`). It is the only write the app does in Jira.                                                                                                                                                                                     |
| `read:attachment:jira` | Downloads the PNG content of attachments (`/attachment/content/{id}`): as the app for background OCR indexing, and as the user for anything shown in the panel, so Jira enforces permissions.                                                                                                                                            |
| `storage:app`          | Forge key-value storage (`@forge/kvs`) for the admin setting (look-back window). The OCR text and vectors are stored in Forge SQL, which needs no scope.                                                                                                                                                                                 |

## Limitations

- Only PNG attachments up to 8 MB are indexed; OCR is English only.
- OCR and the embedding model are CPU-only, so indexing is slow for many large screenshots (hence the queue).
- Search quality depends on how much readable text a screenshot has; purely graphical images are not matched.

## Built with

[forge-sql-orm](https://github.com/vzakharchenko/forge-sql-orm) (Drizzle + Forge SQL, `vecCosineDistance`, `applySchemaMigrations`).

## License

MIT
