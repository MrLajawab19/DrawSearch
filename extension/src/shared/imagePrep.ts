/**
 * Pure image preprocessing pipeline for local OCR (zero DOM dependencies).
 * Works cleanly in both browser extension contexts and Node evaluation scripts.
 */

import { classifyCode } from './codeClean';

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

export type OcrCandidateId = 'gray' | 'gray-inverted' | 'best-channel';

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
 * Builds up to 3 preprocessed OCR candidates:
 * 1. Standard grayscale pipeline (PSM 3)
 * 2. Inverted-polarity grayscale (PSM 11 sparse text)
 * 3. Highest-local-contrast RGB channel (PSM 11 sparse text)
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

  return [c1, c2, c3];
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

const CODE_WHITELIST_OPERATOR_CHAR_RE = /^[=!<>+\-*/%:;,.()[\]{}&|^~@#"'`$]$/;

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

      if (w.confidence < 30) {
        removed.push({
          text: w.text,
          confidence: w.confidence,
          rule: 'code-low-confidence-lt30',
        });
        continue;
      }

      const chars = Array.from(compact);
      const alnum = compact.match(/[\p{L}\p{N}]/gu) ?? [];

      if (alnum.length === 0) {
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
