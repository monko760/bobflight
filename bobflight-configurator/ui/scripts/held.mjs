// SPDX-License-Identifier: Apache-2.0
import {build} from "esbuild";
import {fileURLToPath, pathToFileURL} from "node:url";
import path from "node:path";
const here = path.dirname(fileURLToPath(import.meta.url));
const outfile = path.join(here,"held.bundle.mjs");
await build({
  entryPoints:[path.join(here,"held.tsx")], outfile, bundle:true, platform:"node",
  format:"esm", packages:"external", jsx:"automatic", define:{"import.meta.env":"{}"},
  alias:{"@bobflight/protocol":path.resolve(here,"../../protocol/src/index.ts")},
  plugins:[{name:"mock-host-only",setup(b){
    b.onResolve({filter:/\/useHost$/},()=>({path:path.join(here,"fixtures/useHostStub.ts")}));
    b.onResolve({filter:/^\.\/(pages|components)\//},a=>a.importer.endsWith('App.tsx')&&!a.path.endsWith('ActionDock')&&!a.path.endsWith('SensorsPage')&&!a.path.endsWith('OlderFirmwareBanner')?{path:path.basename(a.path),namespace:'inactive'}:undefined);
    b.onLoad({filter:/.*/,namespace:'inactive'},a=>({contents:'export const '+a.path+'=()=>null'}));
  }}]
});
await import(pathToFileURL(outfile).href);
