// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import React from "react";
import Heading from "@atlaskit/heading";
import SectionMessage from "@atlaskit/section-message";
import Spinner from "@atlaskit/spinner";
import { token } from "@atlaskit/tokens";
import { Box, Inline, Stack } from "@atlaskit/primitives/compiled";
import { useInstalling } from "./api";

export type Tone = "information" | "success" | "warning" | "error" | "discovery";

/** Status / empty / error message (Atlassian SectionMessage); `loading` shows a spinner instead. */
export const Note = ({
  tone = "information",
  title,
  loading,
  children,
}: {
  tone?: Tone;
  title: string;
  loading?: boolean;
  children?: React.ReactNode;
}) =>
  loading && !children ? (
    <Inline space="space.100" alignBlock="center">
      <Spinner size="small" label={title} />
      <span>{title}</span>
    </Inline>
  ) : (
    <SectionMessage appearance={tone} title={title}>
      {loading && <Spinner size="small" label="Loading" />}
      {children}
    </SectionMessage>
  );

/** Shown while the app is being installed: its database is made ready, and the page asks again by itself. */
export const InstallingNote = () =>
  useInstalling() ? (
    <Note loading tone="discovery" title="The app is being installed">
      The first start after the installation takes a minute. This page keeps trying and shows the
      result when the app is ready.
    </Note>
  ) : null;

/** A bordered result card; `good` is a confident match. */
export const ResultBox = ({
  title,
  good,
  children,
}: {
  title: string;
  good?: boolean;
  children: React.ReactNode;
}) => (
  <Box
    padding="space.150"
    backgroundColor="elevation.surface"
    style={{
      border: `1px solid ${token(good ? "color.border.success" : "color.border")}`,
      borderRadius: 8,
    }}
  >
    <Stack space="space.100">
      <Heading size="small">{title}</Heading>
      {children}
    </Stack>
  </Box>
);

export const Muted = ({ children }: { children: React.ReactNode }) => (
  <span style={{ color: token("color.text.subtle") }}>{children}</span>
);
