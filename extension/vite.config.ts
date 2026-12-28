import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function sanitizeWorkerCdnFallbacks(code: string): string {
  let out = code
    .replaceAll(
      '"https://cdn.jsdelivr.net/npm/tesseract.js-core@v".concat(s.substring(1))',
      '"ocr"',
    )
    .replaceAll(
      '"https://cdn.jsdelivr.net/npm/@tesseract.js-data/".concat(i,m?"/4.0.0_best_int":"/4.0.0")',
      '"ocr/tessdata"',
    );

  // Fallback regex in case tesseract.js minification changes across patch versions
  out = out
    .replace(
      /"https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js-core@v"/g,
      '"ocr"',
    )
    .replace(
      /"https:\/\/cdn\.jsdelivr\.net\/npm\/@tesseract\.js-data\/"/g,
      '"ocr/tessdata"',
    );

  return out;
}

function sanitizeOffscreenCdnFallbacks(code: string): string {
  return code.replace(
    /`https:\/\/cdn\.jsdelivr\.net\/npm\/tesseract\.js@v\$\{[^}]+\}\/dist\/worker\.min\.js`/g,
    '"ocr/worker.min.js"',
  );
}

function copyStockTesseractAssets(): Plugin {
  return {
    name: 'copy-stock-tesseract-assets',
    load(id) {
      // Strip package manager metadata keys ("unpkg", "jsdelivr", etc.) from
      // tesseract.js/package.json while preserving version & dependencies.
      if (/[\\/]node_modules[\\/]tesseract\.js[\\/]package\.json$/.test(id)) {
        const raw = fs.readFileSync(id, 'utf8');
        const pkg = JSON.parse(raw) as {
          name?: string;
          version?: string;
          dependencies?: Record<string, string>;
        };
        return JSON.stringify({
          name: pkg.name,
          version: pkg.version,
          dependencies: pkg.dependencies,
        });
      }
      return null;
    },
    closeBundle() {
      const distDir = path.resolve(import.meta.dirname, 'dist');
      const ocrDistDir = path.join(distDir, 'ocr');
      fs.mkdirSync(ocrDistDir, { recursive: true });

      const workerSrc = path.resolve(
        import.meta.dirname,
        'node_modules/tesseract.js/dist/worker.min.js',
      );
      const rawWorker = fs.readFileSync(workerSrc, 'utf8');
      const sanitizedWorker = sanitizeWorkerCdnFallbacks(rawWorker);
      if (sanitizedWorker === rawWorker) {
        throw new Error(
          '[copy-stock-tesseract-assets] Expected CDN URLs in worker.min.js were not matched.',
        );
      }
      fs.writeFileSync(
        path.join(ocrDistDir, 'worker.min.js'),
        sanitizedWorker,
        'utf8',
      );

      const offscreenPath = path.join(distDir, 'offscreen.js');
      if (fs.existsSync(offscreenPath)) {
        const rawOffscreen = fs.readFileSync(offscreenPath, 'utf8');
        const sanitizedOffscreen = sanitizeOffscreenCdnFallbacks(rawOffscreen);
        if (sanitizedOffscreen === rawOffscreen) {
          throw new Error(
            '[copy-stock-tesseract-assets] Expected workerPath CDN URL in dist/offscreen.js was not matched.',
          );
        }
        fs.writeFileSync(offscreenPath, sanitizedOffscreen, 'utf8');
      }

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
