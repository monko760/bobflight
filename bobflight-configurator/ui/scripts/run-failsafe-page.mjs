/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/** Bundles test-failsafe-page.tsx with useHost of FailsafePage, StoragePanel, BackupRestoreSection and SettingsDiffSection swapped for the test stub, then runs it. */
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here, "test-failsafe-page.bundle.mjs");
const owners = [path.join("src", "pages", "FailsafePage.tsx"), path.join("src", "components", "StoragePanel.tsx"), path.join("src", "components", "BackupRestoreSection.tsx"), path.join("src", "components", "SettingsDiffSection.tsx")];
let swapped = 0;
await build({
  entryPoints: [path.join(here, "test-failsafe-page.tsx")],
  bundle: true, platform: "node", format: "esm", packages: "external", outfile, jsx: "automatic", logLevel: "warning",
  plugins: [{
    name: "use-host-stub",
    setup(b) {
      b.onResolve({ filter: /(^|\/)hooks\/useHost$/ }, (args) => {
        if (!owners.some((o) => args.importer.endsWith(o))) return undefined;
        swapped++;
        return { path: path.join(here, "fixtures", "useHostStub.ts") };
      });
    },
  }],
});
if (swapped < 4) throw new Error(`expected useHost swapped for FailsafePage, StoragePanel, BackupRestoreSection and SettingsDiffSection, got ${swapped}`);
await import(pathToFileURL(outfile).href);
