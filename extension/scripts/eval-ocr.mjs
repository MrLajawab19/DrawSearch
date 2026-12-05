import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createWorker } from 'tesseract.js';
import { prepareForOcr } from '../src/shared/imagePrep.ts';

const EXTENSION_ROOT = path.resolve(import.meta.dirname, '..');
const IMAGES_DIR = path.join(EXTENSION_ROOT, 'tests', 'fixtures', 'images');
const TESSDATA_DIR = path.join(EXTENSION_ROOT, 'public', 'ocr', 'tessdata');

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').trim();
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

function computeCer(expected, actual) {
  const exp = normalizeText(expected);
  const act = normalizeText(actual);
  if (exp.length === 0) {
    return act.length === 0 ? 0 : 1;
  }
  return levenshtein(exp, act) / exp.length;
}

function encodeRgbaToPngBuffer(rgbaImage) {
  const png = new PNG({ width: rgbaImage.width, height: rgbaImage.height });
  png.data = Buffer.from(rgbaImage.data);
  return PNG.sync.write(png);
}

function formatPct(cer) {
  return `${(cer * 100).toFixed(2)}%`;
}

async function main() {
  if (!fs.existsSync(IMAGES_DIR)) {
    console.log(
      `[eval:ocr] Fixture directory not found (${path.relative(EXTENSION_ROOT, IMAGES_DIR)}). Nothing to evaluate.`,
    );
    return;
  }

  const entries = fs.readdirSync(IMAGES_DIR, { withFileTypes: true });
  const pairs = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.png'))
    .map((entry) => {
      const base = entry.name.slice(0, -4);
      const pngPath = path.join(IMAGES_DIR, entry.name);
      const txtPath = path.join(IMAGES_DIR, `${base}.txt`);
      return { name: entry.name, pngPath, txtPath };
    })
    .filter((item) => fs.existsSync(item.txtPath))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (pairs.length === 0) {
    console.log(
      `[eval:ocr] ${path.relative(EXTENSION_ROOT, IMAGES_DIR)} has no matching .png + .txt pairs yet. Add image fixtures to run OCR evaluation.`,
    );
    return;
  }

  if (!fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata'))) {
    console.log(
      `[eval:ocr] Local traineddata not found at ${path.relative(EXTENSION_ROOT, TESSDATA_DIR)}. Skipping OCR evaluation.`,
    );
    return;
  }

  let worker = null;
  try {
    worker = await createWorker('eng', 1, {
      langPath: TESSDATA_DIR,
      gzip: false,
      cacheMethod: 'none',
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(
      `[eval:ocr] Unable to start Tesseract Node worker (possibly blocked by environment/Application Control): ${msg}`,
    );
    return;
  }

  const rows = [];
  try {
    for (const pair of pairs) {
      const expected = fs.readFileSync(pair.txtPath, 'utf8');
      const rawBuffer = fs.readFileSync(pair.pngPath);
      const decoded = PNG.sync.read(rawBuffer);
      const rgba = {
        data: new Uint8ClampedArray(decoded.data),
        width: decoded.width,
        height: decoded.height,
      };

      const rawResult = await worker.recognize(rawBuffer);
      const rawCer = computeCer(expected, rawResult.data?.text ?? '');

      const prep = prepareForOcr(rgba);
      const prepBuffer = encodeRgbaToPngBuffer(prep.image);
      const prepResult = await worker.recognize(prepBuffer);
      const prepCer = computeCer(expected, prepResult.data?.text ?? '');

      rows.push({
        sample: pair.name,
        rawCer,
        prepCer,
        steps: prep.steps.join(' -> '),
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(`[eval:ocr] OCR evaluation interrupted: ${msg}`);
    return;
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // ignore cleanup failure
      }
    }
  }

  const avgRawCer = rows.reduce((s, r) => s + r.rawCer, 0) / rows.length;
  const avgPrepCer = rows.reduce((s, r) => s + r.prepCer, 0) / rows.length;

  console.log('\nOCR Character Error Rate (CER) Evaluation');
  console.log('Sample'.padEnd(28) + 'Raw CER'.padEnd(12) + 'Prep CER'.padEnd(12) + 'Steps');
  console.log('-'.repeat(84));
  for (const row of rows) {
    console.log(
      row.sample.padEnd(28) +
        formatPct(row.rawCer).padEnd(12) +
        formatPct(row.prepCer).padEnd(12) +
        row.steps,
    );
  }
  console.log('-'.repeat(84));
  console.log(
    'AVERAGE'.padEnd(28) + formatPct(avgRawCer).padEnd(12) + formatPct(avgPrepCer),
  );
  console.log('');
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`[eval:ocr] Non-fatal error: ${msg}`);
});
