// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import React from "react";
import Heading from "@atlaskit/heading";
import SectionMessage from "@atlaskit/section-message";
import Spinner from "@atlaskit/spinner";
import { token } from "@atlaskit/tokens";
import { Box, Inline, Stack } from "@atlaskit/primitives/compiled";

export type Tone =
  "information" | "success" | "warning" | "error" | "discovery";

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
