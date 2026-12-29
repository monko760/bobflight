/// <reference types="vite/client" />

declare const __CONFIGURATOR_REVISION__: string;
declare const __CONFIGURATOR_DEV_SERVER__: boolean;

interface ImportMetaEnv {
  readonly VITE_PROTOCOL_MODE?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
