import { describe, expect, it } from 'vitest';
import {
  chooseUpscale,
  computeMeanWordConfidence,
  estimateTextHeight,
  getFallbackOcrOptions,
  invertImage,
  isDarkBackground,
  prepareForOcr,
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
