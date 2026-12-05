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

/**
 * Adaptive-threshold binarization using an O(W*H) 2D integral image over a
 * small local window of size (2*windowRadius + 1)^2. Pixels darker than
 * `localMean - contrastBias` become black ink (0); others become white (255).
 */
export function adaptiveThresholdBinarize(
  image: RgbaImage,
  windowRadius = 7,
  contrastBias = 10,
): RgbaImage {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return { data: new Uint8ClampedArray(data), width, height };
  }

  const total = width * height;
  const lum = new Uint8Array(total);
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));

  for (let y = 0; y < height; y++) {
    let rowRunning = 0;
    const rowOff = y * width;
    const intRow = (y + 1) * stride;
    const prevIntRow = y * stride;
    for (let x = 0; x < width; x++) {
      const idx = (rowOff + x) * 4;
      const l = getLuminance(data[idx], data[idx + 1], data[idx + 2]);
      lum[rowOff + x] = l;
      rowRunning += l;
      integral[intRow + x + 1] = integral[prevIntRow + x + 1] + rowRunning;
    }
  }

  const r = Math.max(1, Math.floor(windowRadius));
  const out = new Uint8ClampedArray(data.length);

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(height - 1, y + r);
    const topOff = y0 * stride;
    const botOff = (y1 + 1) * stride;

    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        integral[botOff + x1 + 1] -
        integral[topOff + x1 + 1] -
        integral[botOff + x0] +
        integral[topOff + x0];
      const localMean = sum / area;
      const val = lum[y * width + x] < localMean - contrastBias ? 0 : 255;

      const idx = (y * width + x) * 4;
      out[idx] = val;
      out[idx + 1] = val;
      out[idx + 2] = val;
      out[idx + 3] = data[idx + 3];
    }
  }

  return { data: out, width, height };
}

export type OcrCandidateId =
  | 'gray'
  | 'gray-inverted'
  | 'best-channel'
  | 'adaptive-thresh';

export interface OcrCandidate {
  id: OcrCandidateId;
  psm: 3 | 11;
  image: RgbaImage;
  steps: string[];
  estimatedTextHeight: number;
  scale: 1 | 2 | 3;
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
 * Builds up to 4 complementary preprocessed OCR candidates:
 * 1. Standard grayscale pipeline (PSM 3)
 * 2. Inverted-polarity grayscale (PSM 11 sparse text)
 * 3. Highest-local-contrast RGB channel (PSM 11 sparse text)
 * 4. Integral-image adaptive threshold binarization (PSM 11 sparse text)
 */
export function buildOcrCandidates(image: RgbaImage): OcrCandidate[] {
  const base = prepareForOcr(image);
  const c1: OcrCandidate = {
    id: 'gray',
    psm: 3,
    ...base,
  };

  const grayInverted = prepareForOcr(image, { forceInvert: !base.isDark });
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

  const adaptiveSource = prepareForOcr(image);
  const radius = Math.max(7, Math.round(7 * adaptiveSource.scale));
  const adaptiveBin = adaptiveThresholdBinarize(adaptiveSource.image, radius, 10);
  const c4: OcrCandidate = {
    id: 'adaptive-thresh',
    psm: 11,
    image: adaptiveBin,
    steps: [...adaptiveSource.steps, `adaptive-thresh-r${radius}`],
    estimatedTextHeight: adaptiveSource.estimatedTextHeight,
    scale: adaptiveSource.scale,
    isDark: adaptiveSource.isDark,
  };

  return [c1, c2, c3, c4];
}

export interface WordBboxLike {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Computes the fraction of sharp luminance edge pixels in the raw crop that
 * fall outside all recognized word bounding boxes (scaled back from candidate coords).
 */
export function computeOutsideWordBoxEdgeRatio(
  image: RgbaImage,
  boxes: WordBboxLike[],
  coordScale = 1,
  edgeThreshold = 48,
): number {
  const { width, height, data } = image;
  if (width < 2 || height < 2) {
    return 0;
  }

  const safeScale = coordScale > 0 ? coordScale : 1;
  const scaledBoxes = boxes.map((b) => ({
    x0: b.x0 / safeScale - 2,
    y0: b.y0 / safeScale - 2,
    x1: b.x1 / safeScale + 2,
    y1: b.y1 / safeScale + 2,
  }));

  const step = width * height > 400_000 ? 2 : 1;
  let totalEdges = 0;
  let outsideEdges = 0;

  for (let y = 0; y < height - 1; y += step) {
    for (let x = 0; x < width - 1; x += step) {
      const idx = (y * width + x) * 4;
      const right = idx + 4;
      const down = idx + width * 4;
      const lum = getLuminance(data[idx], data[idx + 1], data[idx + 2]);
      const lumR = getLuminance(data[right], data[right + 1], data[right + 2]);
      const lumD = getLuminance(data[down], data[down + 1], data[down + 2]);
      if (Math.abs(lum - lumR) + Math.abs(lum - lumD) < edgeThreshold) {
        continue;
      }

      totalEdges += 1;
      let covered = false;
      for (let k = 0; k < scaledBoxes.length; k++) {
        const box = scaledBoxes[k];
        if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) {
          covered = true;
          break;
        }
      }
      if (!covered) {
        outsideEdges += 1;
      }
    }
  }

