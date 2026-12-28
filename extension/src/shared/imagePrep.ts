/**
 * Pure image preprocessing pipeline for local OCR (zero DOM dependencies).
 * Works cleanly in both browser extension contexts and Node evaluation scripts.
 */

import { checkBrackets, classifyCode, detectCode, guessLanguage } from './codeClean';

export interface RgbaImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface PrepareForOcrOptions {
  /** Override dark-background detection (used for second-pass fallback strategy). */
  forceInvert?: boolean;
  /** Minimum upscale factor to apply (1..3). */
  minUpscale?: number;
}

export interface PreparedOcrResult {
  image: RgbaImage;
  steps: string[];
  estimatedTextHeight: number;
  scale: 1 | 2 | 3;
  isDark: boolean;
}

function getLuminance(r: number, g: number, b: number): number {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

/**
 * Converts RGBA pixels to grayscale (R=G=B luminance, alpha preserved).
 */
export function toGrayscale(image: RgbaImage): RgbaImage {
  const out = new Uint8ClampedArray(image.data.length);
  const src = image.data;

  for (let i = 0; i < src.length; i += 4) {
    const lum = getLuminance(src[i], src[i + 1], src[i + 2]);
    out[i] = lum;
    out[i + 1] = lum;
    out[i + 2] = lum;
    out[i + 3] = src[i + 3];
  }

  return { data: out, width: image.width, height: image.height };
}

/**
 * Percentile-based linear contrast stretching.
 * Preserves near-uniform regions without blowing up flat noise.
 */
export function stretchContrast(
  image: RgbaImage,
  lowPercentile = 0.02,
  highPercentile = 0.98,
): RgbaImage {
  const pixelCount = image.width * image.height;
  if (pixelCount <= 0) {
    return {
      data: new Uint8ClampedArray(image.data),
      width: image.width,
      height: image.height,
    };
  }

  const hist = new Uint32Array(256);
  const src = image.data;
  for (let i = 0; i < src.length; i += 4) {
    const lum = getLuminance(src[i], src[i + 1], src[i + 2]);
    hist[lum] += 1;
  }

  const lowTarget = Math.floor(pixelCount * lowPercentile);
  const highTarget = Math.max(lowTarget, Math.ceil(pixelCount * highPercentile) - 1);

  let cumulative = 0;
  let pLow = 0;
  let foundLow = false;
  let pHigh = 255;

  for (let v = 0; v < 256; v++) {
    cumulative += hist[v];
    if (!foundLow && cumulative > lowTarget) {
      pLow = v;
      foundLow = true;
    }
    if (cumulative > highTarget) {
      pHigh = v;
      break;
    }
  }

  const span = pHigh - pLow;
  if (span < 10 || (pLow === 0 && pHigh === 255)) {
    return {
      data: new Uint8ClampedArray(image.data),
      width: image.width,
      height: image.height,
    };
  }

  const scale = 255 / span;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    out[i] = Math.max(0, Math.min(255, Math.round((src[i] - pLow) * scale)));
    out[i + 1] = Math.max(
      0,
      Math.min(255, Math.round((src[i + 1] - pLow) * scale)),
    );
    out[i + 2] = Math.max(
      0,
      Math.min(255, Math.round((src[i + 2] - pLow) * scale)),
    );
    out[i + 3] = src[i + 3];
  }

  return { data: out, width: image.width, height: image.height };
}

/**
 * Determines whether the selection has a dark background using weighted
 * edge-border mean luminance + overall mean luminance.
 */
export function isDarkBackground(image: RgbaImage): boolean {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return false;
  }

  const borderX = Math.max(1, Math.floor(width * 0.1));
  const borderY = Math.max(1, Math.floor(height * 0.1));

  let edgeSum = 0;
  let edgeCount = 0;
  let totalSum = 0;
  let totalCount = 0;

  for (let y = 0; y < height; y++) {
    const rowInEdgeY = y < borderY || y >= height - borderY;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const lum = getLuminance(data[idx], data[idx + 1], data[idx + 2]);
      totalSum += lum;
      totalCount += 1;

      if (rowInEdgeY || x < borderX || x >= width - borderX) {
        edgeSum += lum;
        edgeCount += 1;
      }
    }
  }

  const edgeMean = edgeCount > 0 ? edgeSum / edgeCount : 255;
  const overallMean = totalCount > 0 ? totalSum / totalCount : 255;
  const weighted = 0.65 * edgeMean + 0.35 * overallMean;
  return weighted < 128;
}

/**
 * Inverts RGB channels (255 - channel) while preserving alpha.
 */
export function invertImage(image: RgbaImage): RgbaImage {
  const src = image.data;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    out[i] = 255 - src[i];
    out[i + 1] = 255 - src[i + 1];
    out[i + 2] = 255 - src[i + 2];
    out[i + 3] = src[i + 3];
  }
  return { data: out, width: image.width, height: image.height };
}

/**
 * Estimates typical character line/stroke height (in pixels) by measuring
 * contiguous horizontal ink bands (dark pixels against a lighter background).
 * Returns 30 if no clear text bands are present.
 */
