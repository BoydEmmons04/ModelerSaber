import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Set by docker-compose.dev.yml: the dev server sits behind nginx on 443.
const behindProxy = process.env.VITE_DEV_BEHIND_PROXY === '1';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    host: true,
    port: 5173,
    strictPort: true,

    // Bind mounts from Windows/macOS do not deliver inotify events into a
    // Linux container, so the watcher must poll to see edits.
    watch: behindProxy || process.env.VITE_DEV_POLL === '1'
      ? { usePolling: true, interval: 300 }
      : undefined,

    // Behind nginx the browser reaches the site on 443, so the HMR client has
    // to be told where to open its websocket — it cannot infer 5173 from the
    // page URL.
    hmr: behindProxy ? { protocol: 'wss', host: 'localhost', clientPort: 443 } : undefined,

    proxy: {
      '/api': {
        // Unused when running behind nginx (same origin handles /api there).
        // For a standalone `npm run dev`, defaults to an API started with
        // `npm run dev` in server/; set VITE_API_TARGET=https://localhost to
        // point at the Docker stack instead. `secure: false` accepts its
        // self-signed certificate. Dev server only — never in a build.
        target: process.env.VITE_API_TARGET ?? 'http://localhost:4000',
        changeOrigin: false,
        secure: false,
      },
    },
  },
});
