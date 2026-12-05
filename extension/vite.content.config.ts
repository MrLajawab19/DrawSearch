import path from 'node:path';
import { defineConfig } from 'vite';

// Separate single-file IIFE build so chrome.scripting.executeScript can inject
// content.js as a classic script without ES module import statements.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    minify: false,
    lib: {
      entry: path.resolve(import.meta.dirname, 'src/content/content.ts'),
      name: 'DrawSearchContent',
      formats: ['iife'],
      fileName: () => 'content.js',
    },
  },
});
