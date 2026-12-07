import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: { main: resolve(__dirname, 'src/main/main.ts') },
      },
    },
  },
  preload: {
    build: {
      // Sandboxowany preload nie może ładować modułów z node_modules –
      // preload importuje wyłącznie pliki bez zależności zewnętrznych.
      rollupOptions: {
        input: { preload: resolve(__dirname, 'src/preload/preload.ts') },
        output: { format: 'cjs' },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/renderer/index.html') },
      },
    },
    plugins: [react()],
  },
});
