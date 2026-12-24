/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/** Bundles test-n12-pid-extras.tsx with useHost of PidPage, AngleHorizonSection, PidExtrasSection, ScopedDefaults and AccelCalSavedNote swapped for the test stub, then runs it. */
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here, "test-n12-pid-extras.bundle.mjs");
const owners = [path.join("src", "pages", "PidPage.tsx"), path.join("src", "components", "AngleHorizonSection.tsx"), path.join("src", "components", "PidExtrasSection.tsx"), path.join("src", "components", "ScopedDefaults.tsx"), path.join("src", "components", "AccelCalSavedNote.tsx")];
let swapped = 0;
await build({
  entryPoints: [path.join(here, "test-n12-pid-extras.tsx")],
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
if (swapped < 1) throw new Error("expected useHost swapped for PidPage, got " + swapped);
await import(pathToFileURL(outfile).href);
