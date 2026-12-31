import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => {
  if (mode === 'content') {
    return {
      publicDir: false,
      build: {
        outDir: 'dist',
        emptyOutDir: false,
        lib: {
          entry: fileURLToPath(new URL('src/content/index.ts', import.meta.url)),
          name: 'GradeXContent',
          formats: ['iife'],
          fileName: () => 'content.js',
        },
      },
    };
  }

  return {
    plugins: [react()],
    publicDir: 'public',
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: {
          sidepanel: fileURLToPath(new URL('sidepanel.html', import.meta.url)),
          background: fileURLToPath(new URL('src/background/serviceWorker.ts', import.meta.url)),
        },
        output: {
          entryFileNames: (chunkInfo) =>
            chunkInfo.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js',
          chunkFileNames: 'assets/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash][extname]',
        },
      },
    },
    test: {
      environment: 'jsdom',
      globals: false,
      setupFiles: ['@testing-library/jest-dom/vitest'],
    },
  };
});
