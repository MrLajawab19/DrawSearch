/**
 * Pure local QR code detection via bundled jsQR (no remote calls, zero DOM dependency).
 */

import jsQR from 'jsqr';
import type { RgbaImage } from './imagePrep';

export const QR_MAX_LONG_SIDE_PX = 1000;

export type QrDetectionResult =
  | {
      found: true;
      text: string;
      isHttpUrl: boolean;
    }
  | {
      found: false;
    };

/**
 * Computes proportional downscaled dimensions bounded by `maxLongSide`.
 */
export function downscaleDimensions(
  width: number,
  height: number,
  maxLongSide = QR_MAX_LONG_SIDE_PX,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) {
    return { width: 0, height: 0 };
  }
  const longSide = Math.max(width, height);
  if (longSide <= maxLongSide) {
    return { width, height };
  }
  const scale = maxLongSide / longSide;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Downscales an RGBA image purely in memory so its long side is <= maxLongSide.
 */
export function downscaleImageForQr(
  image: RgbaImage,
  maxLongSide = QR_MAX_LONG_SIDE_PX,
): RgbaImage {
  const target = downscaleDimensions(image.width, image.height, maxLongSide);
  if (
    target.width === image.width &&
    target.height === image.height
  ) {
    return image;
  }

  const out = new Uint8ClampedArray(target.width * target.height * 4);
  for (let y = 0; y < target.height; y++) {
    const sy = Math.min(
      image.height - 1,
      Math.floor((y / target.height) * image.height),
    );
    for (let x = 0; x < target.width; x++) {
      const sx = Math.min(
        image.width - 1,
        Math.floor((x / target.width) * image.width),
      );
      const srcIdx = (sy * image.width + sx) * 4;
      const dstIdx = (y * target.width + x) * 4;
      out[dstIdx] = image.data[srcIdx];
      out[dstIdx + 1] = image.data[srcIdx + 1];
      out[dstIdx + 2] = image.data[srcIdx + 2];
      out[dstIdx + 3] = image.data[srcIdx + 3];
    }
  }

  return { data: out, width: target.width, height: target.height };
}

/**
 * Returns true strictly for safe http:// or https:// URLs.
 */
export function isSafeQrOpenUrl(rawText: string): boolean {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Scans an RGBA image (downscaled to <= 1000 px on the long side) with jsQR.
 */
export function detectQrInImage(image: RgbaImage): QrDetectionResult {
  if (image.width <= 0 || image.height <= 0) {
    return { found: false };
  }

  const prepared = downscaleImageForQr(image, QR_MAX_LONG_SIDE_PX);
  const code = jsQR(prepared.data, prepared.width, prepared.height, {
    inversionAttempts: 'attemptBoth',
  });

  if (!code || !code.data) {
    return { found: false };
  }

  return {
    found: true,
    text: code.data,
    isHttpUrl: isSafeQrOpenUrl(code.data),
  };
}
