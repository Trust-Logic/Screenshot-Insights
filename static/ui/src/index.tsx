// SPDX-FileCopyrightText: 2026 Vasyl Zakharchenko
// SPDX-License-Identifier: APACHE 2.0

import React from "react";
import "@atlaskit/css-reset/dist/bundle.css";
import { createRoot } from "react-dom/client";
import { view } from "@forge/bridge";
import { App } from "./App";
import { SearchPage } from "./SearchPage";
import { AdminPage } from "./AdminPage";

const container = document.getElementById("root");
const root = createRoot(container!);

// One Custom UI resource serves the issue panel, the global search page and the admin page.
const renderApp = async () => {
  let moduleType: string | undefined;
  try {
    const context = await view.getContext();
    moduleType = context.extension?.type;
  } catch (e) {
    console.error(e);
  }
  if (moduleType === "jira:adminPage") root.render(<AdminPage />);
  else if (moduleType === "jira:globalPage") root.render(<SearchPage />);
  else root.render(<App />);
};
view.theme
  .enable()
  .then(() => renderApp())
  .catch((e) => {
    console.error(e.message);
    void renderApp();
  });