export function estimateTextHeight(image: RgbaImage): number {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return 30;
  }

  let minLum = 255;
  let maxLum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = getLuminance(data[i], data[i + 1], data[i + 2]);
    if (lum < minLum) minLum = lum;
    if (lum > maxLum) maxLum = lum;
  }

  if (maxLum - minLum < 15) {
    return 30;
  }

  const threshold = (minLum + maxLum) * 0.5;
  const activeRows = new Uint8Array(height);

  for (let y = 0; y < height; y++) {
    let darkCount = 0;
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const lum = getLuminance(data[idx], data[idx + 1], data[idx + 2]);
      if (lum <= threshold) {
        darkCount += 1;
      }
    }
    const frac = darkCount / width;
    activeRows[y] = frac >= 0.01 && frac <= 0.92 ? 1 : 0;
  }

  const bandHeights: number[] = [];
  let run = 0;
  for (let y = 0; y < height; y++) {
    if (activeRows[y]) {
      run += 1;
    } else if (run > 0) {
      if (run >= 4) {
        bandHeights.push(run);
      }
      run = 0;
    }
  }
  if (run >= 4) {
    bandHeights.push(run);
  }

  if (bandHeights.length === 0) {
    return 30;
  }

  bandHeights.sort((a, b) => a - b);
  return bandHeights[Math.floor(bandHeights.length / 2)];
}

/**
 * Chooses integer upscale factor (1x..3x) targeting ~30 px character height.
 */
export function chooseUpscale(
  estimatedTextHeightPx: number,
  targetHeightPx = 30,
): 1 | 2 | 3 {
  if (estimatedTextHeightPx <= 0 || !Number.isFinite(estimatedTextHeightPx)) {
    return 1;
  }
  const ideal = Math.round(targetHeightPx / estimatedTextHeightPx);
  if (ideal >= 3) return 3;
  if (ideal === 2) return 2;
  return 1;
}

/**
 * Chooses integer upscale factor (1x..4x) tuned for small monospace code fonts
 * (10–14 px lines upscale to ~38 px height for clearer punctuation & spacing).
 */
export function chooseCodeUpscale(
  estimatedTextHeightPx: number,
  targetHeightPx = 32,
  maxAllowedScale: 3 | 4 = 4,
): 1 | 2 | 3 | 4 {
  if (estimatedTextHeightPx <= 0 || !Number.isFinite(estimatedTextHeightPx)) {
    return 1;
  }
  const ideal = Math.round(targetHeightPx / estimatedTextHeightPx);
  if (ideal >= 4) return maxAllowedScale;
  if (ideal === 3) return 3;
  if (ideal === 2) return 2;
  return 1;
}

function catmullRomWeight(t: number): number {
  const a = -0.5;
  const at = Math.abs(t);
  if (at <= 1) {
    return (a + 2) * at * at * at - (a + 3) * at * at + 1;
  }
  if (at < 2) {
    return a * at * at * at - 5 * a * at * at + 8 * a * at - 4 * a;
  }
  return 0;
}

/**
 * Estimates the border background RGB color using channel medians on a 10% frame.
 */
export function estimateBorderBackgroundRgb(
  image: RgbaImage,
): [number, number, number] {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return [255, 255, 255];
  }
  const borderX = Math.max(1, Math.floor(width * 0.08));
  const borderY = Math.max(1, Math.floor(height * 0.08));
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];

  for (let y = 0; y < height; y++) {
    const inEdgeY = y < borderY || y >= height - borderY;
    for (let x = 0; x < width; x++) {
      if (inEdgeY || x < borderX || x >= width - borderX) {
        const idx = (y * width + x) * 4;
        rs.push(data[idx]);
        gs.push(data[idx + 1]);
        bs.push(data[idx + 2]);
      }
    }
  }
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  return [rs[mid] ?? 255, gs[mid] ?? 255, bs[mid] ?? 255];
}

/**
 * Maps each pixel by maximum RGB channel distance from the border background,
 * rendering syntax-highlighted light or dark themes as dark ink on a light background.
 */
export function toBackgroundContrastGrayscale(image: RgbaImage): RgbaImage {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return {
      data: new Uint8ClampedArray(data),
      width,
      height,
    };
  }

  const [bgR, bgG, bgB] = estimateBorderBackgroundRgb(image);
  const totalPixels = width * height;
  const dists = new Float32Array(totalPixels);
  const hist = new Uint32Array(256);

  for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
    const d = Math.max(
      Math.abs(data[i] - bgR),
      Math.abs(data[i + 1] - bgG),
      Math.abs(data[i + 2] - bgB),
    );
    dists[p] = d;
    hist[Math.min(255, Math.round(d))] += 1;
  }

  const p99Target = Math.floor(totalPixels * 0.99);
  let cumulative = 0;
  let p99 = 255;
  for (let v = 0; v < 256; v++) {
    cumulative += hist[v];
    if (cumulative >= p99Target) {
      p99 = Math.max(20, v);
      break;
    }
  }

  const out = new Uint8ClampedArray(data.length);
  for (let p = 0, i = 0; p < totalPixels; p++, i += 4) {
    const norm = Math.min(1, dists[p] / p99);
    const lum = Math.max(0, Math.min(255, Math.round(255 * (1 - norm))));
    out[i] = lum;
    out[i + 1] = lum;
    out[i + 2] = lum;
    out[i + 3] = data[i + 3];
  }
  return { data: out, width, height };
}

