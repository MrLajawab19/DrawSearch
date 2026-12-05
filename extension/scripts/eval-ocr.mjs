import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createWorker, PSM } from 'tesseract.js';
import {
  buildOcrCandidates,
  computeMeanWordConfidence,
  computeOutsideWordBoxEdgeRatio,
  prepareForOcr,
  scoreOcrResult,
  shouldRunExtraOcrPasses,
} from '../src/shared/imagePrep.ts';

const EXTENSION_ROOT = path.resolve(import.meta.dirname, '..');
const IMAGES_DIR = path.join(EXTENSION_ROOT, 'tests', 'fixtures', 'images');
const DEFAULT_TESSDATA_DIR = path.join(EXTENSION_ROOT, 'public', 'ocr', 'tessdata');
const MAX_PASSES = 4;
const TIME_BUDGET_MS = 4000;

function parseArgs(argv) {
  let langDir = process.env.EVAL_TESSDATA_DIR || DEFAULT_TESSDATA_DIR;
  let dpi = process.env.EVAL_USER_DEFINED_DPI || '300';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--lang-dir' && argv[i + 1]) {
      langDir = path.resolve(argv[++i]);
    } else if (argv[i] === '--dpi' && argv[i + 1]) {
      dpi = argv[++i];
    }
  }
  return { langDir, dpi };
}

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

async function recognizeWithPsm(worker, state, buffer, psm) {
  if (state.currentPsm !== psm) {
    const params = {
      tessedit_pageseg_mode: psm === 11 ? PSM.SPARSE_TEXT : PSM.AUTO,
    };
    if (state.dpi && state.dpi !== 'none') {
      params.user_defined_dpi = String(state.dpi);
    }
    await worker.setParameters(params);
    state.currentPsm = psm;
  }
  const result = await worker.recognize(buffer);
  const words = (result.data?.words ?? []).map((w) => ({
    text: w.text ?? '',
    confidence: w.confidence ?? 0,
    bbox: w.bbox ?? { x0: 0, y0: 0, x1: 0, y1: 0 },
  }));
  return {
    text: result.data?.text ?? '',
    words,
  };
}

async function runNewPipeline(worker, state, rgba) {
  const startMs = performance.now();
  const candidates = buildOcrCandidates(rgba).slice(0, MAX_PASSES);

  const cand1 = candidates[0];
  const res1 = await recognizeWithPsm(
    worker,
    state,
    encodeRgbaToPngBuffer(cand1.image),
    cand1.psm,
  );
  const score1 = scoreOcrResult(res1.words);
  const outsideRatio = computeOutsideWordBoxEdgeRatio(
    rgba,
    res1.words.map((w) => w.bbox),
    cand1.scale,
  );

  let best = { cand: cand1, res: res1, score: score1 };
  let passesUsed = 1;

  const needExtra = shouldRunExtraOcrPasses({
    width: rgba.width,
    height: rgba.height,
    wordCount: res1.words.length,
    meanConfidence: score1.meanConfidence,
    outsideEdgeRatio: outsideRatio,
  });

  if (needExtra) {
    for (let i = 1; i < candidates.length; i++) {
      if (performance.now() - startMs >= TIME_BUDGET_MS) {
        break;
      }
      const cand = candidates[i];
      const res = await recognizeWithPsm(
        worker,
        state,
        encodeRgbaToPngBuffer(cand.image),
        cand.psm,
      );
      passesUsed += 1;
      const sc = scoreOcrResult(res.words);
      if (sc.score > best.score.score) {
        best = { cand, res, score: sc };
      }
    }
  }

  return {
    text: best.res.text,
    words: best.res.words.length,
    picked: `${best.cand.id}/p${best.cand.psm}`,
    passes: passesUsed,
    elapsedMs: Math.round(performance.now() - startMs),
  };
}

