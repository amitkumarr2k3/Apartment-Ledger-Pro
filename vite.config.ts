// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

export default defineConfig({
  vite: {
    server: {
      proxy: {
        "/api": {
          target: "http://127.0.0.1:4010",
          changeOrigin: false,
          timeout: 15 * 60 * 1000,
          proxyTimeout: 15 * 60 * 1000,
        },
      },
    },
  },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  // Docker deployment builds a plain Node SSR server (dropped into the `ssr`
  // container). The Lovable sandbox still forces `cloudflare-module` because it
  // sets DEV_SERVER__PROJECT_PATH, so the preview keeps working unchanged.
  nitro: { preset: "node-server" },
});
