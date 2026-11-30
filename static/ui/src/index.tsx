// SPDX-FileCopyrightText: 2025-2026 Vasyl Zakharchenko
// SPDX-License-Identifier: MIT

import React from "react";
import "@atlaskit/css-reset/dist/bundle.css";
import { createRoot } from "react-dom/client";
import { view } from "@forge/bridge";
import { App } from "./App";
import { SearchPage } from "./SearchPage";

const container = document.getElementById("root");
const root = createRoot(container!);

// One Custom UI resource serves both modules: the issue panel and the global search page.
const renderApp = async () => {
  let isGlobalPage = false;
  try {
    const context = await view.getContext();
    isGlobalPage = context.extension?.type === "jira:globalPage";
  } catch (e) {
    console.error(e);
  }
  root.render(isGlobalPage ? <SearchPage /> : <App />);
};
view.theme
  .enable()
  .then(() => renderApp())
  .catch((e) => {
    console.error(e.message);
    void renderApp();
  });
