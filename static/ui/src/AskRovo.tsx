// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import React, { useEffect, useState } from "react";
import Button from "@atlaskit/button/new";
import RovoChatIcon from "@atlaskit/icon/core/rovo-chat";
import { rovo } from "@forge/bridge";
import { Muted } from "./ui";

/** The agent of manifest.yml (`rovo:agent`: its key and its name). */
const AGENT = {
  type: "forge",
  agentKey: "screenshot-insights-agent",
  agentName: "Similar Issue Finder",
} as const;

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * "Ask Rovo": opens the Rovo chat with the Similar Issue Finder agent, with a question or, without
 * `getPrompt`, with an empty prompt. It is only shown when Rovo is enabled for the site (and where
 * the page can open the chat at all).
 */
export const AskRovo = ({ getPrompt }: { getPrompt?: () => string | Promise<string> }) => {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    rovo
      .isEnabled()
      .then((value) => alive && setEnabled(value === true))
      .catch(() => undefined); // no Rovo here: no button
    return () => {
      alive = false;
    };
  }, []);

  if (!enabled) return null;

  const ask = async () => {
    setError(undefined);
    try {
      const prompt = getPrompt ? await getPrompt() : "";
      await rovo.open(prompt ? { ...AGENT, prompt } : AGENT);
    } catch (e) {
      setError(message(e));
    }
  };

  return (
    <>
      <Button
        onClick={ask}
        iconBefore={(iconProps) => <RovoChatIcon {...iconProps} color="currentColor" />}
      >
        Ask Rovo
      </Button>
      {error && <Muted>Could not open Rovo: {error}</Muted>}
    </>
  );
};
