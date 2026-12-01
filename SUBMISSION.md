# Screenshot Insights

**Tagline:** Stop re-triaging bugs you've already seen

## Inspiration

Bug reports are full of screenshots, but screenshots are invisible to Jira search. The same error dialog gets filed again and again by different people, and nobody can tell that two issues in different projects are the same problem. The context exists, but it is locked inside pixels. I wanted to turn the screenshots attached to issues into searchable context, so support, QA and engineering can see that an issue is a duplicate or a regression of something already discussed, before anyone spends time on it.

## What it does

Screenshot Insights turns the PNG screenshots attached to Jira issues into searchable context:

- **Similar screenshots (issue panel).** Finds the same screen, a crop of it, or the same error text in _other_ issues. It shows which words differ, and lets you link the issues (`Relates`) or jump to them in one click.
- **Rovo agent.** Ask in the Rovo chat for issues similar to an issue, or for issues whose screenshots contain some words. The answer lists issues with links, status and the reason they match, as the asking user. An "Ask Rovo" button in the panel and the search page opens the chat with the agent and a ready question. The same two actions are also an MCP server (`rovo:mcp`).
- **Screenshot search (global page).** Finds screenshots by typed words or by pasting/dropping another screenshot. Exact text matches and semantic matches are combined into one ranking.

**Privacy by design.** OCR, embeddings and vector search all run inside Forge. No screenshot or extracted text leaves the Atlassian platform, and no external LLM is called. Matches are re-checked as the viewing user, so issues they cannot see are never shown.

## How we built it

Everything runs on Forge (Node.js, arm64) and integrates with Jira.

- **Indexing.** Jira issue events enqueue the issue. A queue consumer OCRs new PNG attachments (Tesseract), keeps word-like tokens and error-message lines, and embeds the text and its four quarters with `all-MiniLM-L6-v2` (ONNX). The 384-dimension vectors are stored in Forge SQL (TiDB `VECTOR`) through `forge-sql-orm` and Drizzle.
- **Similar screenshots.** Candidates come from `VEC_COSINE_DISTANCE` over the chunk vectors of other issues. They are then re-scored by word overlap, crop containment, shared word pairs and shared error tokens, which gives a verdict: same, similar or different.
- **Search.** SQL `LIKE` and vector results are fused with Reciprocal Rank Fusion. An uploaded screenshot is OCR'd and matched exactly like an indexed one.
- **UI.** Custom UI with React 19 and Atlassian Design System components.

## Challenges we ran into

- **Forge memory limits.** OCR and the AI models are memory-hungry, so the app is one bundle split into eleven Forge functions. The panel resolver never loads the models, and the heavy indexing runs in its own queue consumer.
- **Native runtime and models.** The ONNX runtime, the Tesseract worker and the model files cannot go through the Forge bundler. They are built separately as a sidecar, shipped through `extraFiles`, and loaded lazily.
- **Matching crops.** A small crop sits far from a whole page in embedding space. I embed the page and its four quarters, search a wide candidate set, and re-score by words.
- **Noise.** "Similar" alone is noisy (same app, same menu), so a match must be strong or share the same error text before it is shown.

## Accomplishments that we're proud of

- A complete OCR, embedding and vector-search pipeline running inside Forge, with no external services or LLM calls( Runs On Atlassian eligibility).
- Crops and partial screenshots find the full-page screenshot they came from.
- Matches respect Jira permissions: they are loaded as the viewing user.
- One Custom UI serves both the issue panel and the global search page.

## What we learned

- That vectors alone are not enough for screenshots. Combining them with word-level signals (overlap, containment, error tokens) gave results that are far more useful than either alone.
- Forge SQL with `VECTOR` columns is enough for a practical similarity search without a separate vector database.

## What's next for Screenshot Insights

- A Rovo skill, so teams can ask "have we seen this error before?" in natural language.
- Tuning the similarity thresholds on real customer data.

## How the project meets the main technology requirement

Screenshot Insights is built entirely on **Atlassian Forge** and integrates deeply with **Jira**.

**Forge platform capabilities used**

