/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here, "test-gyro-type-setup.bundle.mjs");
await build({
  entryPoints: [path.join(here, "test-gyro-type-setup.tsx")],
  bundle: true, platform: "node", format: "esm", packages: "external", outfile, jsx: "automatic", logLevel: "warning",
  plugins: [{ name: "use-host-stub", setup(b) {
    b.onResolve({ filter: /(^|\/)hooks\/useHost$/ }, (args) => args.importer.endsWith(path.join("src", "pages", "SetupPage.tsx")) ? { path: path.join(here, "fixtures", "useHostStub.ts") } : undefined);
  } }],
});
await import(pathToFileURL(outfile).href);
