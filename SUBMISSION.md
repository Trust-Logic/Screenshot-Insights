# Similar Issue Finder: Documents & Scans

**Tagline:** Search the text inside the document scans attached to your Jira issues

## Inspiration

Jira issues carry more than text. People attach scans and photos of documents (invoices, contracts, forms, certificates, signed acts, printed reports) and screenshots of errors. Jira search cannot read any of them: the facts are locked inside pixels. The same invoice or the same error is attached to several issues, and nobody can find it by what is written on the page, or tell that two issues in different projects are about the same document or the same problem. I wanted to make the text inside these images searchable, so support, finance, QA and engineering can find the issue behind a document, and see that an issue repeats something already handled, before anyone spends time on it.

## What it does

Similar Issue Finder reads the text of the **document scans** (and screenshots) attached to Jira issues, as PNG, JPEG or PDF, and turns it into searchable context:

- **Similar documents (issue panel).** Finds the same page, a crop of it, or the same text (or error message) in _other_ issues. It shows which words differ, and lets you link the issues (`Relates`) or jump to them in one click.
- **Rovo agent.** Ask in the Rovo chat for issues similar to an issue, or for issues whose documents and screenshots contain some words. The answer lists issues with links, status and the reason they match, as the asking user. An "Ask Rovo" button (with the Rovo icon) at the top of the panel, the search page and the admin page opens the chat with the agent: with a ready question in the panel, with an empty prompt on the other pages. The same two actions are also an MCP server (`rovo:mcp`).
- **Document search (global page).** Finds documents and screenshots by typed words, or by pasting/dropping another scan or screenshot. Exact text matches and semantic matches are combined into one ranking. The same words are also looked up in the summary and description of issues with JQL as the user, and a match in the text of the issue ranks higher than a match inside an image only.

**Privacy by design.** OCR, embeddings and vector search all run inside Forge. No document, screenshot or extracted text leaves the Atlassian platform, and no external LLM is called. Matches are re-checked as the viewing user, so issues they cannot see are never shown.

## How we built it

Everything runs on Forge (Node.js, arm64) and integrates with Jira.

- **Indexing.** Jira issue events enqueue the issue. A queue consumer OCRs new PNG, JPEG and PDF attachments (Tesseract; the pages of a PDF are drawn as images by PDFium, a WebAssembly engine inside the app), keeps word-like tokens and error-message lines, and embeds the text and its four quarters with `all-MiniLM-L6-v2` (ONNX). The 384-dimension vectors are stored in Forge SQL (TiDB `VECTOR`) through `forge-sql-orm` and Drizzle.
- **Similar documents.** Candidates come from `VEC_COSINE_DISTANCE` over the chunk vectors of other issues. They are then re-scored by word overlap, crop containment, shared word pairs and shared error tokens, which gives a verdict: same, similar or different.
- **Search.** SQL `LIKE` and vector results are fused with Reciprocal Rank Fusion, and a cross-encoder (`ms-marco-MiniLM-L6-v2`, ONNX) then reads the query with the text of every candidate and drops what is found only by meaning and does not fit (a contract no longer shows up for a question about a hosting invoice). An uploaded scan or screenshot is OCR'd and matched exactly like an indexed one.
- **UI.** Custom UI with React 19 and Atlassian Design System components.

## Challenges we ran into

- **Forge memory limits.** OCR and the AI models are memory-hungry, so the app is one bundle split into eleven Forge functions. The panel resolver never loads the models, and the heavy indexing runs in its own queue consumer.
- **Native runtime and models.** The ONNX runtime, the Tesseract worker and the model files cannot go through the Forge bundler. They are built separately as a sidecar, shipped through `extraFiles`, and loaded lazily.
- **Matching crops.** A small crop sits far from a whole page in embedding space. I embed the page and its four quarters, search a wide candidate set, and re-score by words.
- **Noise.** "Similar" alone is noisy (same app, same menu), so a match must be strong or share the same error text before it is shown.

## Accomplishments that we're proud of

- A complete OCR, embedding and vector-search pipeline running inside Forge, with no external services or LLM calls( Runs On Atlassian eligibility).
- Crops and partial scans find the full page they came from, and a rough scan (skewed, noisy) is taken for the same page as the clean one.
- Matches respect Jira permissions: they are loaded as the viewing user.
- One Custom UI serves both the issue panel and the global search page.

## What we learned

- That vectors alone are not enough for documents. Combining them with word-level signals (overlap, containment, error tokens) gave results that are far more useful than either alone.
- Forge SQL with `VECTOR` columns is enough for a practical similarity search without a separate vector database.

## What's next for Similar Issue Finder

- More OCR languages, and reading the text layer of a PDF directly where there is one: today every PDF page is drawn and read with OCR, in English.
- Tuning the similarity thresholds on real scans and customer data.

## How the project meets the main technology requirement

Similar Issue Finder is built entirely on **Atlassian Forge** and integrates deeply with **Jira**.

