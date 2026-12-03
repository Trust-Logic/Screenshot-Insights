// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import Resolver from "@forge/resolver";
import { APP_BINDINGS } from "../../bindings";
import { FORGE_INJECTION_TOKENS } from "../../constants";
import {
  AdminRealtimeTokenController,
  GetProgressController,
  GetSettingsController,
  SaveSettingsController,
  StartIndexingController,
} from "../../controllers";
import { withContainer } from "../../core/decorators";

const ADMIN_BINDINGS = [
  ...APP_BINDINGS,
  { name: FORGE_INJECTION_TOKENS.GetSettingsController, bind: GetSettingsController },
  { name: FORGE_INJECTION_TOKENS.SaveSettingsController, bind: SaveSettingsController },
  { name: FORGE_INJECTION_TOKENS.GetProgressController, bind: GetProgressController },
  {
    name: FORGE_INJECTION_TOKENS.AdminRealtimeTokenController,
    bind: AdminRealtimeTokenController,
  },
  { name: FORGE_INJECTION_TOKENS.StartIndexingController, bind: StartIndexingController },
] as const;

/** Admin / configure page: settings, progress, "Index now". */
export const admin = withContainer(...ADMIN_BINDINGS)((container, resolver: Resolver) => {
  container
    .get<GetSettingsController>(FORGE_INJECTION_TOKENS.GetSettingsController)
    .register(resolver, container);
  container
    .get<SaveSettingsController>(FORGE_INJECTION_TOKENS.SaveSettingsController)
    .register(resolver, container);
  container
    .get<GetProgressController>(FORGE_INJECTION_TOKENS.GetProgressController)
    .register(resolver, container);
  container
    .get<AdminRealtimeTokenController>(FORGE_INJECTION_TOKENS.AdminRealtimeTokenController)
    .register(resolver, container);
  container
    .get<StartIndexingController>(FORGE_INJECTION_TOKENS.StartIndexingController)
    .register(resolver, container);
});
