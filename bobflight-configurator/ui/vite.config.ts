import { defineConfig } from "vite";
import { localHexBuilderPlugin } from "../scripts/local-hex-builder.mjs";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { nodePolyfills } from "vite-plugin-node-polyfills";

// Capture HEAD once. A source archive may be unpacked inside an unrelated repo.
function configuratorRevision(): string {
  try {
    const output = execFileSync("git", ["rev-parse", "--show-prefix", "--verify", "HEAD"], {
      cwd: __dirname,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    });
    const [prefix, sha] = output.trim().split(/\r?\n/);
    if (prefix === "bobflight-configurator/ui/" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) {
      return sha.slice(0, 12);
    }
  } catch {
    // Git or repository metadata may be unavailable.
  }
  return "unknown";
}

export default defineConfig(({ command }) => ({
  plugins: [
    localHexBuilderPlugin(),
    react(),
    nodePolyfills({
      include: ["buffer", "events", "process", "util", "stream"],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
  ],
  resolve: {
    alias: {
      // Browser: compile protocol TS source as ESM (avoid CJS dist + serialport/events).
      "@bobflight/protocol": path.resolve(
        __dirname,
        "../protocol/src/index.ts",
      ),
      // serialport is Node-native — stub for browser mock / Web Serial builds.
      serialport: path.resolve(__dirname, "src/shims/serialport-stub.ts"),
    },
  },
  optimizeDeps: {
    include: ["buffer", "events"],
    // Protocol is aliased to TS source; serialport is stubbed — do not prebundle package entry.
    exclude: ["@bobflight/protocol", "serialport"],
  },
  define: {
    global: "globalThis",
    __CONFIGURATOR_REVISION__: JSON.stringify(configuratorRevision()),
    __CONFIGURATOR_DEV_SERVER__: command === "serve",
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, "..")],
    },
  },
  build: {
    commonjsOptions: {
      include: [/node_modules/],
      transformMixedEsModules: true,
    },
  },
}));
