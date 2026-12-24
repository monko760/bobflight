/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/** Bundles test-status-disarm.tsx with StatusPage useHost swapped for the test stub, then runs it. */
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here, "test-status-disarm.bundle.mjs");
const owners = [path.join("src", "pages", "StatusPage.tsx")];
let swapped = 0;
await build({
  entryPoints: [path.join(here, "test-status-disarm.tsx")],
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
if (swapped !== 1) throw new Error(`expected StatusPage useHost imports to be swapped (1), got ${swapped}`);
await import(pathToFileURL(outfile).href);
