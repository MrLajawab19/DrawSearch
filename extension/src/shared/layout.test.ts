import { describe, expect, it } from 'vitest';
import type { Point } from './geometry';
import {
  filterWordsByPolygon,
  reconstructVisualLayout,
  type OcrWord,
} from './layout';

describe('OCR Layout: filterWordsByPolygon (FR-OCR-2)', () => {
  // Rectangle polygon [100, 100] to [300, 300]
  const polygon: Point[] = [
    { x: 100, y: 100 },
    { x: 300, y: 100 },
    { x: 300, y: 300 },
    { x: 100, y: 300 },
    { x: 100, y: 100 },
  ];

  it('keeps words whose center point is strictly inside the polygon', () => {
    const insideWord: OcrWord = {
      text: 'inside',
      confidence: 95,
      bbox: { x0: 150, y0: 150, x1: 200, y1: 170 }, // center (175, 160)
    };
    const result = filterWordsByPolygon([insideWord], polygon);
    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('inside');
  });

  it('keeps words half outside if their center point is inside the shape', () => {
    // Left edge of box is at 80 (outside), right edge is at 140 (inside) -> center is 110 (inside!)
    const halfInside: OcrWord = {
      text: 'half-inside',
      confidence: 90,
      bbox: { x0: 80, y0: 140, x1: 140, y1: 160 }, // center x = 110, y = 150
    };
    const result = filterWordsByPolygon([halfInside], polygon);
    expect(result).toHaveLength(1);
    expect(result[0].text).toBe('half-inside');
  });

  it('filters out words half outside if their center point is outside the shape', () => {
    // Left edge is at 70 (outside), right edge is at 110 (inside) -> center is 90 (outside!)
    const halfOutside: OcrWord = {
      text: 'half-outside',
      confidence: 90,
      bbox: { x0: 70, y0: 140, x1: 110, y1: 160 }, // center x = 90 (outside polygon x>=100)
    };
    const result = filterWordsByPolygon([halfOutside], polygon);
    expect(result).toHaveLength(0);
  });

  it('filters out words completely outside the polygon', () => {
    const outsideWord: OcrWord = {
      text: 'far-away',
      confidence: 99,
      bbox: { x0: 500, y0: 500, x1: 580, y1: 520 },
    };
    const result = filterWordsByPolygon([outsideWord], polygon);
    expect(result).toHaveLength(0);
  });
});

describe('OCR Layout: reconstructVisualLayout (FR-OCR-3)', () => {
  it('handles empty words list', () => {
    expect(reconstructVisualLayout([])).toBe('');
  });

  it('sorts words left-to-right on a single line and groups vertically scrambled words', () => {
    const words: OcrWord[] = [
      { text: 'world', confidence: 90, bbox: { x0: 70, y0: 10, x1: 120, y1: 25 } },
      { text: 'hello', confidence: 95, bbox: { x0: 10, y0: 12, x1: 60, y1: 26 } },
    ];
    const text = reconstructVisualLayout(words, { spaceWidth: 10 });
    expect(text).toBe('hello world');
  });

  it('preserves code indentation across multiple lines', () => {
    const words: OcrWord[] = [
      { text: 'function', confidence: 95, bbox: { x0: 0, y0: 0, x1: 80, y1: 20 } },
      { text: 'foo()', confidence: 92, bbox: { x0: 90, y0: 0, x1: 140, y1: 20 } },
      { text: '{', confidence: 90, bbox: { x0: 150, y0: 0, x1: 160, y1: 20 } },

      { text: 'return', confidence: 96, bbox: { x0: 40, y0: 28, x1: 100, y1: 48 } },
      { text: '42;', confidence: 98, bbox: { x0: 110, y0: 28, x1: 140, y1: 48 } },

      { text: '}', confidence: 90, bbox: { x0: 0, y0: 55, x1: 10, y1: 75 } },
    ];

    const result = reconstructVisualLayout(words, { spaceWidth: 10 });
    const lines = result.split('\n');

    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('function foo() {');
    expect(lines[1]).toBe('    return 42;');
    expect(lines[2]).toBe('}');
  });

  it('preserves horizontal spacing between two columns', () => {
    const words: OcrWord[] = [
      { text: 'Col1-A', confidence: 90, bbox: { x0: 0, y0: 10, x1: 50, y1: 30 } },
      { text: 'Col2-A', confidence: 90, bbox: { x0: 200, y0: 10, x1: 260, y1: 30 } },

      { text: 'Col1-B', confidence: 90, bbox: { x0: 0, y0: 40, x1: 50, y1: 60 } },
      { text: 'Col2-B', confidence: 90, bbox: { x0: 200, y0: 40, x1: 260, y1: 60 } },
    ];

    const result = reconstructVisualLayout(words, { spaceWidth: 10 });
    const lines = result.split('\n');

    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('Col1-A' + ' '.repeat(15) + 'Col2-A');
    expect(lines[1]).toBe('Col1-B' + ' '.repeat(15) + 'Col2-B');
  });

  it('collapses punctuation bearing gaps below 2.15x charWidth into a single space', () => {
    const words: OcrWord[] = [
      { text: 'id:', confidence: 95, bbox: { x0: 0, y0: 0, x1: 24, y1: 18 } },
      // Gap is 16px (~1.6x spaceWidth=10), which previously rounded to 2 spaces
      { text: 'number;', confidence: 95, bbox: { x0: 40, y0: 0, x1: 110, y1: 18 } },
    ];
    expect(reconstructVisualLayout(words, { spaceWidth: 10 })).toBe('id: number;');
  });

  it('keeps baseline underscore (_) attached to the same line as adjacent tokens', () => {
    const words: OcrWord[] = [
      { text: '=>', confidence: 95, bbox: { x0: 40, y0: 20, x1: 60, y1: 31 } },
      { text: 'None,', confidence: 95, bbox: { x0: 68, y0: 20, x1: 110, y1: 32 } },
      { text: '_', confidence: 90, bbox: { x0: 24, y0: 32, x1: 32, y1: 34 } },
      { text: '=>', confidence: 95, bbox: { x0: 40, y0: 79, x1: 52.6, y1: 86 } },
      { text: 'None,', confidence: 95, bbox: { x0: 61.6, y0: 78, x1: 94.3, y1: 88.33 } },
      { text: '_', confidence: 90, bbox: { x0: 24, y0: 87.67, x1: 31.6, y1: 89.33 } },
    ];
    expect(reconstructVisualLayout(words, { spaceWidth: 8 })).toBe(
      '_ => None,\n_ => None,',
    );
  });
});