**Forge platform capabilities used**

| Forge product / module                                          | What it does in the project                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Custom UI (`resources`, React + Atlassian Design System)        | One UI bundle for the issue panel and the global search page                                                                                                                                                                                      |
| `jira:issuePanel`                                               | "Similar Issue Finder" panel on every issue: similar documents, changed words, one-click link                                                                                                                                                     |
| `jira:adminPage` (also the _Configure_ page)                    | Admins choose how many months back documents and screenshots are looked at (3, 6 or 9)                                                                                                                                                            |
| `rovo:agent` and `action`                                       | "Similar Issue Finder" agent with two actions: similar issues of an issue, and issues by words on their documents and screenshots                                                                                                                 |
| `rovo:skill`                                                    | Instructions for the agent: which action to use and how to answer, and a help skill that explains the app (`SKILL.md`)                                                                                                                            |
| `rovo:mcp`                                                      | The two agent actions as MCP tools, for Rovo Studio agents and, once an administrator allows it, other MCP clients                                                                                                                                |
| `jira:globalPage`                                               | "Similar Issue Finder Search": search by words or by pasting/dropping a scan or screenshot                                                                                                                                                        |
| `trigger` (`avi:jira:created:issue`, `avi:jira:updated:issue`)  | Detects new or changed issues and enqueues them for indexing                                                                                                                                                                                      |
| `trigger` (`avi:forge:installed:app`, `avi:forge:upgraded:app`) | Runs the SQL schema migration on install and upgrade                                                                                                                                                                                              |
| `scheduledTrigger` (hourly)                                     | Starts the catch-up scan: finds images that are not indexed and indexes them in batches of 10, 30 s apart                                                                                                                                         |
| `@forge/realtime` (signed channels)                             | Tells the admin page, and the panels of the issues a new image concerns (its own and its matches), that something changed; the page then asks for the state. Tokens: administrators for the admin page, users who can see the issue for its panel |
| Forge Events / Queues (`@forge/events`, `consumer`)             | Background indexing with a 300 s timeout: OCR and embeddings run outside the request path                                                                                                                                                         |
| Forge SQL (`sql`, TiDB `VECTOR`)                                | Stores OCR text and 384-dimension embeddings and runs `VEC_COSINE_DISTANCE` similarity search                                                                                                                                                     |
| Forge Resolvers and Bridge (`@forge/resolver`, `@forge/bridge`) | Connect the UI to the backend functions (`findSimilar`, `scanIssue`, `linkIssue`, `searchText`, `searchImage`)                                                                                                                                    |
| Forge `function` modules                                        | Eleven functions in one bundle, split so the AI models and the panel resolver never share memory                                                                                                                                                  |
| `extraFiles` packaging                                          | Ships the ONNX runtime, Tesseract worker and models with the app, with no network access at runtime                                                                                                                                               |
| Forge Custom UI theming (`view.theme`)                          | Light and dark mode through Atlassian design tokens                                                                                                                                                                                               |

**Atlassian product integration (Jira)**

- Reads issue attachments, summary and status through the Jira REST API (`@forge/api` `requestJira`), scopes `read:jira-work` and `read:attachment:jira`.
- Downloads attachments as the viewing user, so Jira enforces permissions. Matches the user cannot see are dropped.
- Creates issue links (`Relates`) through the Jira REST API, scope `write:jira-work`.
- Reacts to Jira issue events to keep the index of documents and screenshots current.

**Open-source components used inside Forge:** `forge-sql-orm` and Drizzle ORM (database access and migrations), Tesseract.js (OCR), PDFium via `@hyzyla/pdfium` (PDF pages as images), transformers.js and ONNX Runtime with `all-MiniLM-L6-v2` (embeddings) and `ms-marco-MiniLM-L6-v2` (rerank).

**Not used:** Forge LLMs and Teamwork Graph. Rovo is only the chat front end and the MCP bridge: it brings the question, and the search (OCR index, vectors, permissions) runs in the app. All AI processing is local to the Forge runtime.

## Built with

Forge, Forge SQL (TiDB `VECTOR`), Forge Queues and Events, forge-sql-orm, Drizzle ORM, Tesseract.js, ONNX Runtime, transformers.js, React, Atlaskit, TypeScript, Vite

## Category

Apps for Software Teams

## Testing instructions

1. Open the installation link: `<INSTALL LINK>` and install the app on a Jira Cloud site.
2. Open any issue that has a scan of a document (or a screenshot) attached, as PNG, JPEG or PDF with English text, for example an invoice. Indexing starts automatically (or click **Scan now**).
3. Attach the same document (a second scan of it, or a crop) to another issue. The _Similar Issue Finder_ panel shows the match and the changed words.
4. Open the _Similar Issue Finder Search_ global page, type words from a document, or paste an image with Ctrl+V.

Limits: PNG, JPEG or PDF up to 8 MB (the first 5 pages of a PDF), English OCR. Clean, straight text works best; handwriting and other languages are not read.
