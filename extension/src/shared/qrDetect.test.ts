import { describe, expect, it } from 'vitest';
import {
  detectQrInImage,
  downscaleDimensions,
  isSafeQrOpenUrl,
} from './qrDetect';

describe('qrDetect: downscaleDimensions, URL safety, and blank handling', () => {
  it('downscales long side to <= 1000 px proportionally', () => {
    expect(downscaleDimensions(800, 600)).toEqual({ width: 800, height: 600 });
    expect(downscaleDimensions(2000, 1000)).toEqual({ width: 1000, height: 500 });
    expect(downscaleDimensions(1500, 3000)).toEqual({ width: 500, height: 1000 });
  });

  it('allows Open strictly for http and https URLs', () => {
    expect(isSafeQrOpenUrl('https://example.com/docs?q=1')).toBe(true);
    expect(isSafeQrOpenUrl('http://localhost:8080/health')).toBe(true);
    expect(isSafeQrOpenUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeQrOpenUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeQrOpenUrl('WIFI:S:MyNet;T:WPA;P:pass;;')).toBe(false);
    expect(isSafeQrOpenUrl('plain text note')).toBe(false);
  });

  it('returns found=false cleanly on blank image', () => {
    const blank = new Uint8ClampedArray(40 * 40 * 4).fill(255);
    expect(detectQrInImage({ data: blank, width: 40, height: 40 })).toEqual({
      found: false,
    });
  });
});