function isOpaqueGrayscale(data: Uint8ClampedArray): boolean {
  const len = data.length;
  const step = Math.max(4, Math.floor(len / 4096) * 4);
  for (let i = 0; i < len; i += step) {
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2] || data[i + 3] !== 255) {
      return false;
    }
  }
  for (let i = 0; i < len; i += 4) {
    if (data[i] !== data[i + 1] || data[i] !== data[i + 2] || data[i + 3] !== 255) {
      return false;
    }
  }
  return true;
}

function upscaleGrayscaleSeparable(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  xs: Int32Array,
  xws: Float32Array,
): RgbaImage {
  const horiz = new Float32Array(srcH * dstW);
  for (let y = 0; y < srcH; y++) {
    const srcRow = y * srcW;
    const dstRow = y * dstW;
    for (let dx = 0; dx < dstW; dx++) {
      const xOff = dx * 4;
      const v =
        src[(srcRow + xs[xOff]) * 4] * xws[xOff] +
        src[(srcRow + xs[xOff + 1]) * 4] * xws[xOff + 1] +
        src[(srcRow + xs[xOff + 2]) * 4] * xws[xOff + 2] +
        src[(srcRow + xs[xOff + 3]) * 4] * xws[xOff + 3];
      horiz[dstRow + dx] = v;
    }
  }

  const out = new Uint8ClampedArray(dstW * dstH * 4);
  for (let dy = 0; dy < dstH; dy++) {
    const sy = ((dy + 0.5) / dstH) * srcH - 0.5;
    const iy = Math.floor(sy);
    const r0 = Math.max(0, Math.min(srcH - 1, iy - 1)) * dstW;
    const r1 = Math.max(0, Math.min(srcH - 1, iy)) * dstW;
    const r2 = Math.max(0, Math.min(srcH - 1, iy + 1)) * dstW;
    const r3 = Math.max(0, Math.min(srcH - 1, iy + 2)) * dstW;
    const wy0 = catmullRomWeight(sy - (iy - 1));
    const wy1 = catmullRomWeight(sy - iy);
    const wy2 = catmullRomWeight(sy - (iy + 1));
    const wy3 = catmullRomWeight(sy - (iy + 2));

    let dstIdx = dy * dstW * 4;
    for (let dx = 0; dx < dstW; dx++) {
      const v =
        horiz[r0 + dx] * wy0 +
        horiz[r1 + dx] * wy1 +
        horiz[r2 + dx] * wy2 +
        horiz[r3 + dx] * wy3;
      const byte = v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0;
      out[dstIdx] = byte;
      out[dstIdx + 1] = byte;
      out[dstIdx + 2] = byte;
      out[dstIdx + 3] = 255;
      dstIdx += 4;
    }
  }

  return { data: out, width: dstW, height: dstH };
}

/**
 * Pure Catmull-Rom bicubic RGBA image upscaler (preserves thin strokes and
 * punctuation boundaries better than bilinear interpolation). Uses a fast
 * 2-pass separable kernel when input is opaque grayscale (R=G=B, A=255).
 */
export function upscaleImage(image: RgbaImage, scale: number): RgbaImage {
  if (scale <= 1 || image.width <= 0 || image.height <= 0) {
    return {
      data: new Uint8ClampedArray(image.data),
      width: image.width,
      height: image.height,
    };
  }

  const srcW = image.width;
  const srcH = image.height;
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));
  const src = image.data;

  const xs = new Int32Array(dstW * 4);
  const xws = new Float32Array(dstW * 4);
  for (let dx = 0; dx < dstW; dx++) {
    const sx = ((dx + 0.5) / dstW) * srcW - 0.5;
    const ix = Math.floor(sx);
    for (let k = 0; k < 4; k++) {
      const kx = k - 1;
      xs[dx * 4 + k] = Math.max(0, Math.min(srcW - 1, ix + kx));
      xws[dx * 4 + k] = catmullRomWeight(sx - (ix + kx));
    }
  }

  if (isOpaqueGrayscale(src)) {
    return upscaleGrayscaleSeparable(src, srcW, srcH, dstW, dstH, xs, xws);
  }

  const out = new Uint8ClampedArray(dstW * dstH * 4);

  for (let dy = 0; dy < dstH; dy++) {
    const sy = ((dy + 0.5) / dstH) * srcH - 0.5;
    const iy = Math.floor(sy);
    const y0 = Math.max(0, Math.min(srcH - 1, iy - 1));
    const y1 = Math.max(0, Math.min(srcH - 1, iy));
    const y2 = Math.max(0, Math.min(srcH - 1, iy + 1));
    const y3 = Math.max(0, Math.min(srcH - 1, iy + 2));
    const wy0 = catmullRomWeight(sy - (iy - 1));
    const wy1 = catmullRomWeight(sy - iy);
    const wy2 = catmullRomWeight(sy - (iy + 1));
    const wy3 = catmullRomWeight(sy - (iy + 2));
    const yIndices = [y0, y1, y2, y3];
    const yWeights = [wy0, wy1, wy2, wy3];

    for (let dx = 0; dx < dstW; dx++) {
      const xOff = dx * 4;
      const dstIdx = (dy * dstW + dx) * 4;
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;
      let wSum = 0;

      for (let ky = 0; ky < 4; ky++) {
        const wy = yWeights[ky];
        const rowOff = yIndices[ky] * srcW;
        for (let kx = 0; kx < 4; kx++) {
          const w = wy * xws[xOff + kx];
          const srcIdx = (rowOff + xs[xOff + kx]) * 4;
          rAcc += src[srcIdx] * w;
          gAcc += src[srcIdx + 1] * w;
          bAcc += src[srcIdx + 2] * w;
          aAcc += src[srcIdx + 3] * w;
          wSum += w;
        }
      }

      const norm = wSum || 1;
      out[dstIdx] = Math.max(0, Math.min(255, Math.round(rAcc / norm)));
      out[dstIdx + 1] = Math.max(0, Math.min(255, Math.round(gAcc / norm)));
      out[dstIdx + 2] = Math.max(0, Math.min(255, Math.round(bAcc / norm)));
      out[dstIdx + 3] = Math.max(0, Math.min(255, Math.round(aAcc / norm)));
    }
  }

  return { data: out, width: dstW, height: dstH };
}

