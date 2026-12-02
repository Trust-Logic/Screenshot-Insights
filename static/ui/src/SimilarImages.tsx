// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import React, { useCallback, useEffect, useRef, useState } from "react";
import Button from "@atlaskit/button/new";
import Lozenge from "@atlaskit/lozenge";
import { Inline, Stack } from "@atlaskit/primitives/compiled";
import { Muted, Note, ResultBox } from "./ui";
import { router, view } from "@forge/bridge";
import { AskRovo } from "./AskRovo";
import { call } from "./api";
import { useRealtimeRefresh } from "./useRealtimeRefresh";

interface SimilarMatch {
  attachmentId: string;
  filename: string;
  matchAttachmentId: string;
  matchFilename: string;
  issueKey: string;
  summary: string;
  status: string;
  similarity: number;
  wordOverlap: number;
  verdict: "same" | "similar" | "different";
  sameError: boolean;
  removed: string[];
  added: string[];
  alreadyLinked: boolean;
}

interface SimilarResult {
  imageCount: number;
  pending: number;
  matches: SimilarMatch[];
}

const percent = (v: number) => `${Math.round(v * 100)}%`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const MatchCard = ({ match, onLinked }: { match: SimilarMatch; onLinked: () => void }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const link = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("linkIssue", { issueKey: match.issueKey });
      onLinked();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const changed = [...match.removed.map((w) => `−${w}`), ...match.added.map((w) => `+${w}`)];
  return (
    <ResultBox
      good={match.verdict === "same" || match.sameError}
      title={`${match.sameError ? "Same error text" : match.verdict === "same" ? "Same page" : "Similar page"} in ${match.issueKey} (${percent(match.similarity)} match)`}
    >
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <span>
            {match.summary} — {match.matchFilename}
          </span>
          {match.status && <Lozenge>{match.status}</Lozenge>}
        </Inline>
        {changed.length > 0 && <Muted>Changed words: {changed.slice(0, 16).join(" ")}</Muted>}
        {error && (
          <Note tone="error" title="Something went wrong">
            {error}
          </Note>
        )}
        <Inline space="space.100">
          {match.alreadyLinked ? (
            <span>Already linked to this issue</span>
          ) : (
            <Button appearance="primary" isDisabled={busy} onClick={link}>
              Link as related
            </Button>
          )}
          <Button appearance="subtle" onClick={() => router.navigate(`/browse/${match.issueKey}`)}>
            Open {match.issueKey}
          </Button>
        </Inline>
      </Stack>
    </ResultBox>
  );
};

/** The question for the agent: about this issue, when its key can be read from the context. */
async function rovoPrompt(): Promise<string> {
  let key: string | undefined;
  try {
    const context = (await view.getContext()) as { extension?: { issue?: { key?: string } } };
    key = context.extension?.issue?.key;
  } catch {
    key = undefined;
  }
  return `Find issues with documents or screenshots similar to those of ${key ?? "this issue"}`;
}

export const SimilarImages = () => {
  const [result, setResult] = useState<SimilarResult>();
  const [error, setError] = useState<string>();
  const [scanning, setScanning] = useState(false);
  const autoScanned = useRef(false);

  const load = useCallback(async () => {
    try {
      const next = await call<SimilarResult>("findSimilar");
      setResult(next);
      setError(undefined);
      // The issue event may not fire for every attachment change: the panel itself queues the
      // indexing once when it sees images that are not indexed yet (idempotent on the backend).
      if (next.pending > 0 && !autoScanned.current) {
        autoScanned.current = true;
        await call("scanIssue");
      }
    } catch (e) {
      setError(message(e));
    }
  }, []);

  useEffect(() => {
    // load() only sets state after the awaited resolver call, never synchronously
    // oxlint-disable-next-line react/set-state-in-effect
    void load();
  }, [load]);

  // Newly attached images are indexed in the background. When that is done, or an image that
  // matches ours was indexed in another issue, the indexer sends an event to the channel of THIS
  // issue (it knows which issues are related), and the panel looks again. There is no polling. The
  // event carries no data: findSimilar answers.
  useRealtimeRefresh("getRealtimeToken", "issue", load);

  const scan = async () => {
    setScanning(true);
    try {
      await call("scanIssue");
    } catch (e) {
      setError(message(e));
    } finally {
      setScanning(false);
    }
  };

  if (error) {
    return (
      <Note tone="error" title="Something went wrong">
        {error}
      </Note>
    );
  }
  if (!result) {
    return <Note loading title="Looking for similar documents…" />;
  }
  if (result.imageCount === 0) return null;

  return (
    <Stack space="space.100">
      <Inline spread="space-between" alignBlock="center">
        <Muted>Documents and screenshots like the ones of this issue</Muted>
        <AskRovo getPrompt={rovoPrompt} />
      </Inline>
      {result.pending > 0 && (
        <Note tone="discovery" loading title="Reading new documents and screenshots…">
          <Inline space="space.100" alignBlock="center">
            <span>
              {result.pending} image(s) of this issue are being read (OCR) and compared with other
              issues.
            </span>
            <Button isLoading={scanning} onClick={scan}>
              Scan now
            </Button>
          </Inline>
        </Note>
      )}
      {result.matches.map((m) => (
        <MatchCard key={m.issueKey} match={m} onLinked={load} />
      ))}
      {result.pending === 0 && result.matches.length === 0 && (
        <Note title="No similar documents">
          No similar documents or screenshots found in other issues.
        </Note>
      )}
    </Stack>
  );
};
