import fs from 'node:fs';
import path from 'node:path';

const distDir = path.resolve(import.meta.dirname, '..', 'dist');

const requiredFiles = [
  'manifest.json',
  'background.js',
  'content.js',
  'lens-upload.html',
  'lens-upload.js',
  'offscreen.html',
  'offscreen.js',
  'notice.html',
  'onboarding.html',
  'onboarding.js',
  'options.html',
  'options.js',
  'ocr/worker.min.js',
  'ocr/tesseract-core.wasm.js',
  'ocr/tesseract-core-simd.wasm.js',
  'ocr/tesseract-core-lstm.wasm.js',
  'ocr/tesseract-core-simd-lstm.wasm.js',
  'ocr/tessdata/eng.traineddata',
];

const missing = [];
let totalBytes = 0;

function walkSize(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkSize(fullPath);
    } else {
      totalBytes += fs.statSync(fullPath).size;
    }
  }
}

for (const rel of requiredFiles) {
  const full = path.join(distDir, rel);
  if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
    missing.push(rel);
  }
}

if (missing.length > 0) {
  console.error('[check:ocr-assets] Missing or empty required dist files:');
  for (const file of missing) {
    console.error(`  - ${file}`);
  }
  process.exit(1);
}

// Confirm eng.traineddata is uncompressed (not gzipped 0x1f 0x8b)
const trainedDataPath = path.join(distDir, 'ocr/tessdata/eng.traineddata');
const header = Buffer.alloc(2);
const fd = fs.openSync(trainedDataPath, 'r');
fs.readSync(fd, header, 0, 2, 0);
fs.closeSync(fd);
if (header[0] === 0x1f && header[1] === 0x8b) {
  console.error(
    '[check:ocr-assets] eng.traineddata appears gzip-compressed, expected uncompressed traineddata.',
  );
  process.exit(1);
}

walkSize(distDir);
const mb = (totalBytes / (1024 * 1024)).toFixed(2);
console.log(
  `[check:ocr-assets] OK: all ${requiredFiles.length} required files present in dist/ (total dist size: ${mb} MB / ${totalBytes} bytes)`,
);