/**
 * Full OCR image preparation pipeline:
 * 1. Grayscale conversion
 * 2. Dark-background detection + inversion (ensuring dark text on light background)
 * 3. Percentile contrast stretching
 * 4. Text-height estimation + 1x..3x bilinear upscaling targeting ~30px height
 */
export function prepareForOcr(
  image: RgbaImage,
  options: PrepareForOcrOptions = {},
): PreparedOcrResult {
  const steps: string[] = [];

  let current = toGrayscale(image);
  steps.push('grayscale');

  const detectedDark = isDarkBackground(current);
  const shouldInvert =
    typeof options.forceInvert === 'boolean' ? options.forceInvert : detectedDark;
  if (shouldInvert) {
    current = invertImage(current);
    steps.push('invert-dark-bg');
  }

  current = stretchContrast(current);
  steps.push('stretch-contrast');

  const estimatedTextHeight = estimateTextHeight(current);
  let scale = chooseUpscale(estimatedTextHeight);
  if (options.minUpscale && options.minUpscale > scale) {
    const clampedMin = options.minUpscale >= 3 ? 3 : 2;
    scale = clampedMin;
  }

  if (scale > 1) {
    current = upscaleImage(current, scale);
    steps.push(`upscale-${scale}x`);
  }

  return {
    image: current,
    steps,
    estimatedTextHeight,
    scale,
    isDark: detectedDark,
  };
}

export interface PreparedCodeOcrResult {
  image: RgbaImage;
  steps: string[];
  estimatedTextHeight: number;
  scale: 1 | 2 | 3 | 4;
  isDark: boolean;
}

/**
 * Code-tuned preprocessing:
 * Uses background-relative RGB distance (keeping all syntax colors uniformly crisp)
 * and Catmull-Rom bicubic upscaling targeting ~38 px line height.
 */
export function prepareCodeForOcr(image: RgbaImage): PreparedCodeOcrResult {
  const steps: string[] = [];
  const detectedDark = isDarkBackground(toGrayscale(image));
  let current = toBackgroundContrastGrayscale(image);
  steps.push('bg-distance-contrast');

  const estimatedTextHeight = estimateTextHeight(current);
  const pixelCount = image.width * image.height;
  const maxAllowedScale: 3 | 4 = pixelCount >= 85000 ? 3 : 4;
  const scale = chooseCodeUpscale(estimatedTextHeight, 32, maxAllowedScale);
  if (scale > 1) {
    current = upscaleImage(current, scale);
    steps.push(`bicubic-upscale-${scale}x`);
  }

  return {
    image: current,
    steps,
    estimatedTextHeight,
    scale,
    isDark: detectedDark,
  };
}

/**
 * Estimates character advance pitch using median width/length across multi-character
 * tokens (`len >= 3`), avoiding narrow-punctuation skew on monospace code.
 */
export function estimateMonospaceCharWidth(
  words: Array<{ text: string; bbox: { x0: number; x1: number } }>,
): number {
  const pitches: number[] = [];
  let fallbackWidth = 0;
  let fallbackChars = 0;

  for (const w of words) {
    const trimmed = w.text.trim();
    const width = w.bbox.x1 - w.bbox.x0;
    if (trimmed.length === 0 || width <= 0) continue;
    fallbackWidth += width;
    fallbackChars += trimmed.length;
    if (trimmed.length >= 3) {
      pitches.push(width / trimmed.length);
    }
  }

  if (pitches.length > 0) {
    pitches.sort((a, b) => a - b);
    const med = pitches[Math.floor(pitches.length / 2)];
    return Math.max(4, Math.min(30, med));
  }

  if (fallbackChars === 0) {
    return 8;
  }
  return Math.max(4, Math.min(30, fallbackWidth / fallbackChars));
}

export function computeMeanWordConfidence(
  words: Array<{ confidence: number }>,
): number {
  if (words.length === 0) {
    return 0;
  }
  let sum = 0;
  for (const w of words) {
    sum += w.confidence;
  }
  return Number((sum / words.length).toFixed(2));
}

