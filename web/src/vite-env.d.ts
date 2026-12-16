/// <reference types="vite/client" />

/** School-specific links, filled in from .env at build time (web/vite.config.ts). */
declare const __SITE__: { canvasUrl: string; handshakeUrl: string; careerUrl: string; careerLabel: string; schoolMailUrl: string; homeLabel: string; homeCities: string[] };
