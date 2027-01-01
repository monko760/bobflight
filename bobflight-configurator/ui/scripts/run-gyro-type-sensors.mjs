/* Copyright 2026 Robert Leclercq — SPDX-License-Identifier: Apache-2.0 */
import {build} from 'esbuild';import {fileURLToPath,pathToFileURL} from 'node:url';import path from 'node:path';
const here=path.dirname(fileURLToPath(import.meta.url));const outfile=path.join(here,'test-gyro-type-sensors.bundle.mjs');
await build({entryPoints:[path.join(here,'test-gyro-type-sensors.tsx')],bundle:true,platform:'node',format:'esm',packages:'external',jsx:'automatic',outfile,plugins:[{name:'calibration-state-stubs',setup(b){b.onResolve({filter:/\/(useSensorTelemetry|StoragePanel)$/},args=>args.importer.endsWith('SensorsPage.tsx')?{path:path.join(here,'fixtures/calibrationUiStub.tsx')}:undefined);}}]});
await import(pathToFileURL(outfile).href);