export function getFallbackOcrOptions(
  pass1: Pick<PreparedOcrResult, 'isDark' | 'scale'>,
): PrepareForOcrOptions {
  if (pass1.scale < 2) {
    return {
      forceInvert: pass1.isDark,
      minUpscale: 2,
    };
  }
  return {
    forceInvert: !pass1.isDark,
    minUpscale: pass1.scale,
  };
}

export type RgbChannel = 'r' | 'g' | 'b';

export interface ChannelSelectionResult {
  channel: RgbChannel;
  score: number;
  image: RgbaImage;
}

/**
 * Extracts a single RGB channel as a grayscale RGBA image (R=G=B=channel, A preserved).
 */
export function extractRgbChannel(
  image: RgbaImage,
  channel: RgbChannel,
): RgbaImage {
  const offset = channel === 'r' ? 0 : channel === 'g' ? 1 : 2;
  const src = image.data;
  const out = new Uint8ClampedArray(src.length);
  for (let i = 0; i < src.length; i += 4) {
    const val = src[i + offset];
    out[i] = val;
    out[i + 1] = val;
    out[i + 2] = val;
    out[i + 3] = src[i + 3];
  }
  return { data: out, width: image.width, height: image.height };
}

/**
 * Picks the R, G, or B channel with the highest mean local gradient contrast
 * so colored text over saturated backgrounds (e.g. red on blue) stays separable.
 */
export function selectHighestLocalContrastChannel(
  image: RgbaImage,
): ChannelSelectionResult {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return {
      channel: 'r',
      score: 0,
      image: { data: new Uint8ClampedArray(data), width, height },
    };
  }

  const channels: RgbChannel[] = ['r', 'g', 'b'];
  let bestChannel: RgbChannel = 'r';
  let bestScore = -1;

  for (let c = 0; c < 3; c++) {
    let gradSum = 0;
    let count = 0;

    if (width >= 2 && height >= 2) {
      for (let y = 0; y < height - 1; y++) {
        for (let x = 0; x < width - 1; x++) {
          const idx = (y * width + x) * 4 + c;
          const right = idx + 4;
          const down = idx + width * 4;
          gradSum +=
            Math.abs(data[idx] - data[right]) + Math.abs(data[idx] - data[down]);
          count += 1;
        }
      }
    } else {
      let minVal = 255;
      let maxVal = 0;
      for (let i = c; i < data.length; i += 4) {
        if (data[i] < minVal) minVal = data[i];
        if (data[i] > maxVal) maxVal = data[i];
      }
      gradSum = maxVal - minVal;
      count = 1;
    }

    const score = count > 0 ? gradSum / count : 0;
    if (score > bestScore) {
      bestScore = score;
      bestChannel = channels[c];
    }
  }

  return {
    channel: bestChannel,
    score: Number(bestScore.toFixed(3)),
    image: extractRgbChannel(image, bestChannel),
  };
}

export type OcrCandidateId =
  | 'gray'
  | 'gray-inverted'
  | 'best-channel'
  | 'code-adaptive';

export interface OcrCandidate {
  id: OcrCandidateId;
  psm: 3 | 6 | 11;
  preserveInterwordSpaces?: boolean;
  image: RgbaImage;
  steps: string[];
  estimatedTextHeight: number;
  scale: 1 | 2 | 3 | 4;
  isDark: boolean;
}

function finalizePreparedGray(
  grayImage: RgbaImage,
  initialSteps: string[],
  forceInvert?: boolean,
): PreparedOcrResult {
  const steps = [...initialSteps];
  let current = grayImage;
  const detectedDark = isDarkBackground(current);
  const shouldInvert =
    typeof forceInvert === 'boolean' ? forceInvert : detectedDark;
  if (shouldInvert) {
    current = invertImage(current);
    steps.push('invert-bg');
  }

  current = stretchContrast(current);
  steps.push('stretch-contrast');

  const estimatedTextHeight = estimateTextHeight(current);
  const scale = chooseUpscale(estimatedTextHeight);
  if (scale > 1) {
    current = upscaleImage(current, scale);
    steps.push(`upscale-${scale}x`);
  }

  return {
    image: current,
    steps,
    estimatedTextHeight,
    scale,
    isDark: detectedDark,
  };
}

/**
 * Builds only the primary grayscale candidate (`gray`, PSM 3) so pass 1
 * avoids wasting time preparing unused fallback candidates.
 */
export function buildPrimaryOcrCandidate(image: RgbaImage): OcrCandidate {
  return {
    id: 'gray',
    psm: 3,
    ...prepareForOcr(image),
  };
}

/**
 * Builds up to 3 preprocessed OCR candidates:
 * 1. Standard grayscale pipeline (PSM 3)
 * 2. Inverted-polarity grayscale (PSM 11 sparse text)
 * 3. Highest-local-contrast RGB channel (PSM 11 sparse text)
 */
