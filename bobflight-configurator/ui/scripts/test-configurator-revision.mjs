/* SPDX-License-Identifier: Apache-2.0 */
// Render only the shell. No pages, connection, Vite server or browser.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const bundle = new URL("./test-configurator-revision.bundle.mjs", import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL("../src/App.tsx", import.meta.url))],
  outfile: fileURLToPath(bundle),
  bundle: true, platform: "node", format: "esm", packages: "external", jsx: "automatic",
  plugins: [{
    name: "shell-only",
    setup(b) {
      b.onResolve({ filter: /\/useHost$/ }, () => ({
        path: fileURLToPath(new URL("./fixtures/useHostStub.ts", import.meta.url)),
      }));
      b.onResolve({ filter: /^\.\/(pages|components)\// }, ({ path }) => ({ path, namespace: "stub" }));
      b.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => ({
        contents: `export const ${path.split("/").pop()} = () => null;`,
      }));
    },
  }],
});

globalThis.__setupTestHost = { connectionStatus: "disconnected" };
for (const [dev, revision, expected] of [
  [true, "0123456789ab", "Dev server start revision · 0123456789ab"],
  [false, "abcdef123456", "Build revision · abcdef123456"],
  [true, "unknown", "Dev server start revision · unknown"],
  [undefined, undefined, "Build revision · unknown"],
]) {
  globalThis.__CONFIGURATOR_DEV_SERVER__ = dev;
  globalThis.__CONFIGURATOR_REVISION__ = revision;
  const { Shell } = await import(`${bundle}?case=${revision}`);
  const html = renderToStaticMarkup(createElement(Shell));
  assert.ok(html.includes(expected), expected);
}
console.log("PASS disconnected Configurator revision labels");
