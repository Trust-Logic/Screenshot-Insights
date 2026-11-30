// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import React, { useCallback, useEffect, useRef, useState } from "react";
import Button from "@atlaskit/button/new";
import { token } from "@atlaskit/tokens";
import Lozenge from "@atlaskit/lozenge";
import { Box, Inline, Stack } from "@atlaskit/primitives/compiled";
import { Muted, Note, ResultBox } from "./ui";
import { router } from "@forge/bridge";
import { call } from "./api";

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

const POLL_MS = 8000;
const POLL_FOR_MS = 5 * 60 * 1000;
const percent = (v: number) => `${Math.round(v * 100)}%`;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const MatchCard = ({
  match,
  onLinked,
}: {
  match: SimilarMatch;
  onLinked: () => void;
}) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [diff, setDiff] = useState<string>();

  const showDiff = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await call<{ highlightedPng: string }>("compare", {
        attachmentA: match.matchAttachmentId,
        attachmentB: match.attachmentId,
      });
      setDiff(result.highlightedPng);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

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

  const changed = [
    ...match.removed.map((w) => `−${w}`),
    ...match.added.map((w) => `+${w}`),
  ];
  return (
    <ResultBox
      good={match.verdict === "same" || match.sameError}
      title={`${match.sameError ? "Same error text" : match.verdict === "same" ? "Same screen" : "Similar screen"} in ${match.issueKey} (${percent(match.similarity)} match)`}
    >
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center">
          <span>
            {match.summary} — {match.matchFilename}
          </span>
          {match.status && <Lozenge>{match.status}</Lozenge>}
        </Inline>
        {changed.length > 0 && (
          <Muted>Changed words: {changed.slice(0, 16).join(" ")}</Muted>
        )}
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
          <Button isLoading={busy && !diff} onClick={showDiff}>
            Show what changed
          </Button>
          <Button
            appearance="subtle"
            onClick={() => router.navigate(`/browse/${match.issueKey}`)}
          >
            Open {match.issueKey}
          </Button>
        </Inline>
        {diff && (
          <Box>
            <img
              alt="Difference to the similar image"
              style={{ maxWidth: "100%", borderRadius: 3 }}
              src={`data:image/png;base64,${diff}`}
            />
          </Box>
        )}
      </Stack>
    </ResultBox>
  );
};

export const SimilarImages = () => {
  const [result, setResult] = useState<SimilarResult>();
  const [error, setError] = useState<string>();
  const [scanning, setScanning] = useState(false);
  const [startedAt] = useState(() => Date.now());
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

  // Newly attached images are indexed in the background: keep looking for a few minutes.
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (Date.now() - startedAt < POLL_FOR_MS) void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load, startedAt]);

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
    return <Note loading title="Looking for similar screenshots…" />;
  }
  if (result.imageCount === 0) return null;

  return (
    <Stack space="space.100">
      {result.pending > 0 && (
        <Note tone="discovery" loading title="Reading new screenshots…">
          <Inline space="space.100" alignBlock="center">
            <span>
              {result.pending} image(s) of this issue are being read (OCR) and
              compared with other issues.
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
        <Note title="No similar screenshots">
          No similar screenshots found in other issues.
        </Note>
      )}
    </Stack>
  );
};