async function main() {
  const { langDir, dpi } = parseArgs(process.argv.slice(2));
  const modelPath = path.join(langDir, 'eng.traineddata');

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

  if (!fs.existsSync(modelPath)) {
    console.log(
      `[eval:ocr] Local traineddata not found at ${modelPath}. Skipping OCR evaluation.`,
    );
    return;
  }

  const modelBytes = fs.statSync(modelPath).size;
  console.log(
    `[eval:ocr] Using traineddata: ${modelPath} (${(modelBytes / (1024 * 1024)).toFixed(2)} MiB), user_defined_dpi=${dpi}`,
  );

  let worker = null;
  try {
    worker = await createWorker('eng', 1, {
      langPath: langDir,
      gzip: false,
      cacheMethod: 'none',
    });
    if (dpi && dpi !== 'none') {
      await worker.setParameters({ user_defined_dpi: String(dpi) });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(
      `[eval:ocr] Unable to start Tesseract Node worker (possibly blocked by environment/Application Control): ${msg}`,
    );
    return;
  }

  const state = { currentPsm: 3, dpi };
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

      const rawStart = performance.now();
      const rawRes = await recognizeWithPsm(worker, state, rawBuffer, 3);
      const rawMs = Math.round(performance.now() - rawStart);
      const rawCer = computeCer(expected, rawRes.text);

      const prevStart = performance.now();
      const prevPrep = prepareForOcr(rgba);
      const prevRes = await recognizeWithPsm(
        worker,
        state,
        encodeRgbaToPngBuffer(prevPrep.image),
        3,
      );
      const prevMs = Math.round(performance.now() - prevStart);
      const prevCer = computeCer(expected, prevRes.text);
      const prevMean = computeMeanWordConfidence(prevRes.words);

      const nextRes = await runNewPipeline(worker, state, rgba);
      const nextCer = computeCer(expected, nextRes.text);

      rows.push({
        sample: pair.name,
        rawCer,
        rawWords: rawRes.words.length,
        rawMs,
        prevCer,
        prevWords: prevRes.words.length,
        prevMean,
        prevMs,
        nextCer,
        nextWords: nextRes.words,
        nextMs: nextRes.elapsedMs,
        picked: `${nextRes.picked} (${nextRes.passes}x)`,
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

  const avg = (getter) => rows.reduce((s, r) => s + getter(r), 0) / rows.length;

  console.log('\nOCR Pipeline Evaluation (Raw vs. Prev Prepared vs. New Multi-Candidate)');
  console.log(
    'Sample'.padEnd(24) +
      'Raw CER/W/ms'.padEnd(20) +
      'Prev CER/W/ms'.padEnd(20) +
      'New CER/W/ms'.padEnd(20) +
      'Picked',
  );
  console.log('-'.repeat(104));
  for (const r of rows) {
    const rawCol = `${formatPct(r.rawCer)}/${r.rawWords}w/${r.rawMs}ms`;
    const prevCol = `${formatPct(r.prevCer)}/${r.prevWords}w/${r.prevMs}ms`;
    const nextCol = `${formatPct(r.nextCer)}/${r.nextWords}w/${r.nextMs}ms`;
    console.log(
      r.sample.padEnd(24) +
        rawCol.padEnd(20) +
        prevCol.padEnd(20) +
        nextCol.padEnd(20) +
        r.picked,
    );
  }
  console.log('-'.repeat(104));
  console.log(
    'AVERAGE'.padEnd(24) +
      `${formatPct(avg((r) => r.rawCer))}/${avg((r) => r.rawWords).toFixed(1)}w/${Math.round(avg((r) => r.rawMs))}ms`.padEnd(20) +
      `${formatPct(avg((r) => r.prevCer))}/${avg((r) => r.prevWords).toFixed(1)}w/${Math.round(avg((r) => r.prevMs))}ms`.padEnd(20) +
      `${formatPct(avg((r) => r.nextCer))}/${avg((r) => r.nextWords).toFixed(1)}w/${Math.round(avg((r) => r.nextMs))}ms`,
  );
  console.log('');
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`[eval:ocr] Non-fatal error: ${msg}`);
});