export function buildOcrCandidates(image: RgbaImage): OcrCandidate[] {
  const c1 = buildPrimaryOcrCandidate(image);

  const grayInverted = prepareForOcr(image, { forceInvert: !c1.isDark });
  const c2: OcrCandidate = {
    id: 'gray-inverted',
    psm: 11,
    ...grayInverted,
  };

  const bestCh = selectHighestLocalContrastChannel(image);
  const chPrep = finalizePreparedGray(bestCh.image, [
    `channel-${bestCh.channel}`,
  ]);
  const c3: OcrCandidate = {
    id: 'best-channel',
    psm: 11,
    ...chPrep,
  };

  return [c1, c2, c3];
}

/**
 * Builds the adaptive code-specific OCR candidate:
 * background-relative contrast, up to 4x Catmull-Rom bicubic upscaling,
 * PSM 6 (uniform text block), and preserved inter-word spacing.
 */
export function buildAdaptiveCodeCandidate(image: RgbaImage): OcrCandidate {
  const prep = prepareCodeForOcr(image);
  return {
    id: 'code-adaptive',
    psm: 6,
    preserveInterwordSpaces: true,
    ...prep,
  };
}

const CODE_SIGNAL_RE =
  /[{}[\];]|=>|->|::|:=|\b(?:def|func|fn|import|export|const|let|var|return|printf|println|Println|SELECT|match|async)\b/;

const ADAPTIVE_ARTIFACT_RE = /[@\u00AE]|#[("'\s]|\{\)|\[\(\]/;

/**
 * Triggers the adaptive code-specific OCR pass only when pass 1 shows
 * code cues OR small/dark-theme uncertainty, while skipping clean high-confidence
 * pass-1 reads that have no syntax artifacts or bracket imbalances.
 */
export function shouldRunAdaptiveCodePass(
  pass1Meta: Pick<OcrCandidate, 'isDark' | 'estimatedTextHeight'>,
  pass1Words: OcrScoredWord[],
  pass1Score: Pick<OcrScoreResult, 'goodWordCount' | 'garbageCount' | 'meanConfidence'>,
  pass1Text?: string,
): boolean {
  const joined = pass1Text ?? pass1Words.map((w) => w.text).join(' ');
  const looksClean =
    pass1Score.garbageCount === 0 &&
    !ADAPTIVE_ARTIFACT_RE.test(joined) &&
    checkBrackets(joined).length === 0;

  // Fast-path skip when Pass 1 already produced a crisp, high-confidence, bracket-balanced read
  if (
    looksClean &&
    pass1Score.goodWordCount >= 4 &&
    ((!pass1Meta.isDark &&
      pass1Meta.estimatedTextHeight >= 9 &&
      pass1Score.meanConfidence >= 88) ||
      (pass1Meta.isDark &&
        pass1Meta.estimatedTextHeight >= 11 &&
        pass1Score.meanConfidence >= 92))
  ) {
    return false;
  }

  if (
    detectCode(joined).confidence >= 0.22 ||
    guessLanguage(joined) !== 'unknown' ||
    CODE_SIGNAL_RE.test(joined)
  ) {
    return true;
  }

  if (
    (pass1Meta.isDark || pass1Meta.estimatedTextHeight <= 15) &&
    (pass1Score.meanConfidence < 82 || pass1Score.garbageCount >= 1 || pass1Words.length < 4)
  ) {
    return true;
  }

  return false;
}

/**
 * Compares pass 1 vs. adaptive-code candidate using code-aware scoring when
 * either candidate contains code cues, returning true if adaptive should win.
 */
export function shouldPreferAdaptiveCodeCandidate(
  pass1: { words: OcrScoredWord[]; text?: string },
  adaptive: { words: OcrScoredWord[]; text?: string },
): boolean {
  if (adaptive.words.length === 0) {
    return false;
  }
  const pass1Text = pass1.text ?? pass1.words.map((w) => w.text).join(' ');
  const adaptText = adaptive.text ?? adaptive.words.map((w) => w.text).join(' ');
  const isCodeContext =
    classifyCode(adaptText).isCode ||
    classifyCode(pass1Text).isCode ||
    CODE_SIGNAL_RE.test(adaptText) ||
    CODE_SIGNAL_RE.test(pass1Text);

  const p1Score = scoreOcrResult(pass1.words, { isCode: isCodeContext });
  const adScore = scoreOcrResult(adaptive.words, { isCode: isCodeContext });

  const adNoiseRatio =
    adaptive.words.length > 0
      ? adScore.garbageCount / adaptive.words.length
      : 1;
  if (adNoiseRatio >= 0.25) {
    return false;
  }

  if (adScore.score > p1Score.score) {
    return true;
  }
  // Tie-break when both have equal token score: prefer candidate that detected a valid language
  if (
    adScore.score === p1Score.score &&
    classifyCode(adaptText).isCode &&
    !classifyCode(pass1Text).isCode
  ) {
    return true;
  }
  return false;
}

/**
 * Triggers extra OCR candidates only when pass 1 is clearly weak:
 * fewer than 2 good words OR mean confidence below 50.
 */
export function shouldRunExtraOcrPasses(
  pass1Score: Pick<OcrScoreResult, 'goodWordCount' | 'meanConfidence'>,
): boolean {
  return pass1Score.goodWordCount < 2 || pass1Score.meanConfidence < 50;
}

export interface CandidateAcceptanceInput {
  totalWordCount: number;
  scoreResult: OcrScoreResult;
}

