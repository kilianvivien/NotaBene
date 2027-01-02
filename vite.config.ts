import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';

// https://vite.dev/config/
import pkg from './package.json' with { type: 'json' };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Single source of truth for the version the app reports (and that the MCP
  // `get_app_state` tool hands to agents).
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    // The hosted demo (`vercel.json`). A constant rather than an env read, so
    // every demo branch is folded away from the desktop bundle.
    __DEMO__: JSON.stringify(process.env.VITE_DEMO === '1'),
  },
  // Tauri drives the dev server; fail loudly rather than silently picking
  // another port, which would leave the shell pointing at nothing.
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        // Dialogs load on first use, which would otherwise leave every icon
        // they share with the shell in a file of its own at launch.
        codeSplitting: { groups: [{ name: 'icons', test: /lucide-react/ }] },
      },
    },
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/tests/setup.ts'],
    // The core's WASM is read from disk under Vitest; the browser fetches it.
    alias: [
      {
        find: /^@\/lib\/core\/load$/,
        replacement: fileURLToPath(
          new URL('./src/lib/core/load.node.ts', import.meta.url),
        ),
      },
    ],
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
  },
});
