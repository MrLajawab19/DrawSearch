import { describe, expect, it } from 'vitest';
import {
  buildAdaptiveCodeCandidate,
  buildOcrCandidates,
  buildPrimaryOcrCandidate,
  chooseCodeUpscale,
  chooseUpscale,
  computeMeanWordConfidence,
  estimateMonospaceCharWidth,
  estimateTextHeight,
  filterReliableOcrWords,
  filterReliableOcrWordsWithReport,
  getFallbackOcrOptions,
  invertImage,
  isDarkBackground,
  isGarbageOcrToken,
  isLowConfidenceOcrResult,
  prepareCodeForOcr,
  prepareForOcr,
  scoreOcrResult,
  selectHighestLocalContrastChannel,
  shouldAcceptExtraCandidate,
  shouldPreferAdaptiveCodeCandidate,
  shouldRunAdaptiveCodePass,
  shouldRunExtraOcrPasses,
  stretchContrast,
  toBackgroundContrastGrayscale,
  toGrayscale,
  type RgbaImage,
} from './imagePrep';

function makeSolidImage(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { data, width, height };
}

function drawRect(
  img: RgbaImage,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
): void {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
      const idx = (py * img.width + px) * 4;
      img.data[idx] = r;
      img.data[idx + 1] = g;
      img.data[idx + 2] = b;
    }
  }
}

describe('imagePrep: toGrayscale, stretchContrast, invertImage, isDarkBackground', () => {
  it('converts RGBA pixels to perceptual grayscale luminance while keeping alpha', () => {
    const img = makeSolidImage(2, 2, 100, 150, 200);
    img.data[3] = 180;
    const gray = toGrayscale(img);
    const expected = Math.round(0.299 * 100 + 0.587 * 150 + 0.114 * 200);

    expect(gray.data[0]).toBe(expected);
    expect(gray.data[1]).toBe(expected);
    expect(gray.data[2]).toBe(expected);
    expect(gray.data[3]).toBe(180);
  });

  it('stretches low-contrast image percentiles linearly toward 0..255', () => {
    const img = makeSolidImage(20, 10, 100, 100, 100);
    drawRect(img, 5, 2, 8, 6, 160, 160, 160);
    const stretched = stretchContrast(img);

    // Background (100) stretches toward 0 and foreground (160) stretches toward 255
    expect(stretched.data[0]).toBe(0);
    const fgIdx = (3 * 20 + 6) * 4;
    expect(stretched.data[fgIdx]).toBe(255);
  });

  it('detects dark vs light backgrounds using edges and overall luminance and inverts light-on-dark', () => {
    const darkBg = makeSolidImage(40, 24, 18, 22, 30);
    drawRect(darkBg, 8, 7, 24, 10, 235, 240, 245); // bright text inside dark panel
    expect(isDarkBackground(darkBg)).toBe(true);

    const lightBg = makeSolidImage(40, 24, 242, 244, 248);
    drawRect(lightBg, 8, 7, 24, 10, 25, 25, 30);
    expect(isDarkBackground(lightBg)).toBe(false);

    const inverted = invertImage(darkBg);
    expect(inverted.data[0]).toBe(255 - 18);
  });
});