| Forge product / module                                          | What it does in the project                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Custom UI (`resources`, React + Atlassian Design System)        | One UI bundle for the issue panel and the global search page                                                                                                                                                                                           |
| `jira:issuePanel`                                               | "Screenshot Insights" panel on every issue: similar screenshots, changed words, one-click link                                                                                                                                                         |
| `jira:adminPage` (also the _Configure_ page)                    | Admins choose how many months back screenshots are looked at (3, 6 or 9)                                                                                                                                                                               |
| `rovo:agent` and `action`                                       | "Screenshot Insights" agent with two actions: similar issues of an issue, and issues by words on their screenshots                                                                                                                                     |
| `rovo:skill`                                                    | Instructions for the agent: which action to use and how to answer, and a help skill that explains the app (`SKILL.md`)                                                                                                                                 |
| `rovo:mcp`                                                      | The two agent actions as MCP tools, for Rovo Studio agents and, once an administrator allows it, other MCP clients                                                                                                                                     |
| `jira:globalPage`                                               | "Screenshot Insights Search": search by words or by pasting/dropping a screenshot                                                                                                                                                                      |
| `trigger` (`avi:jira:created:issue`, `avi:jira:updated:issue`)  | Detects new or changed issues and enqueues them for indexing                                                                                                                                                                                           |
| `trigger` (`avi:forge:installed:app`, `avi:forge:upgraded:app`) | Runs the SQL schema migration on install and upgrade                                                                                                                                                                                                   |
| `scheduledTrigger` (hourly)                                     | Starts the catch-up scan: finds screenshots that are not indexed and indexes them in batches of 10, 30 s apart                                                                                                                                         |
| `@forge/realtime` (signed channels)                             | Tells the admin page, and the panels of the issues a new screenshot concerns (its own and its matches), that something changed; the page then asks for the state. Tokens: administrators for the admin page, users who can see the issue for its panel |
| Forge Events / Queues (`@forge/events`, `consumer`)             | Background indexing with a 300 s timeout: OCR and embeddings run outside the request path                                                                                                                                                              |
| Forge SQL (`sql`, TiDB `VECTOR`)                                | Stores OCR text and 384-dimension embeddings and runs `VEC_COSINE_DISTANCE` similarity search                                                                                                                                                          |
| Forge Resolvers and Bridge (`@forge/resolver`, `@forge/bridge`) | Connect the UI to the backend functions (`findSimilar`, `scanIssue`, `linkIssue`, `searchText`, `searchImage`)                                                                                                                                         |
| Forge `function` modules                                        | Eleven functions in one bundle, split so the AI models and the panel resolver never share memory                                                                                                                                                       |
| `extraFiles` packaging                                          | Ships the ONNX runtime, Tesseract worker and models with the app, with no network access at runtime                                                                                                                                                    |
| Forge Custom UI theming (`view.theme`)                          | Light and dark mode through Atlassian design tokens                                                                                                                                                                                                    |

**Atlassian product integration (Jira)**

- Reads issue attachments, summary and status through the Jira REST API (`@forge/api` `requestJira`), scopes `read:jira-work` and `read:attachment:jira`.
- Downloads attachments as the viewing user, so Jira enforces permissions. Matches the user cannot see are dropped.
- Creates issue links (`Relates`) through the Jira REST API, scope `write:jira-work`.
- Reacts to Jira issue events to keep the screenshot index current.

**Open-source components used inside Forge:** `forge-sql-orm` and Drizzle ORM (database access and migrations), Tesseract.js (OCR), transformers.js and ONNX Runtime with `all-MiniLM-L6-v2` (embeddings).

**Not used:** Forge LLMs, Rovo and Teamwork Graph. All AI processing is local to the Forge runtime.

## Built with

Forge, Forge SQL (TiDB `VECTOR`), Forge Queues and Events, forge-sql-orm, Drizzle ORM, Tesseract.js, ONNX Runtime, transformers.js, React, Atlaskit, TypeScript, Vite

## Category

Apps for Software Teams

## Testing instructions

1. Open the installation link: `<INSTALL LINK>` and install the app on a Jira Cloud site.
2. Open any issue that has a PNG screenshot attached. Indexing starts automatically (or click **Scan now**).
3. Attach a similar screenshot, or a crop of it, to a second issue. The _Screenshot Insights_ panel shows the match and the changed words.
4. Open the _Screenshot Insights Search_ global page, type words from a screenshot, or paste an image with Ctrl+V.

Limits: PNG up to 8 MB, English OCR.
