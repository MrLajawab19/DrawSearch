import { describe, expect, it } from 'vitest';
import {
  adaptiveThresholdBinarize,
  buildOcrCandidates,
  chooseUpscale,
  computeMeanWordConfidence,
  computeOutsideWordBoxEdgeRatio,
  estimateTextHeight,
  filterReliableOcrWords,
  getFallbackOcrOptions,
  invertImage,
  isDarkBackground,
  isGarbageOcrToken,
  isLowConfidenceOcrResult,
  prepareForOcr,
  scoreOcrResult,
  selectHighestLocalContrastChannel,
  shouldRunExtraOcrPasses,
  stretchContrast,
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

  it('binarizes uneven-illumination dark strokes to crisp black-on-white via integral image', () => {
    const img = makeSolidImage(48, 32, 220, 220, 220);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 48; x++) {
        const bg = Math.round(130 + (x / 47) * 110);
        const idx = (y * 48 + x) * 4;
        img.data[idx] = bg;
        img.data[idx + 1] = bg;
        img.data[idx + 2] = bg;
      }
    }
    drawRect(img, 8, 10, 4, 12, 40, 40, 40);
    drawRect(img, 36, 10, 4, 12, 95, 95, 95);

    const bin = adaptiveThresholdBinarize(img, 6, 10);
    expect(bin.data[0]).toBe(255);
    expect(bin.data[(31 * 48 + 47) * 4]).toBe(255);
    expect(bin.data[(15 * 48 + 9) * 4]).toBe(0);
    expect(bin.data[(15 * 48 + 37) * 4]).toBe(0);
  });

  it('builds 4 distinct OCR candidates (PSM 3 primary + 3 PSM 11 variants)', () => {
    const sample = makeSolidImage(80, 40, 20, 40, 180);
    drawRect(sample, 10, 12, 20, 12, 230, 30, 30);
    const candidates = buildOcrCandidates(sample);
    expect(candidates.map((c) => c.id)).toEqual([
      'gray',
      'gray-inverted',
      'best-channel',
      'adaptive-thresh',
    ]);
    expect(candidates[0].psm).toBe(3);
    expect(candidates.slice(1).every((c) => c.psm === 11)).toBe(true);
  });
});

describe('imagePrep: edge coverage trigger & OCR candidate scoring', () => {
  it('computes edges outside recognized word boxes and triggers extra passes when > 30% uncovered', () => {
    const img = makeSolidImage(200, 80, 240, 240, 240);
    drawRect(img, 10, 20, 30, 20, 10, 10, 10);
    drawRect(img, 80, 20, 40, 20, 10, 10, 10);
    drawRect(img, 140, 20, 40, 20, 10, 10, 10);

    const outsidePartiallyCovered = computeOutsideWordBoxEdgeRatio(img, [
      { x0: 8, y0: 18, x1: 42, y1: 42 },
    ]);
    expect(outsidePartiallyCovered).toBeGreaterThan(0.5);

    expect(
      shouldRunExtraOcrPasses({
        width: 200,
        height: 80,
        wordCount: 3,
        meanConfidence: 88,
        outsideEdgeRatio: outsidePartiallyCovered,
      }),
    ).toBe(true);

    expect(
      shouldRunExtraOcrPasses({
        width: 200,
        height: 80,
        wordCount: 7,
        meanConfidence: 85,
        outsideEdgeRatio: 0.1,
      }),
    ).toBe(false);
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
    expect(isLowConfidenceOcrResult(partialHighConf)).toBe(true);
    expect(isLowConfidenceOcrResult(fullRead)).toBe(false);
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
  });
});
