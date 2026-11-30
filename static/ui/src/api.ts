// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import { invoke } from "@forge/bridge";

/** Calls a resolver and returns its plain result (the bridge may wrap it with metadata). */
export const call = async <T>(
  name: string,
  payload?: Record<string, unknown>,
): Promise<T> => (await invoke(name, payload)) as T;
