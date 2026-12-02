# Privacy Policy

**Similar Issue Finder: Documents & Scans** (the "app")
Effective date: 2 December 2026

## In short

- The app reads the documents, scans and screenshots attached to Jira issues, turns them into text, and keeps that text and a numeric fingerprint of it (an embedding) in Atlassian's Forge storage for your Jira site, so they can be searched.
- **Nothing leaves Atlassian.** The app does not send any document, text, issue data or usage data to the developer or to any other third party. It calls no external service and no external AI model. All processing runs inside Atlassian Forge.
- The app only **reads** Jira. It never changes an issue, a comment or a link.
- Every result is checked as the person who is looking. Someone who cannot open an issue never sees its documents in the app, in a search or in a Rovo answer.

## Who we are

The app is developed by Vasyl Zakharchenko (Trust-Logic). Questions about this policy or about your data: vzakharchenko@trust-logic.net.

The app runs on the Atlassian Forge platform. Atlassian hosts the app, its storage and its logs, and Atlassian's own terms and privacy policy apply to the platform. The developer does not operate any server of its own for this app.

## What the app processes

| Data                                                                                        | Why                                                      | How                                                                                      |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Attachments of Jira issues (PNG, JPEG and PDF files up to 8 MB; the first 5 pages of a PDF) | To read the text on them                                 | Downloaded through the Jira REST API, read in memory by the OCR, and not stored as files |
| The issue key, summary and status of a found issue                                          | To show a result and to check that the person may see it | Read through the Jira REST API as the viewing user; shown, not stored                    |
| The text of an image you paste or drop on the search page                                   | To search by it                                          | Read in memory for that one request and not stored                                       |
| The words you type in the search or the question you ask the Rovo agent                     | To search                                                | Used for that request only; the app does not keep a history of searches                  |
| Your Jira permissions                                                                       | To make sure you only see what you may see               | Checked by Jira on every request                                                         |

The documents may contain personal data (names, addresses, amounts, signatures). The app treats it as part of the content of your Jira site: it does not look for, extract, classify or share personal data, and it does not create profiles of people.

## What the app stores, and where

All of it is stored in Atlassian Forge hosted storage that belongs to your Jira site installation, and in nowhere else:

- **Forge SQL** (an index of the documents): the identifier of the attachment, the issue key, the file name, the text read from the document (cleaned words, the error lines and the full text), a numeric embedding of the text and of its four quarters, and the time the attachment was created. Plus a list of attachments waiting to be indexed.
- **Forge key-value storage:** one setting of the administrator (how many months back documents are indexed) and short technical records (when a background job ran and the last error message of a job). An error message never contains the text of a document or an SQL query.

The app does not store the files themselves, and it does not store the names or e-mail addresses of users.

## What the app does not do

- It does not send data to the developer, to analytics or advertising services, or to any external API or AI model (the app declares no external egress in its Forge manifest).
- It does not use your documents to train any model. The models (Tesseract OCR, MiniLM, a cross-encoder reranker, PDFium) are fixed files that ship inside the app and run locally in Forge.
- It does not use cookies or tracking of its own.
- It does not sell or share data.

## Rovo and MCP

The app provides actions and an MCP server to Atlassian Rovo. When you ask Rovo a question, Rovo calls the app's action with the words of the question or an issue key. The app searches its index **as you** and returns a short list (issue, status, link and why it matches). What Rovo, or an MCP client you connected, does with that list is governed by the privacy terms of Atlassian and of that client, not of this app. Other MCP clients can use the app only after a site administrator allows them in Atlassian Administration.

## Permissions

The app requests only: `read:jira-work` (to read issues), `read:attachment:jira` (to download attachments) and `storage:app` (to keep its setting).

## How long the data is kept, and how to remove it

- The index of a document is kept as long as the app is installed on the site. Only attachments created within the look-back window that the administrator chooses (3, 6 or 9 months) are indexed.
- **Uninstalling the app** from a site removes the app's Forge storage of that site, as described by Atlassian for Forge apps.
  =- Technical logs (identifiers, counts and error messages, never the text of a document) are kept by Atlassian in the Forge logs of the app.

## Security

Data is processed and stored inside Atlassian's infrastructure, in storage isolated for your site. Access to Jira is always through the Jira REST API with the permissions of the person who asks (or, for background indexing, of the app). Data in transit is protected by Atlassian's platform.

## Changes to this policy

If this policy changes, the new version is published at the same address with a new effective date. A change that affects what data the app collects will be announced in the app's listing before it takes effect.

## Contact

vzakharchenko@trust-logic.net