  return totalEdges > 0 ? Number((outsideEdges / totalEdges).toFixed(3)) : 0;
}

export interface ExtraOcrTriggerInput {
  width: number;
  height: number;
  wordCount: number;
  meanConfidence: number;
  outsideEdgeRatio: number;
}

/**
 * Triggers additional OCR candidates when pass 1 looks incomplete:
 * - mean confidence below 70, OR
 * - fewer than 6 words in a region larger than 150 x 60 px, OR
 * - more than 30% of edge pixels fall outside recognized word bounding boxes.
 */
export function shouldRunExtraOcrPasses(input: ExtraOcrTriggerInput): boolean {
  if (input.meanConfidence < 70) {
    return true;
  }
  if (input.wordCount < 6 && input.width > 150 && input.height > 60) {
    return true;
  }
  if (input.outsideEdgeRatio > 0.3) {
    return true;
  }
  return false;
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

/**
 * Flags obvious OCR noise tokens:
 * - tokens with no letters or digits
 * - single characters mixed with non-sentence symbols (e.g. "|a", "~1", "{x}")
 * - symbol-dominated multi-character tokens where symbols exceed alphanumerics
 */
export function isGarbageOcrToken(rawText: string): boolean {
  const compact = rawText.trim().replace(/\s+/g, '');
  if (!compact) {
    return true;
  }

  const chars = Array.from(compact);
  const alnumChars = compact.match(/[\p{L}\p{N}]/gu) ?? [];
  const alnumCount = alnumChars.length;
  if (alnumCount === 0) {
    return true;
  }

  const symbolCount = chars.length - alnumCount;
  if (alnumCount === 1 && symbolCount >= 1) {
    // Allow single letter/digit with a single trailing period or comma ("I.", "a,")
    if (/^[\p{L}\p{N}][.,]$/u.test(compact)) {
      return false;
    }
    return true;
  }

  if (symbolCount > alnumCount) {
    return true;
  }

  return false;
}

/**
 * Scores an OCR pass by rewarding confident readable words (confidence >= 60)
 * and penalizing garbage tokens, rather than trusting raw mean confidence alone.
 */
export function scoreOcrResult(words: OcrScoredWord[]): OcrScoreResult {
  if (words.length === 0) {
    return {
      score: 0,
      goodWordCount: 0,
      garbageCount: 0,
      meanConfidence: 0,
    };
  }

  let goodWordCount = 0;
  let garbageCount = 0;
  for (const w of words) {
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

export function isLowConfidenceOcrResult(
  result: Pick<OcrScoreResult, 'goodWordCount' | 'meanConfidence'>,
): boolean {
  return result.goodWordCount < 4 || result.meanConfidence < 60;
}

/**
 * Filters recognized OCR tokens for word selection, highlights, and extracted text:
 * - Always drops tokens matched by `isGarbageOcrToken` (no letters/digits, single char mixed with symbols, symbol-dominated).
 * - Also drops stray single-character tokens (e.g. "2", "A" on stylized thumbnails) when low-confidence (< 60)
 *   or when fewer than 2 multi-character words exist in the result.
 */
export function filterReliableOcrWords<T extends OcrScoredWord>(words: T[]): T[] {
  if (words.length === 0) {
    return [];
  }

  const nonGarbage = words.filter((w) => !isGarbageOcrToken(w.text));
  let multiCharCount = 0;
  for (const w of nonGarbage) {
    const alnum = w.text.trim().match(/[\p{L}\p{N}]/gu) ?? [];
    if (alnum.length >= 2) {
      multiCharCount += 1;
    }
  }

  return nonGarbage.filter((w) => {
    const compact = w.text.trim().replace(/\s+/g, '');
    const alnum = compact.match(/[\p{L}\p{N}]/gu) ?? [];
    if (alnum.length <= 1) {
      return w.confidence >= 60 && multiCharCount >= 2;
    }
    return true;
  });
}