describe('imagePrep: estimateTextHeight, chooseUpscale & prepareForOcr', () => {
  it('estimates horizontal text band height and picks 1x..3x upscale toward ~30px', () => {
    const tiny = makeSolidImage(80, 40, 245, 245, 245);
    // Two bands of height 10 px
    drawRect(tiny, 10, 5, 50, 10, 20, 20, 20);
    drawRect(tiny, 10, 22, 50, 10, 20, 20, 20);

    const est = estimateTextHeight(tiny);
    expect(est).toBe(10);
    expect(chooseUpscale(10)).toBe(3);
    expect(chooseUpscale(16)).toBe(2);
    expect(chooseUpscale(32)).toBe(1);
  });

  it('inverts light text on dark background and logs applied steps in prepareForOcr', () => {
    const darkCode = makeSolidImage(80, 40, 20, 24, 32);
    drawRect(darkCode, 10, 14, 50, 10, 240, 240, 240);

    const res = prepareForOcr(darkCode);
    expect(res.isDark).toBe(true);
    expect(res.steps).toContain('grayscale');
    expect(res.steps).toContain('invert-dark-bg');
    expect(res.steps).toContain('stretch-contrast');
    expect(res.scale).toBe(3);
    expect(res.image.width).toBe(240);
    expect(res.image.height).toBe(120);

    // Corner pixel (was dark background ~20) must come out bright (>= 230) after inversion + stretch
    expect(res.image.data[0]).toBeGreaterThanOrEqual(230);
  });

  it('computes mean word confidence and fallback strategy cleanly', () => {
    expect(computeMeanWordConfidence([])).toBe(0);
    expect(
      computeMeanWordConfidence([{ confidence: 80 }, { confidence: 50 }]),
    ).toBe(65);
    expect(getFallbackOcrOptions({ isDark: false, scale: 1 })).toEqual({
      forceInvert: false,
      minUpscale: 2,
    });
    expect(getFallbackOcrOptions({ isDark: true, scale: 2 })).toEqual({
      forceInvert: false,
      minUpscale: 2,
    });
  });
});

describe('imagePrep: channel selection, adaptive threshold, and candidates', () => {
  it('picks the RGB channel with highest local contrast (red text on blue background)', () => {
    const img = makeSolidImage(40, 24, 15, 65, 220);
    for (let y = 6; y < 18; y++) {
      for (let x = 6; x < 34; x++) {
        const idx = (y * 40 + x) * 4;
        if (x % 6 < 3) {
          img.data[idx] = 240;
          img.data[idx + 1] = 20;
          img.data[idx + 2] = 30;
        } else {
          img.data[idx] = 15;
          img.data[idx + 1] = 65;
          img.data[idx + 2] = 210 + ((x + y) % 20);
        }
      }
    }

    const picked = selectHighestLocalContrastChannel(img);
    expect(picked.channel).toBe('r');
    expect(picked.image.data[0]).toBe(15);
    const strokeIdx = (8 * 40 + 6) * 4;
    expect(picked.image.data[strokeIdx]).toBe(240);
  });

  it('builds 3 distinct OCR candidates without adaptive-thresh (PSM 3 primary + 2 PSM 11 variants)', () => {
    const sample = makeSolidImage(80, 40, 20, 40, 180);
    drawRect(sample, 10, 12, 20, 12, 230, 30, 30);
    const candidates = buildOcrCandidates(sample);
    expect(candidates.map((c) => c.id)).toEqual([
      'gray',
      'gray-inverted',
      'best-channel',
    ]);
    expect(candidates[0].psm).toBe(3);
    expect(candidates.slice(1).every((c) => c.psm === 11)).toBe(true);
  });
});

