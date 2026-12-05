import { describe, expect, it } from 'vitest';
import type { RgbaImage } from './imagePrep';
import { classifySelection } from './selectionClassifier';

function makeImage(
  width: number,
  height: number,
  fill: [number, number, number] = [245, 245, 245],
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = 255;
  }
  return { data, width, height };
}

function paintBlock(
  img: RgbaImage,
  x: number,
  y: number,
  w: number,
  h: number,
  rgb: [number, number, number],
): void {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const idx = (py * img.width + px) * 4;
      img.data[idx] = rgb[0];
      img.data[idx + 1] = rgb[1];
      img.data[idx + 2] = rgb[2];
    }
  }
}

describe('selectionClassifier: classifySelection', () => {
  it('classifies synthetic glyph-grid page screenshot as text', () => {
    const page = makeImage(120, 60, [248, 249, 250]);
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 10; col++) {
        paintBlock(page, 6 + col * 10, 8 + row * 16, 6, 9, [20, 24, 30]);
      }
    }

    const res = classifySelection(page);
    expect(res.kind).toBe('text');
    expect(res.smallComponentCount).toBeGreaterThanOrEqual(6);
    expect(res.colorVariety).toBeLessThanOrEqual(0.24);
  });

  it('classifies colorful smooth gradient photo as photo', () => {
    const photo = makeImage(120, 80);
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 120; x++) {
        const idx = (y * 120 + x) * 4;
        photo.data[idx] = Math.round((x / 120) * 255);
        photo.data[idx + 1] = Math.round((y / 80) * 255);
        photo.data[idx + 2] = Math.round(((x + y) / 200) * 255);
        photo.data[idx + 3] = 255;
      }
    }

    const res = classifySelection(photo);
    expect(res.kind).toBe('photo');
    expect(res.colorVariety).toBeGreaterThanOrEqual(0.28);
  });

  it('classifies colorful background with high-contrast text blocks as mixed', () => {
    const banner = makeImage(120, 80);
    for (let y = 0; y < 80; y++) {
      for (let x = 0; x < 120; x++) {
        const idx = (y * 120 + x) * 4;
        banner.data[idx] = Math.round((x / 120) * 240);
        banner.data[idx + 1] = Math.round((y / 80) * 240);
        banner.data[idx + 2] = 180 - Math.round((x / 120) * 150);
        banner.data[idx + 3] = 255;
      }
    }
    for (let col = 0; col < 10; col++) {
      paintBlock(banner, 8 + col * 10, 32, 6, 12, [10, 10, 10]);
      paintBlock(banner, 8 + col * 10, 52, 6, 12, [255, 255, 255]);
    }

    const res = classifySelection(banner);
    expect(res.kind).toBe('mixed');
    expect(res.smallComponentCount).toBeGreaterThanOrEqual(8);
  });
});
