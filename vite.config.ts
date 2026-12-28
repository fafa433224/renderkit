import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      // Local dev: API/MCP calls go to the zero-dependency mock (scripts/studio-mock-api.mjs).
      // In production the Worker serves the SPA and the API on the same origin, so the
      // fetch paths in src/lib/api.ts stay relative.
      proxy: {
        '/api': 'http://127.0.0.1:8799',
        '/health': 'http://127.0.0.1:8799',
        '/estimate': 'http://127.0.0.1:8799',
        '/render': 'http://127.0.0.1:8799',
        '/status': 'http://127.0.0.1:8799',
        '/jobs': 'http://127.0.0.1:8799',
        '/films': 'http://127.0.0.1:8799',
        '/mcp': 'http://127.0.0.1:8799',
        '/samples': 'http://127.0.0.1:8799',
        '/openapi.json': 'http://127.0.0.1:8799',
        '/llms.txt': 'http://127.0.0.1:8799',
        '/llms-full.txt': 'http://127.0.0.1:8799',
      },
    },
  };
});
