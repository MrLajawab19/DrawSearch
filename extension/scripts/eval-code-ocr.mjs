import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { createWorker, PSM } from 'tesseract.js';
import { createServer } from 'vite';

const EXTENSION_ROOT = path.resolve(import.meta.dirname, '..');
const CODE_FIXTURES_DIR = path.join(EXTENSION_ROOT, 'tests', 'fixtures', 'code-ocr');
const BANNER_FIXTURES_DIR = path.join(EXTENSION_ROOT, 'tests', 'fixtures', 'images');
const DEFAULT_TESSDATA_DIR = path.join(EXTENSION_ROOT, 'public', 'ocr', 'tessdata');

function parseArgs(argv) {
  let outJson = null;
  let baselineJson = null;
  let includeBanners = true;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outJson = path.resolve(argv[++i]);
    } else if (argv[i] === '--baseline' && argv[i + 1]) {
      baselineJson = path.resolve(argv[++i]);
    } else if (argv[i] === '--skip-banners') {
      includeBanners = false;
    }
  }
  return { outJson, baselineJson, includeBanners };
}

function normalizeNewlines(text) {
  return text.replace(/\r\n/g, '\n').trimEnd();
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Int32Array(n + 1);
  let curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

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

function charAccuracy(expected, actual) {
  const exp = normalizeNewlines(expected);
  const act = normalizeNewlines(actual);
  if (exp.length === 0) return act.length === 0 ? 1 : 0;
  return Math.max(0, 1 - levenshtein(exp, act) / exp.length);
}

function lineAndIndentMetrics(expected, actual) {
  const expLines = normalizeNewlines(expected).split('\n');
  const actLines = normalizeNewlines(actual).split('\n');

  let exactLines = 0;
  let indentTotal = 0;
  let indentMatched = 0;

  for (let i = 0; i < expLines.length; i++) {
    const expLine = expLines[i];
    const actLine = actLines[i] ?? '';
    if (expLine === actLine) exactLines += 1;

    if (expLine.trim().length > 0) {
      indentTotal += 1;
      const expIndent = (expLine.match(/^( *)/) || ['', ''])[1].length;
      const actIndent = (actLine.match(/^( *)/) || ['', ''])[1].length;
      if (expIndent === actIndent) indentMatched += 1;
    }
  }

  return {
    totalLines: expLines.length,
    exactLines,
    lineAcc: expLines.length > 0 ? exactLines / expLines.length : 1,
    indentTotal,
    indentMatched,
    indentAcc: indentTotal > 0 ? indentMatched / indentTotal : 1,
    exactBlock: normalizeNewlines(expected) === normalizeNewlines(actual),
  };
}

function encodeRgbaToPngBuffer(rgba) {
  const png = new PNG({ width: rgba.width, height: rgba.height });
  png.data = Buffer.from(rgba.data);
  return PNG.sync.write(png);
}

function computeCandidateCharWidth(words) {
  let totalW = 0;
  let totalC = 0;
  for (const w of words) {
    const len = w.text.trim().length;
    const width = w.bbox.x1 - w.bbox.x0;
    if (len > 0 && width > 0) {
      totalW += width;
      totalC += len;
    }
  }
  if (totalC === 0) return 8;
  return Math.max(4, Math.min(30, totalW / totalC));
}

async function recognizeCandidate(worker, state, rgba, psm, extraParams = {}) {
  const paramKey = JSON.stringify({ psm, extraParams });
  if (state.lastParamKey !== paramKey) {
    await worker.setParameters({
      tessedit_pageseg_mode: psm === 11 ? PSM.SPARSE_TEXT : psm === 6 ? PSM.SINGLE_BLOCK : PSM.AUTO,
      user_defined_dpi: '300',
      preserve_interword_spaces: extraParams.preserve_interword_spaces ?? '0',
    });
    state.lastParamKey = paramKey;
  }
  const result = await worker.recognize(encodeRgbaToPngBuffer(rgba));
  const words = (result.data?.words ?? []).map((w) => ({
    text: w.text ?? '',
    confidence: w.confidence ?? 0,
    bbox: w.bbox ?? { x0: 0, y0: 0, x1: 0, y1: 0 },
  }));
  return { words, text: result.data?.text ?? '' };
}

async function main() {
  const { outJson, baselineJson, includeBanners } = parseArgs(process.argv.slice(2));

  const vite = await createServer({
    root: EXTENSION_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  let worker = null;
  try {
    const imagePrep = await vite.ssrLoadModule('/src/shared/imagePrep.ts');
    const wordSelection = await vite.ssrLoadModule('/src/shared/wordSelection.ts');
    const codeClean = await vite.ssrLoadModule('/src/shared/codeClean.ts');
    const selectionStyle = await vite.ssrLoadModule('/src/shared/selectionStyle.ts');

    worker = await createWorker('eng', 1, {
      langPath: DEFAULT_TESSDATA_DIR,
      gzip: false,
      cacheMethod: 'none',
    });

    const state = { lastParamKey: '' };
    const metaFiles = fs
      .readdirSync(CODE_FIXTURES_DIR)
      .filter((f) => f.endsWith('.meta.json'))
      .sort();

    const codeResults = [];
    let peakRssMb = 0;

    for (const metaFile of metaFiles) {
      const meta = JSON.parse(fs.readFileSync(path.join(CODE_FIXTURES_DIR, metaFile), 'utf8'));
      const pngBuf = fs.readFileSync(path.join(CODE_FIXTURES_DIR, `${meta.id}.png`));
      const expected = fs.readFileSync(path.join(CODE_FIXTURES_DIR, `${meta.id}.expected.txt`), 'utf8');
      const decoded = PNG.sync.read(pngBuf);
      const rawCrop = {
        data: new Uint8ClampedArray(decoded.data),
        width: decoded.width,
        height: decoded.height,
      };

      const t0 = performance.now();
      const pass1Cand =
        typeof imagePrep.buildPrimaryOcrCandidate === 'function'
          ? imagePrep.buildPrimaryOcrCandidate(rawCrop)
          : imagePrep.buildOcrCandidates(rawCrop)[0];
      const resp1 = await recognizeCandidate(
        worker,
        state,
        pass1Cand.image,
        pass1Cand.psm,
        {
          preserve_interword_spaces: pass1Cand.preserveInterwordSpaces ? '1' : '0',
        },
      );

      let bestCand = pass1Cand;
      let bestResp = resp1;
      let bestScore = imagePrep.scoreOcrResult(resp1.words);

      const mapScaled = (words, scale) =>
        words.map((w) => ({
          text: w.text,
          confidence: w.confidence,
          bbox: {
            x0: w.bbox.x0 / scale,
            y0: w.bbox.y0 / scale,
            x1: w.bbox.x1 / scale,
            y1: w.bbox.y1 / scale,
          },
        }));
      const buildPreview = (words, scale) => {
        const scaled = mapScaled(words, scale);
        const ordered = wordSelection.orderWordsInReadingOrder(scaled);
        return ordered.length > 0
          ? wordSelection.selectedText(
              ordered,
              wordSelection.selectAll(ordered.length),
              computeCandidateCharWidth(scaled),
            )
          : '';
      };

      const pass1Preview = buildPreview(resp1.words, pass1Cand.scale);
      if (
        typeof imagePrep.shouldRunAdaptiveCodePass === 'function' &&
        imagePrep.shouldRunAdaptiveCodePass(pass1Cand, resp1.words, bestScore, pass1Preview)
      ) {
        const codeCand = imagePrep.buildAdaptiveCodeCandidate(rawCrop);
        const codeResp = await recognizeCandidate(worker, state, codeCand.image, codeCand.psm, {
          preserve_interword_spaces: codeCand.preserveInterwordSpaces ? '1' : '0',
        });
        const codePreview = buildPreview(codeResp.words, codeCand.scale);
        if (
          imagePrep.shouldPreferAdaptiveCodeCandidate(
            { words: resp1.words, text: pass1Preview },
            { words: codeResp.words, text: codePreview },
          )
        ) {
          bestCand = codeCand;
          bestResp = codeResp;
          bestScore = imagePrep.scoreOcrResult(codeResp.words, { isCode: true });
        }
      } else if (selectionStyle.ENABLE_EXTRA_OCR_PASSES && imagePrep.shouldRunExtraOcrPasses(bestScore)) {
        const gate = { totalWordCount: resp1.words.length, scoreResult: bestScore };
        const candidates = imagePrep.buildOcrCandidates(rawCrop).slice(0, 3);
        for (let i = 1; i < candidates.length; i++) {
          const cand = candidates[i];
          const resp = await recognizeCandidate(worker, state, cand.image, cand.psm, {
            preserve_interword_spaces: cand.preserveInterwordSpaces ? '1' : '0',
          });
          const sc = imagePrep.scoreOcrResult(resp.words);
          if (imagePrep.shouldAcceptExtraCandidate(gate, { totalWordCount: resp.words.length, scoreResult: sc }) && sc.score > bestScore.score) {
            bestCand = cand;
            bestResp = resp;
            bestScore = sc;
          }
        }
      }

      // Map words back to rawCrop CSS coordinates
      const ocrScale = bestCand.scale;
      const allWords = bestResp.words.map((w) => ({
        text: w.text,
        confidence: w.confidence,
        bbox: {
          x0: w.bbox.x0 / ocrScale,
          y0: w.bbox.y0 / ocrScale,
          x1: w.bbox.x1 / ocrScale,
          y1: w.bbox.y1 / ocrScale,
        },
      }));
      const indexedAll = wordSelection.orderWordsInReadingOrder(allWords);
      const unfilteredText =
        indexedAll.length > 0
          ? wordSelection.selectedText(
              indexedAll,
              wordSelection.selectAll(indexedAll.length),
              computeCandidateCharWidth(allWords),
            )
          : '';

      const filtered = imagePrep.filterReliableOcrWordsWithReport(bestResp.words, { unfilteredText });
      const mappedReliable = filtered.kept.map((w) => ({
        text: w.text,
        confidence: w.confidence,
        bbox: {
          x0: w.bbox.x0 / ocrScale,
          y0: w.bbox.y0 / ocrScale,
          x1: w.bbox.x1 / ocrScale,
          y1: w.bbox.y1 / ocrScale,
        },
      }));
      const indexedReliable = wordSelection.orderWordsInReadingOrder(mappedReliable);
      const spaceW =
        typeof imagePrep.estimateMonospaceCharWidth === 'function'
          ? imagePrep.estimateMonospaceCharWidth(mappedReliable)
          : computeCandidateCharWidth(mappedReliable);

      const rawText =
        indexedReliable.length > 0
          ? wordSelection.selectedText(indexedReliable, wordSelection.selectAll(indexedReliable.length), spaceW)
          : '';

      const mixedRes = codeClean.cleanMixedText(rawText);
      const hasCode = mixedRes.codeBlockCount > 0;
      const cls = {
        isCode: hasCode,
        language: mixedRes.language,
        languages: mixedRes.languages,
        codeBlockCount: mixedRes.codeBlockCount,
      };
      const finalOutput = hasCode ? mixedRes.cleaned : rawText;

      const elapsedMs = Math.round(performance.now() - t0);
      const rssMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
      if (rssMb > peakRssMb) peakRssMb = rssMb;

      const cAcc = charAccuracy(expected, finalOutput);
      const lineM = lineAndIndentMetrics(expected, finalOutput);

      let langOk = true;
      if (meta.category === 'prose') {
        langOk = !cls.isCode;
      } else if (meta.category === 'code') {
        langOk = cls.isCode && cls.language === meta.language;
      }

      codeResults.push({
        id: meta.id,
        theme: meta.theme,
        category: meta.category,
        expectedLang: meta.language,
        detectedLang: cls.language,
        isCode: cls.isCode,
        langOk,
        charAcc: Number((cAcc * 100).toFixed(2)),
        lineAcc: Number((lineM.lineAcc * 100).toFixed(2)),
        indentAcc: Number((lineM.indentAcc * 100).toFixed(2)),
        exactBlock: lineM.exactBlock,
        elapsedMs,
        candId: `${bestCand.id}/p${bestCand.psm}/s${bestCand.scale}`,
        expected: normalizeNewlines(expected),
        actual: normalizeNewlines(finalOutput),
        rawText: normalizeNewlines(rawText),
      });
    }

    // Optional banner/prose regression check on first 6 images in tests/fixtures/images
    const bannerResults = [];
    if (includeBanners && fs.existsSync(BANNER_FIXTURES_DIR)) {
      const bannerPngs = fs
        .readdirSync(BANNER_FIXTURES_DIR)
        .filter((f) => f.endsWith('.png'))
        .sort()
        .slice(0, 6);
      for (const name of bannerPngs) {
        const base = name.slice(0, -4);
        const txtPath = path.join(BANNER_FIXTURES_DIR, `${base}.txt`);
        if (!fs.existsSync(txtPath)) continue;
        const expected = fs.readFileSync(txtPath, 'utf8');
        const decoded = PNG.sync.read(fs.readFileSync(path.join(BANNER_FIXTURES_DIR, name)));
        const rawCrop = {
          data: new Uint8ClampedArray(decoded.data),
          width: decoded.width,
          height: decoded.height,
        };
        const cand = imagePrep.buildOcrCandidates(rawCrop)[0];
        const resp = await recognizeCandidate(worker, state, cand.image, cand.psm);
        const allWords = resp.words.map((w) => ({
          text: w.text,
          confidence: w.confidence,
          bbox: { x0: w.bbox.x0 / cand.scale, y0: w.bbox.y0 / cand.scale, x1: w.bbox.x1 / cand.scale, y1: w.bbox.y1 / cand.scale },
        }));
        const indexedAll = wordSelection.orderWordsInReadingOrder(allWords);
        const unf = indexedAll.length
          ? wordSelection.selectedText(indexedAll, wordSelection.selectAll(indexedAll.length), computeCandidateCharWidth(allWords))
          : '';
        const filt = imagePrep.filterReliableOcrWordsWithReport(resp.words, { unfilteredText: unf });
        const kept = filt.kept.map((w) => ({
          text: w.text,
          confidence: w.confidence,
          bbox: { x0: w.bbox.x0 / cand.scale, y0: w.bbox.y0 / cand.scale, x1: w.bbox.x1 / cand.scale, y1: w.bbox.y1 / cand.scale },
        }));
        const idxKept = wordSelection.orderWordsInReadingOrder(kept);
        const actual = idxKept.length ? wordSelection.selectedText(idxKept, wordSelection.selectAll(idxKept.length), computeCandidateCharWidth(kept)) : '';
        bannerResults.push({
          id: name,
          charAcc: Number((charAccuracy(expected, actual) * 100).toFixed(2)),
          falseCode: codeClean.classifyCode(actual).isCode,
        });
      }
    }

    const avg = (arr, fn) => arr.length ? arr.reduce((s, x) => s + fn(x), 0) / arr.length : 0;
    const codeOnly = codeResults.filter((r) => r.category === 'code');
    const summary = {
      samples: codeResults.length,
      avgCharAcc: Number(avg(codeResults, (r) => r.charAcc).toFixed(2)),
      avgLineAcc: Number(avg(codeResults, (r) => r.lineAcc).toFixed(2)),
      avgIndentAcc: Number(avg(codeResults, (r) => r.indentAcc).toFixed(2)),
      exactBlocks: codeResults.filter((r) => r.exactBlock).length,
      codeLangAcc: Number((codeOnly.filter((r) => r.langOk).length / Math.max(1, codeOnly.length) * 100).toFixed(2)),
      proseFalsePositive: codeResults.filter((r) => r.category === 'prose' && r.isCode).length,
      avgLatencyMs: Math.round(avg(codeResults, (r) => r.elapsedMs)),
      peakRssMb,
      bannerAvgCharAcc: Number(avg(bannerResults, (r) => r.charAcc).toFixed(2)),
      bannerFalseCode: bannerResults.filter((r) => r.falseCode).length,
    };

    console.log('\n=== Code OCR End-to-End Benchmark ===');
    console.log(
      'Sample'.padEnd(32) +
        'Char%'.padEnd(9) +
        'Line%'.padEnd(9) +
        'Ind%'.padEnd(9) +
        'Lang'.padEnd(16) +
        'ms'.padEnd(7) +
        'Cand',
    );
    console.log('-'.repeat(98));
    for (const r of codeResults) {
      const langStr = `${r.detectedLang}${r.langOk ? '' : `!=${r.expectedLang}`}`;
      console.log(
        r.id.padEnd(32) +
          `${r.charAcc.toFixed(1)}%`.padEnd(9) +
          `${r.lineAcc.toFixed(1)}%`.padEnd(9) +
          `${r.indentAcc.toFixed(1)}%`.padEnd(9) +
          langStr.padEnd(16) +
          String(r.elapsedMs).padEnd(7) +
          r.candId,
      );
    }
    console.log('-'.repeat(98));
    console.log('SUMMARY:', JSON.stringify(summary));

    if (baselineJson && fs.existsSync(baselineJson)) {
      const base = JSON.parse(fs.readFileSync(baselineJson, 'utf8'));
      const dChar = (summary.avgCharAcc - base.summary.avgCharAcc).toFixed(2);
      const dLine = (summary.avgLineAcc - base.summary.avgLineAcc).toFixed(2);
      const dIndent = (summary.avgIndentAcc - base.summary.avgIndentAcc).toFixed(2);
      const dLang = (summary.codeLangAcc - base.summary.codeLangAcc).toFixed(2);
      console.log(
        `DELTA vs BASELINE: char=${Number(dChar) >= 0 ? '+' : ''}${dChar}pp, line=${Number(dLine) >= 0 ? '+' : ''}${dLine}pp, indent=${Number(dIndent) >= 0 ? '+' : ''}${dIndent}pp, lang=${Number(dLang) >= 0 ? '+' : ''}${dLang}pp, exactBlocks=${base.summary.exactBlocks}->${summary.exactBlocks}`,
      );
    }

    console.log('\n--- Mismatches (lineAcc < 100%) ---');
    for (const r of codeResults) {
      if (r.lineAcc < 100) {
        console.log(`\n[${r.id}] char=${r.charAcc}% line=${r.lineAcc}%`);
        console.log(`  EXP:\n    ${r.expected.split('\n').join('\n    ')}`);
        console.log(`  GOT:\n    ${r.actual.split('\n').join('\n    ')}`);
      }
    }

    if (outJson) {
      fs.mkdirSync(path.dirname(outJson), { recursive: true });
      fs.writeFileSync(outJson, JSON.stringify({ summary, results: codeResults, bannerResults }, null, 2));
      console.log(`\nSaved benchmark JSON to ${outJson}`);
    }
  } finally {
    if (worker) {
      try { await worker.terminate(); } catch {}
    }
    await vite.close();
  }
}

main().catch((err) => {
  console.error('[eval:code-ocr] Failed:', err);
  process.exit(1);
});
