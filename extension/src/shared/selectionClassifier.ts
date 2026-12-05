/**
 * Cheap pure selection classifier ('text' | 'photo' | 'mixed') operating on
 * RGBA image pixels in memory without running OCR or DOM APIs.
 */

import type { RgbaImage } from './imagePrep';

export type SelectionContentKind = 'text' | 'photo' | 'mixed';

export interface SelectionClassification {
  kind: SelectionContentKind;
  edgeDensity: number;
  smallComponentCount: number;
  colorVariety: number;
}

/**
 * Classifies an image selection into 'text', 'photo', or 'mixed' using three
 * fast downsampled image features:
 * - edgeDensity: ratio of sharp luminance transitions
 * - smallComponentCount: count of small discrete high-contrast glyph-sized components
 * - colorVariety: fraction of populated 4x4x4 RGB color bins
 */
export function classifySelection(image: RgbaImage): SelectionClassification {
  const { width, height, data } = image;
  if (width <= 0 || height <= 0) {
    return {
      kind: 'photo',
      edgeDensity: 0,
      smallComponentCount: 0,
      colorVariety: 0,
    };
  }

  const maxSide = 140;
  const step = Math.max(1, Math.floor(Math.max(width, height) / maxSide));
  const gw = Math.max(1, Math.floor(width / step));
  const gh = Math.max(1, Math.floor(height / step));
  const total = gw * gh;

  const lumGrid = new Uint8Array(total);
  const binCounts = new Uint16Array(64);

  for (let gy = 0; gy < gh; gy++) {
    const sy = gy * step;
    for (let gx = 0; gx < gw; gx++) {
      const sx = gx * step;
      const idx = (sy * width + sx) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      lumGrid[gy * gw + gx] = lum;

      const bin = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
      binCounts[bin] += 1;
    }
  }

  // 1. Edge density + local edge mask (immune to uniform/smooth background shifts)
  const edgeMask = new Uint8Array(total);
  let edgePixels = 0;
  for (let gy = 0; gy < gh - 1; gy++) {
    const rowOff = gy * gw;
    for (let gx = 0; gx < gw - 1; gx++) {
      const i = rowOff + gx;
      const grad =
        Math.abs(lumGrid[i] - lumGrid[i + 1]) +
        Math.abs(lumGrid[i] - lumGrid[i + gw]);
      if (grad >= 48) {
        edgePixels += 1;
        edgeMask[i] = 1;
      }
    }
  }
  const edgeDensity = Number((edgePixels / Math.max(1, total)).toFixed(3));

  // 2. Color variety (bins with >= 0.4% or >= 2 pixels)
  const minBinPixels = Math.max(2, Math.floor(total * 0.004));
  let activeBins = 0;
  for (let b = 0; b < 64; b++) {
    if (binCounts[b] >= minBinPixels) {
      activeBins += 1;
    }
  }
  const colorVariety = Number((activeBins / 64).toFixed(3));

  // 3. Small high-contrast discrete components via BFS on high-gradient contour pixels
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const maxCompW = Math.max(4, Math.floor(gw * 0.35));
  const maxCompH = Math.max(4, Math.floor(gh * 0.35));
  let smallComponentCount = 0;

  for (let start = 0; start < total; start++) {
    if (edgeMask[start] === 0 || visited[start] === 1) {
      continue;
    }

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    let minX = gw;
    let maxX = 0;
    let minY = gh;
    let maxY = 0;
    let area = 0;

    while (head < tail) {
      const curr = queue[head++];
      const cy = Math.floor(curr / gw);
      const cx = curr - cy * gw;
      area += 1;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      if (cx > 0) {
        const n = curr - 1;
        if (edgeMask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (cx + 1 < gw) {
        const n = curr + 1;
        if (edgeMask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (cy > 0) {
        const n = curr - gw;
        if (edgeMask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (cy + 1 < gh) {
        const n = curr + gw;
        if (edgeMask[n] === 1 && visited[n] === 0) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    const compW = maxX - minX + 1;
    const compH = maxY - minY + 1;
    if (area >= 2 && compW <= maxCompW && compH <= maxCompH) {
      smallComponentCount += 1;
    }
  }

  let kind: SelectionContentKind = 'mixed';
  if (colorVariety <= 0.24 && (smallComponentCount >= 6 || edgeDensity >= 0.06)) {
    kind = 'text';
  } else if (colorVariety >= 0.28 && smallComponentCount < 8) {
    kind = 'photo';
  } else if (smallComponentCount <= 2 && edgeDensity < 0.05) {
    kind = 'photo';
  } else {
    kind = 'mixed';
  }

  return {
    kind,
    edgeDensity,
    smallComponentCount,
    colorVariety,
  };
}