describe('imagePrep: extra-pass trigger, candidate acceptance gate & OCR scoring', () => {
  it('triggers extra passes only when pass 1 has < 2 good words OR mean confidence < 50', () => {
    expect(shouldRunExtraOcrPasses({ goodWordCount: 1, meanConfidence: 88 })).toBe(true);
    expect(shouldRunExtraOcrPasses({ goodWordCount: 3, meanConfidence: 48 })).toBe(true);
    expect(shouldRunExtraOcrPasses({ goodWordCount: 2, meanConfidence: 65 })).toBe(false);
    expect(shouldRunExtraOcrPasses({ goodWordCount: 6, meanConfidence: 50 })).toBe(false);
  });

  it('enforces all candidate acceptance constraints against noise explosions', () => {
    const p1Words = [
      { text: 'RAG', confidence: 82 },
      { text: 'TEXT', confidence: 78 },
    ];
    const p1 = { totalWordCount: p1Words.length, scoreResult: scoreOcrResult(p1Words) };

    const noisyWords = Array.from({ length: 12 }, (_, idx) => ({
      text: idx % 2 === 0 ? 'word' + idx : '~|',
      confidence: 80,
    }));
    expect(
      shouldAcceptExtraCandidate(p1, {
        totalWordCount: noisyWords.length,
        scoreResult: scoreOcrResult(noisyWords),
      }),
    ).toBe(false);

    const cleanWords = [
      { text: 'WHY', confidence: 85 },
      { text: 'RAG', confidence: 88 },
      { text: 'TEXT', confidence: 84 },
      { text: 'WORKS', confidence: 86 },
    ];
    expect(
      shouldAcceptExtraCandidate(p1, {
        totalWordCount: cleanWords.length,
        scoreResult: scoreOcrResult(cleanWords),
      }),
    ).toBe(true);
  });

  it('detects garbage tokens and prefers candidates with more good words over high-confidence 1-word partial reads', () => {
    expect(isGarbageOcrToken('---')).toBe(true);
    expect(isGarbageOcrToken('|/')).toBe(true);
    expect(isGarbageOcrToken('~a')).toBe(true);
    expect(isGarbageOcrToken('x|')).toBe(true);
    expect(isGarbageOcrToken('I')).toBe(false);
    expect(isGarbageOcrToken('a.')).toBe(false);
    expect(isGarbageOcrToken('CHUNKING')).toBe(false);

    const partialHighConf = scoreOcrResult([
      { text: 'CHUNKING', confidence: 92 },
      { text: '|/', confidence: 86 },
      { text: '~x', confidence: 80 },
    ]);
    const fullRead = scoreOcrResult([
      { text: 'WHY', confidence: 76 },
      { text: 'CHUNKING', confidence: 84 },
      { text: 'MAKES', confidence: 72 },
      { text: 'RAG', confidence: 68 },
      { text: 'WAY', confidence: 74 },
      { text: 'FASTER', confidence: 79 },
    ]);

    expect(fullRead.goodWordCount).toBe(6);
    expect(partialHighConf.garbageCount).toBe(2);
    expect(fullRead.score).toBeGreaterThan(partialHighConf.score);
    expect(isLowConfidenceOcrResult(fullRead)).toBe(false);
  });

  it('classifies OCR reliability using surviving word count and confidence thresholds', () => {
    const assess = (words: Array<{ text: string; confidence: number }>) => {
      const surviving = filterReliableOcrWords(words);
      return isLowConfidenceOcrResult({
        goodWordCount: surviving.length,
        meanConfidence: computeMeanWordConfidence(surviving),
      });
    };

    // 3 clean words at 90% -> reliable
    expect(
      assess([
        { text: 'Learn', confidence: 90 },
        { text: 'System', confidence: 90 },
        { text: 'Design', confidence: 90 },
      ]),
    ).toBe(false);

    // 1 word at 95% -> reliable
    expect(assess([{ text: 'QuickSort', confidence: 95 }])).toBe(false);

    // 3 words at 70% -> low confidence (< 4 words and mean < 80)
    expect(
      assess([
        { text: 'Learn', confidence: 70 },
        { text: 'System', confidence: 70 },
        { text: 'Design', confidence: 70 },
      ]),
    ).toBe(true);

    // 5 words at 55% -> low confidence (mean < 60)
    expect(
      assess([
        { text: 'one', confidence: 55 },
        { text: 'two', confidence: 55 },
        { text: 'three', confidence: 55 },
        { text: 'four', confidence: 55 },
        { text: 'five', confidence: 55 },
      ]),
    ).toBe(true);

    // 2 junk-like words at 40% (both garbage-filtered tokens and surviving low-conf pairs) -> low
    expect(
      assess([
        { text: '~|', confidence: 40 },
        { text: '|/', confidence: 40 },
      ]),
    ).toBe(true);
    expect(
      assess([
        { text: 'xz', confidence: 40 },
        { text: 'qv', confidence: 40 },
      ]),
    ).toBe(true);

    // Zero words -> low confidence
    expect(assess([])).toBe(true);
  });

  it('filters garbage tokens and stylized-thumbnail noise so only real words survive', () => {
    const thumbnailNoise = [
      { text: '“-', confidence: 40 },
      { text: '2', confidence: 65 },
      { text: 'A', confidence: 68 },
      { text: '~', confidence: 30 },
      { text: 'TEER', confidence: 78 },
    ];
    expect(filterReliableOcrWords(thumbnailNoise).map((w) => w.text)).toEqual([
      'TEER',
    ]);

    const cleanProse = [
      { text: 'A', confidence: 92 },
      { text: 'quick', confidence: 94 },
      { text: 'fox', confidence: 91 },
      { text: '!', confidence: 70 },
    ];
    expect(filterReliableOcrWords(cleanProse).map((w) => w.text)).toEqual([
      'A',
      'quick',
      'fox',
    ]);

    const proseWithStrayTilde = [
      { text: 'Hello', confidence: 90 },
      { text: '~', confidence: 85 },
      { text: 'world', confidence: 92 },
      { text: 'today', confidence: 91 },
    ];
    const proseResult = filterReliableOcrWordsWithReport(proseWithStrayTilde);
    expect(proseResult.isCodeMode).toBe(false);
    expect(proseResult.kept.map((w) => w.text)).toEqual([
      'Hello',
      'world',
      'today',
    ]);
    expect(proseResult.removed).toEqual([
      { text: '~', confidence: 85, rule: 'garbage-no-alnum' },
    ]);
  });

  it('preserves operators, punctuation, and single-char tokens when unfiltered text is confident code', () => {
    const pythonTokens = [
      'for',
      'num',
      'in',
      'range(2,',
      '10):',
      'if',
      'num',
      '%',
      '2',
      '==',
      '0:',
      'print(f"Found',
      'an',
      'even',
      'number',
      '{num}")',
      'continue',
    ];
    const pythonWords = pythonTokens.map((text, idx) => ({
      text,
      confidence: text === '%' || text === '==' ? 42 : 84 + (idx % 5),
    }));

    const res = filterReliableOcrWordsWithReport(pythonWords);
    expect(res.isCodeMode).toBe(true);
    expect(res.codeLanguage).toBe('python');
    expect(res.kept.map((w) => w.text)).toEqual(pythonTokens);
    expect(res.removed).toEqual([]);

    // In code mode, drops <30 confidence, unprintable chars, and single-char alnum <40; keeps ops >=30 & single-char >=40
    const edgeCode = [
      { text: 'def', confidence: 90 },
      { text: 'f():', confidence: 88 },
      { text: 'x', confidence: 40 },
      { text: 'y', confidence: 39 },
      { text: '==', confidence: 30 },
      { text: '!=', confidence: 29 },
      { text: 'return', confidence: 91 },
      { text: 'x\u0000', confidence: 95 },
    ];
    const edgeRes = filterReliableOcrWordsWithReport(edgeCode, {
      unfilteredText: 'def f():\n  x == 1\n  return x',
    });
    expect(edgeRes.isCodeMode).toBe(true);
    expect(edgeRes.kept.map((w) => w.text)).toEqual([
      'def',
      'f():',
      'x',
      '==',
      'return',
    ]);
    expect(edgeRes.removed).toEqual([
      { text: 'y', confidence: 39, rule: 'code-single-char-lt40' },
      { text: '!=', confidence: 29, rule: 'code-low-confidence-lt30' },
      { text: 'x\u0000', confidence: 95, rule: 'code-unprintable' },
    ]);
  });
});