/**
 * Strict acceptance gate for replacing the pass-1 OCR result with an extra candidate.
 * All four conditions must hold:
 * 1. goodWordCount >= pass1 goodWordCount
 * 2. garbage ratio <= pass1 garbage ratio and strictly below 25%
 * 3. totalWordCount <= 2 * pass1 totalWordCount + 3
 * 4. candidate score beats pass1 score by at least `scoreMargin`
 */
export function shouldAcceptExtraCandidate(
  pass1: CandidateAcceptanceInput,
  candidate: CandidateAcceptanceInput,
  scoreMargin = 5,
): boolean {
  if (candidate.scoreResult.goodWordCount < pass1.scoreResult.goodWordCount) {
    return false;
  }

  const pass1Ratio =
    pass1.totalWordCount > 0
      ? pass1.scoreResult.garbageCount / pass1.totalWordCount
      : 0;
  const candRatio =
    candidate.totalWordCount > 0
      ? candidate.scoreResult.garbageCount / candidate.totalWordCount
      : 1;

  if (candRatio > pass1Ratio || candRatio >= 0.25) {
    return false;
  }

  if (candidate.totalWordCount > 2 * pass1.totalWordCount + 3) {
    return false;
  }

  if (candidate.scoreResult.score <= pass1.scoreResult.score + scoreMargin) {
    return false;
  }

  return true;
}

export interface OcrScoredWord {
  text: string;
  confidence: number;
}

export interface OcrScoreResult {
  score: number;
  goodWordCount: number;
  garbageCount: number;
  meanConfidence: number;
}

const CODE_WHITELIST_OPERATOR_CHAR_RE =
  /^[=!<>+\-*/%:;,.()[\]{}&|^~_@#"'`$\u2018\u2019\u201C\u201D]$/;

function hasUnprintableChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 31 || (code >= 127 && code <= 159) || code === 0xfffd) {
      return true;
    }
  }
  return false;
}

export interface FilteredRemovedToken {
  text: string;
  confidence: number;
  rule: string;
}

export interface FilterReliableOcrOptions {
  unfilteredText?: string;
}

export interface FilterOcrWordsResult<T extends OcrScoredWord> {
  kept: T[];
  removed: FilteredRemovedToken[];
  isCodeMode: boolean;
  codeLanguage: string;
}

function classifyGarbageTokenRule(rawText: string): string | null {
  const compact = rawText.trim().replace(/\s+/g, '');
  if (!compact) {
    return 'garbage-empty';
  }

  const chars = Array.from(compact);
  const alnumChars = compact.match(/[\p{L}\p{N}]/gu) ?? [];
  const alnumCount = alnumChars.length;
  if (alnumCount === 0) {
    return 'garbage-no-alnum';
  }

  const symbolCount = chars.length - alnumCount;
  if (alnumCount === 1 && symbolCount >= 1) {
    if (/^[\p{L}\p{N}][.,]$/u.test(compact)) {
      return null;
    }
    return 'garbage-single-alnum-with-symbol';
  }

  if (symbolCount > alnumCount) {
    return 'garbage-symbol-dominated';
  }

  return null;
}

/**
 * Flags obvious OCR noise tokens in prose/non-code mode:
 * - tokens with no letters or digits
 * - single characters mixed with non-sentence symbols (e.g. "|a", "~1", "{x}")
 * - symbol-dominated multi-character tokens where symbols exceed alphanumerics
 */
export function isGarbageOcrToken(rawText: string): boolean {
  return classifyGarbageTokenRule(rawText) !== null;
}

/**
 * Scores an OCR pass by rewarding confident readable tokens and penalizing
 * garbage tokens. In `isCode` mode, whitelisted code operators/punctuation at
 * >= 30 confidence count as valid code tokens rather than garbage.
 */
export function scoreOcrResult(
  words: OcrScoredWord[],
  options: { isCode?: boolean } = {},
): OcrScoreResult {
  if (words.length === 0) {
    return {
      score: 0,
      goodWordCount: 0,
      garbageCount: 0,
      meanConfidence: 0,
    };
  }

  const isCode = Boolean(options.isCode);
  let goodWordCount = 0;
  let garbageCount = 0;
  for (const w of words) {
    const compact = w.text.trim().replace(/\s+/g, '');
    if (isCode) {
      if (!compact || hasUnprintableChar(compact)) {
        garbageCount += 1;
        continue;
      }
      const chars = Array.from(compact);
      const alnum = compact.match(/[\p{L}\p{N}]/gu) ?? [];
      if (alnum.length === 0) {
        if (w.confidence >= 30 && chars.every((ch) => CODE_WHITELIST_OPERATOR_CHAR_RE.test(ch))) {
          goodWordCount += 1;
        } else {
          garbageCount += 1;
        }
      } else if (chars.length >= 2 && w.confidence >= 0) {
        goodWordCount += 1;
      } else if (w.confidence >= 40) {
        goodWordCount += 1;
      } else {
        garbageCount += 1;
      }
      continue;
    }

    if (isGarbageOcrToken(w.text)) {
      garbageCount += 1;
    } else if (w.confidence >= 60) {
      goodWordCount += 1;
    }
  }

  const meanConfidence = computeMeanWordConfidence(words);
  const score = Number(
    (goodWordCount * 10 - garbageCount * 6 + meanConfidence * 0.25).toFixed(2),
  );

  return {
    score,
    goodWordCount,
    garbageCount,
    meanConfidence,
  };
}

