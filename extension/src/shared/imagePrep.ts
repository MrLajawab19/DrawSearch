/**
 * Pure image preprocessing pipeline for local OCR (zero DOM dependencies).
 * Works cleanly in both browser extension contexts and Node evaluation scripts.
 */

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
 * Pure bilinear RGBA image upscaler (works identically in browser and Node).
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
  const out = new Uint8ClampedArray(dstW * dstH * 4);

  for (let dy = 0; dy < dstH; dy++) {
    const sy = ((dy + 0.5) / dstH) * srcH - 0.5;
    const y0 = Math.max(0, Math.min(srcH - 1, Math.floor(sy)));
    const y1 = Math.max(0, Math.min(srcH - 1, y0 + 1));
    const fy = Math.max(0, sy - y0);

    for (let dx = 0; dx < dstW; dx++) {
      const sx = ((dx + 0.5) / dstW) * srcW - 0.5;
      const x0 = Math.max(0, Math.min(srcW - 1, Math.floor(sx)));
      const x1 = Math.max(0, Math.min(srcW - 1, x0 + 1));
      const fx = Math.max(0, sx - x0);

      const idx00 = (y0 * srcW + x0) * 4;
      const idx10 = (y0 * srcW + x1) * 4;
      const idx01 = (y1 * srcW + x0) * 4;
      const idx11 = (y1 * srcW + x1) * 4;

      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      const dstIdx = (dy * dstW + dx) * 4;
      for (let c = 0; c < 4; c++) {
        out[dstIdx + c] = Math.round(
          src[idx00 + c] * w00 +
            src[idx10 + c] * w10 +
            src[idx01 + c] * w01 +
            src[idx11 + c] * w11,
        );
      }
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
