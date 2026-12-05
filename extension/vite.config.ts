import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function copyStockTesseractAssets(): Plugin {
  return {
    name: 'copy-stock-tesseract-assets',
    closeBundle() {
      const ocrDistDir = path.resolve(import.meta.dirname, 'dist', 'ocr');
      fs.mkdirSync(ocrDistDir, { recursive: true });

      const workerSrc = path.resolve(
        import.meta.dirname,
        'node_modules/tesseract.js/dist/worker.min.js',
      );
      fs.copyFileSync(workerSrc, path.join(ocrDistDir, 'worker.min.js'));

      const coreFiles = [
        'tesseract-core.wasm.js',
        'tesseract-core-simd.wasm.js',
        'tesseract-core-lstm.wasm.js',
        'tesseract-core-simd-lstm.wasm.js',
      ];
      for (const file of coreFiles) {
        const src = path.resolve(
          import.meta.dirname,
          'node_modules/tesseract.js-core',
          file,
        );
        fs.copyFileSync(src, path.join(ocrDistDir, file));
      }
    },
  };
}

export default defineConfig({
  plugins: [copyStockTesseractAssets()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    rollupOptions: {
      input: {
        background: path.resolve(
          import.meta.dirname,
          'src/background/background.ts',
        ),
        'lens-upload': path.resolve(import.meta.dirname, 'lens-upload.html'),
        notice: path.resolve(import.meta.dirname, 'notice.html'),
        offscreen: path.resolve(import.meta.dirname, 'offscreen.html'),
        onboarding: path.resolve(import.meta.dirname, 'onboarding.html'),
        options: path.resolve(import.meta.dirname, 'options.html'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
