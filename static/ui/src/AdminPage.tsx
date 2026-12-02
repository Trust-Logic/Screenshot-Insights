// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import React, { useEffect, useState } from "react";
import Button from "@atlaskit/button/new";
import Heading from "@atlaskit/heading";
import { RadioGroup } from "@atlaskit/radio";
import { Inline, Stack } from "@atlaskit/primitives/compiled";
import { AskRovo } from "./AskRovo";
import { call } from "./api";
import { IndexProgress } from "./IndexProgress";
import { InstallingNote, Muted, Note } from "./ui";

interface Settings {
  windowMonths: number;
  windowOptions: number[];
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const AdminPage = () => {
  const [settings, setSettings] = useState<Settings>();
  const [months, setMonths] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    call<Settings>("getSettings")
      .then((s) => {
        setSettings(s);
        setMonths(s.windowMonths);
      })
      .catch((e) => setError(message(e)));
  }, []);

  const save = async () => {
    if (months === undefined) return;
    setSaving(true);
    setSaved(false);
    setError(undefined);
    try {
      const result = await call<{ windowMonths: number }>("saveSettings", { windowMonths: months });
      setSettings((s) => (s ? { ...s, windowMonths: result.windowMonths } : s));
      setSaved(true);
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  };

  if (!settings && !error) {
    return (
      <Stack space="space.100">
        <InstallingNote />
        <Note loading title="Loading settings…" />
      </Stack>
    );
  }

  return (
    <Stack space="space.200">
      <Inline spread="space-between" alignBlock="center">
        <Heading size="large">Similar Issue Finder</Heading>
        <AskRovo />
      </Inline>
      <IndexProgress />
      <Stack space="space.100">
        <Heading size="small" id="window-label">
          Look back
        </Heading>
        <Muted>
          Only documents and screenshots attached within this period are indexed and matched. The
          change applies to images indexed from now on.
        </Muted>
        {settings && (
          <RadioGroup
            labelId="window-label"
            value={String(months)}
            onChange={(e) => {
              setMonths(Number(e.currentTarget.value));
              setSaved(false);
            }}
            options={settings.windowOptions.map((m) => ({
              name: "window",
              value: String(m),
              label: `${m} months`,
            }))}
          />
        )}
      </Stack>
      {error && (
        <Note tone="error" title="Something went wrong">
          {error}
        </Note>
      )}
      {saved && <Note tone="success" title="Saved" />}
      <div>
        <Button
          appearance="primary"
          isLoading={saving}
          isDisabled={!settings || months === settings.windowMonths}
          onClick={save}
        >
          Save
        </Button>
      </div>
    </Stack>
  );
};
