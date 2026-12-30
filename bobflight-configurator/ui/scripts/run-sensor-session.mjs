// SPDX-License-Identifier: Apache-2.0
import {build} from "esbuild";
import {fileURLToPath, pathToFileURL} from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here,"test-sensor-session.bundle.mjs");
await build({
  entryPoints:[path.join(here,"test-sensor-session.tsx")], outfile, bundle:true, platform:"node",
  format:"esm", packages:"external", jsx:"automatic", define:{"import.meta.env":"{}"},
  alias:{"@bobflight/protocol":path.resolve(here,"../../protocol/src/index.ts")},
  plugins:[{name:"mock-host-only",setup(b){
    // The shell keeps two unrelated pages mounted even on the Sensors tab.
    b.onResolve({filter:/\/pages\/(Flasher|Blackbox)Page$/},args=>
      ({path:path.basename(args.path),namespace:"inactive-page"}));
    b.onLoad({filter:/.*/,namespace:"inactive-page"},args=>
      ({contents:`export const ${args.path} = () => null;`}));
    b.onResolve({filter:/\/useHost$/},()=>({path:path.join(here,"fixtures/useHostStub.ts")}));
  }}]
});
await import(pathToFileURL(outfile).href);
