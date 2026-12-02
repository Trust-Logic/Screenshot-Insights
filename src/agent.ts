// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import { fetchBaseUrl, fetchIssueSummary } from "./jira";
import { describeError } from "./progress";
import { schemaReady } from "./schema";
import { searchByText } from "./search";
import { findSimilarMatches } from "./similar";

/**
 * Rovo actions of the Similar Issue Finder agent. They return text and links only (a Rovo answer
 * is text), and every issue in an answer was loaded as the user who asked, so issues the user
 * cannot see never appear. Failures come back as `{ error }` for the agent to explain.
 */

const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const MAX_QUERY_CHARS = 200;
const MAX_ISSUES = 10;

type Failure = { error: string };

const percent = (similarity: number | null): number | null =>
  similarity === null ? null : Math.round(similarity * 100);

const linkOf = (baseUrl: string, issueKey: string) => `${baseUrl}/browse/${issueKey}`;

async function guarded<T>(name: string, run: () => Promise<T>): Promise<T | Failure> {
  try {
    if (!(await schemaReady())) {
      return { error: "The app is still being installed, try again in a minute" };
    }
    return await run();
  } catch (e) {
    console.error(`The action ${name} failed: ${describeError(e).details}`);
    return { error: "The search failed, try again later" };
  }
}

/** Issues with a document or image like the ones of this issue. */
export const findSimilarIssuesAction = (payload: { issueKey?: string }) =>
  guarded("find-similar-issues", async () => {
    const issueKey = String(payload?.issueKey ?? "")
      .trim()
      .toUpperCase();
    if (!ISSUE_KEY.test(issueKey)) return { error: "Give an issue key like PROJ-123" };
    if (!(await fetchIssueSummary(issueKey))) {
      return { error: `The issue ${issueKey} does not exist or you cannot see it` };
    }
    const [result, baseUrl] = await Promise.all([findSimilarMatches(issueKey), fetchBaseUrl()]);
    return {
      issueKey,
      documents: result.imageCount,
      notIndexedYet: result.pending,
      similarIssues: result.matches.map((m) => ({
        issueKey: m.issueKey,
        summary: m.summary,
        status: m.status,
        link: linkOf(baseUrl, m.issueKey),
        similarityPercent: percent(m.similarity),
        verdict: m.verdict,
        sameErrorText: m.sameError,
        document: m.filename,
        similarDocument: m.matchFilename,
      })),
    };
  });

/** Issues whose documents or images contain the words (or the meaning) of the query. */
export const searchIssuesByTextAction = (payload: { query?: string }) =>
  guarded("search-issues-by-text", async () => {
    const query = String(payload?.query ?? "")
      .trim()
      .slice(0, MAX_QUERY_CHARS);
    if (!query) return { error: "Give the words to look for in the documents and screenshots" };
    const [{ results }, baseUrl] = await Promise.all([searchByText(query), fetchBaseUrl()]);
    // the best document per issue, in the order of the search
    const seen = new Set<string>();
    const issues = [];
    for (const r of results) {
      if (seen.has(r.issueKey)) continue;
      seen.add(r.issueKey);
      issues.push({
        issueKey: r.issueKey,
        summary: r.summary,
        status: r.status,
        link: linkOf(baseUrl, r.issueKey),
        document: r.filename || null,
        textFound: r.textMatch,
        foundInIssueText: r.issueTextMatch,
        similarityPercent: percent(r.similarity),
        textOnDocument: r.snippet,
      });
      if (issues.length >= MAX_ISSUES) break;
    }
    return { query, issues };
  });