/**
 * Low-confidence OCR rule:
 * Returns true ONLY if:
 * - no good words survive filtering (goodWordCount <= 0), OR
 * - mean confidence of the surviving good words is below 60, OR
 * - fewer than 4 surviving good words AND their mean confidence is below 80.
 */
export function isLowConfidenceOcrResult(
  result: Pick<OcrScoreResult, 'goodWordCount' | 'meanConfidence'>,
): boolean {
  if (result.goodWordCount <= 0) {
    return true;
  }
  if (result.meanConfidence < 60) {
    return true;
  }
  if (result.goodWordCount < 4 && result.meanConfidence < 80) {
    return true;
  }
  return false;
}

/**
 * Filters recognized OCR tokens for word selection, highlights, and extracted text,
 * returning both surviving words and structured removal diagnostics.
 * - If `classifyCode` identifies confident code with a known language on the unfiltered text:
 *   keeps whitelisted code operators/punctuation at >= 30 confidence, single-character tokens at >= 40
 *   confidence regardless of neighbours, and drops only < 30 confidence or unprintable tokens.
 * - For non-code text: keeps the strict noise & stylized-thumbnail filter unchanged.
 */
export function filterReliableOcrWordsWithReport<T extends OcrScoredWord>(
  words: T[],
  options: FilterReliableOcrOptions = {},
): FilterOcrWordsResult<T> {
  if (words.length === 0) {
    return {
      kept: [],
      removed: [],
      isCodeMode: false,
      codeLanguage: 'unknown',
    };
  }

  const unfilteredText =
    options.unfilteredText ?? words.map((w) => w.text).join(' ');
  const codeCheck = classifyCode(unfilteredText);

  if (codeCheck.isCode && codeCheck.language !== 'unknown') {
    const kept: T[] = [];
    const removed: FilteredRemovedToken[] = [];

    for (const w of words) {
      const compact = w.text.trim().replace(/\s+/g, '');
      if (!compact || hasUnprintableChar(compact)) {
        removed.push({
          text: w.text,
          confidence: w.confidence,
          rule: 'code-unprintable',
        });
        continue;
      }

      const chars = Array.from(compact);
      const alnum = compact.match(/[\p{L}\p{N}]/gu) ?? [];

      // Keep multi-character tokens containing letters/digits in confirmed code
      // even when Tesseract assigns low word confidence (e.g. "name":, 0;, pull_request]).
      if (alnum.length >= 1 && chars.length >= 2) {
        kept.push(w);
        continue;
      }

      if (alnum.length === 0) {
        if (w.confidence < 30) {
          removed.push({
            text: w.text,
            confidence: w.confidence,
            rule: 'code-low-confidence-lt30',
          });
          continue;
        }
        const allWhitelistedOps = chars.every((ch) =>
          CODE_WHITELIST_OPERATOR_CHAR_RE.test(ch),
        );
        if (!allWhitelistedOps) {
          removed.push({
            text: w.text,
            confidence: w.confidence,
            rule: 'code-non-whitelist-symbol',
          });
          continue;
        }
        kept.push(w);
        continue;
      }

      if (chars.length === 1 && alnum.length === 1 && w.confidence < 40) {
        removed.push({
          text: w.text,
          confidence: w.confidence,
          rule: 'code-single-char-lt40',
        });
        continue;
      }

      kept.push(w);
    }

    return {
      kept,
      removed,
      isCodeMode: true,
      codeLanguage: codeCheck.language,
    };
  }

  const nonGarbage: T[] = [];
  const removed: FilteredRemovedToken[] = [];
  for (const w of words) {
    const garbageRule = classifyGarbageTokenRule(w.text);
    if (garbageRule !== null) {
      removed.push({
        text: w.text,
        confidence: w.confidence,
        rule: garbageRule,
      });
    } else {
      nonGarbage.push(w);
    }
  }

  let multiCharCount = 0;
  for (const w of nonGarbage) {
    const alnum = w.text.trim().match(/[\p{L}\p{N}]/gu) ?? [];
    if (alnum.length >= 2) {
      multiCharCount += 1;
    }
  }

  const kept: T[] = [];
  for (const w of nonGarbage) {
    const compact = w.text.trim().replace(/\s+/g, '');
    const alnum = compact.match(/[\p{L}\p{N}]/gu) ?? [];
    if (alnum.length <= 1 && (w.confidence < 60 || multiCharCount < 2)) {
      removed.push({
        text: w.text,
        confidence: w.confidence,
        rule: 'single-char-low-conf-or-isolated',
      });
      continue;
    }
    kept.push(w);
  }

  return {
    kept,
    removed,
    isCodeMode: false,
    codeLanguage: codeCheck.language,
  };
}

export function filterReliableOcrWords<T extends OcrScoredWord>(
  words: T[],
  options: FilterReliableOcrOptions = {},
): T[] {
  return filterReliableOcrWordsWithReport(words, options).kept;
}
