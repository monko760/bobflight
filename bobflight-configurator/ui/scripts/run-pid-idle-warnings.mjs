/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
/** Bundles the F4/N5 PID page render test with PidPage's useHost swapped for the test stub. */
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here, "test-pid-idle-warnings.bundle.mjs");
const pages = [path.join("src", "pages", "PidPage.tsx")];
let swapped = 0;
await build({
  entryPoints: [path.join(here, "test-pid-idle-warnings.tsx")],
  bundle: true, platform: "node", format: "esm", packages: "external", outfile, jsx: "automatic", logLevel: "warning",
  define: { "import.meta.env": "{}" },
  plugins: [{
    name: "use-host-stub",
    setup(b) {
      b.onResolve({ filter: /(^|\/)hooks\/useHost$/ }, (args) => {
        if (!pages.some((p) => args.importer.endsWith(p))) return undefined;
        swapped++;
        return { path: path.join(here, "fixtures", "useHostStub.ts") };
      });
    },
  }],
});
if (swapped !== 1) throw new Error("expected PidPage's useHost import to be swapped once, got " + swapped);
await import(pathToFileURL(outfile).href);