describe('imagePrep: code preprocessing, bicubic upscaling & monospace pitch', () => {
  it('renders syntax colors as dark ink on light ground via toBackgroundContrastGrayscale', () => {
    // Dark VS Code background (#1e1e1e) with muted blue (#569cd6) and purple (#c586c0) tokens
    const darkSyntax = makeSolidImage(60, 30, 30, 30, 30);
    drawRect(darkSyntax, 10, 10, 16, 10, 86, 156, 214);
    drawRect(darkSyntax, 32, 10, 16, 10, 197, 134, 192);

    const gray = toBackgroundContrastGrayscale(darkSyntax);
    // Background pixel should become near-white (>= 240)
    expect(gray.data[0]).toBeGreaterThanOrEqual(240);
    // Both colored foreground tokens should become crisp dark ink (< 90)
    expect(gray.data[(14 * 60 + 14) * 4]).toBeLessThan(90);
    expect(gray.data[(14 * 60 + 38) * 4]).toBeLessThan(90);
  });

  it('chooses up to 4x upscale for tiny code lines in prepareCodeForOcr', () => {
    expect(chooseCodeUpscale(8)).toBe(4);
    expect(chooseCodeUpscale(11)).toBe(3);
    expect(chooseCodeUpscale(16)).toBe(2);

    const tinyDark = makeSolidImage(60, 30, 20, 20, 20);
    drawRect(tinyDark, 8, 10, 40, 8, 220, 220, 220);
    const prep = prepareCodeForOcr(tinyDark);
    expect(prep.scale).toBe(4);
    expect(prep.image.width).toBe(240);
    expect(prep.image.height).toBe(120);
    expect(prep.steps).toContain('bg-distance-contrast');
    expect(prep.steps).toContain('bicubic-upscale-4x');
  });

  it('estimates monospace character pitch from multi-char tokens without punctuation skew', () => {
    const words = [
      { text: ':', bbox: { x0: 0, x1: 3 } },
      { text: 'value', bbox: { x0: 10, x1: 60 } }, // 50 / 5 = 10
      { text: 'return', bbox: { x0: 70, x1: 130 } }, // 60 / 6 = 10
    ];
    expect(estimateMonospaceCharWidth(words)).toBe(10);
  });

  it('triggers adaptive code pass on code cues or weak dark/small crops, not clean light prose', () => {
    expect(
      shouldRunAdaptiveCodePass(
        { isDark: false, estimatedTextHeight: 14 },
        [
          { text: 'Ordinary', confidence: 92 },
          { text: 'prose', confidence: 91 },
          { text: 'paragraph', confidence: 90 },
          { text: 'here.', confidence: 90 },
        ],
        { goodWordCount: 4, garbageCount: 0, meanConfidence: 90.75 },
        'Ordinary prose paragraph here.',
      ),
    ).toBe(false);

    expect(
      shouldRunAdaptiveCodePass(
        { isDark: true, estimatedTextHeight: 12 },
        [
          { text: 'fn', confidence: 82 },
          { text: 'add()', confidence: 84 },
          { text: '{', confidence: 55 },
        ],
        { goodWordCount: 2, garbageCount: 1, meanConfidence: 73.67 },
        'fn add() {',
      ),
    ).toBe(true);

    const cand = buildAdaptiveCodeCandidate(makeSolidImage(40, 20, 30, 30, 30));
    expect(cand.id).toBe('code-adaptive');
    expect(cand.psm).toBe(6);
    expect(cand.preserveInterwordSpaces).toBe(true);
  });

  it('prefers adaptive code pass when it recovers syntax operators without prose penalty', () => {
    const pass1 = {
      words: [
        { text: 'fn', confidence: 85 },
        { text: 'find', confidence: 86 },
      ],
      text: 'fn find',
    };
    const adaptive = {
      words: [
        { text: 'fn', confidence: 90 },
        { text: 'find(x:', confidence: 89 },
        { text: '&[i32])', confidence: 86 },
        { text: '->', confidence: 72 },
        { text: 'Option<i32>', confidence: 90 },
        { text: '{', confidence: 68 },
      ],
      text: 'fn find(x: &[i32]) -> Option<i32> {',
    };
    expect(shouldPreferAdaptiveCodeCandidate(pass1, adaptive)).toBe(true);
  });

  it('keeps underscore tokens (_) in code mode and skips adaptive pass on crisp light reads', () => {
    const rustWords = [
      { text: 'match', confidence: 93 },
      { text: 'items.first()', confidence: 92 },
      { text: '{', confidence: 91 },
      { text: '_', confidence: 90 },
      { text: '=>', confidence: 96 },
      { text: 'None,', confidence: 95 },
      { text: '}', confidence: 92 },
    ];
    const filtered = filterReliableOcrWordsWithReport(rustWords, {
      unfilteredText: 'match items.first() { _ => None, }',
    });
    expect(filtered.removed).toEqual([]);
    expect(filtered.kept.map((w) => w.text)).toContain('_');

    const img = makeSolidImage(60, 24, 255, 255, 255);
    expect(buildPrimaryOcrCandidate(img).id).toBe('gray');

    expect(
      shouldRunAdaptiveCodePass(
        { isDark: false, estimatedTextHeight: 13 },
        [
          { text: 'const', confidence: 95 },
          { text: 'x', confidence: 94 },
          { text: '=', confidence: 93 },
          { text: '1;', confidence: 94 },
        ],
        { goodWordCount: 4, garbageCount: 0, meanConfidence: 94 },
        'const x = 1;',
      ),
    ).toBe(false);
  });
});
