/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/** Bundles test-n9-crsf-telemetry.tsx with ReceiverPage's and PowerBatteryPage's (and StoragePanel family) useHost swapped for the test stub, then runs it. */
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here, "test-n9-crsf-telemetry.bundle.mjs");
const owners = [path.join("src", "pages", "ReceiverPage.tsx"), path.join("src", "pages", "PowerBatteryPage.tsx"), path.join("src", "components", "StoragePanel.tsx"), path.join("src", "components", "BackupRestoreSection.tsx"), path.join("src", "components", "SettingsDiffSection.tsx")];
let swapped = 0;
await build({
  entryPoints: [path.join(here, "test-n9-crsf-telemetry.tsx")],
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
if (swapped < 2) throw new Error("expected ReceiverPage/PowerBatteryPage useHost swapped, got " + swapped);
await import(pathToFileURL(outfile).href);
