import { describe, expect, it } from 'vitest';
import type { OcrWord } from './layout';
import {
  computeFloatingToolbarPosition,
  extendSelection,
  findWordIndexAtPoint,
  getWordHandlePositions,
  hitTestWordHandles,
  moveHandle,
  nearestWordIndex,
  orderWordsInReadingOrder,
  selectAll,
  selectedText,
  selectLine,
  selectWord,
} from './wordSelection';

function makeParagraphWords(): OcrWord[] {
  // Scrambled input order to verify reading-order reconstruction via layout.ts
  return [
    { text: 'world', confidence: 90, bbox: { x0: 120, y0: 20, x1: 180, y1: 40 } },
    { text: 'beta', confidence: 40, bbox: { x0: 80, y0: 60, x1: 130, y1: 80 } },
    { text: 'Hello', confidence: 95, bbox: { x0: 20, y0: 20, x1: 90, y1: 40 } },
    { text: 'alpha', confidence: 85, bbox: { x0: 20, y0: 60, x1: 70, y1: 80 } },
    { text: 'gamma', confidence: 78, bbox: { x0: 160, y0: 60, x1: 220, y1: 80 } },
  ];
}

describe('wordSelection: ordering, line grouping & confidence flag', () => {
  it('orders words in reading order using layout.ts grouping and flags confidence < 50', () => {
    const ordered = orderWordsInReadingOrder(makeParagraphWords());
    expect(ordered.map((w) => w.text)).toEqual([
      'Hello',
      'world',
      'alpha',
      'beta',
      'gamma',
    ]);
    expect(ordered.map((w) => w.index)).toEqual([0, 1, 2, 3, 4]);
    expect(ordered.map((w) => w.lineIndex)).toEqual([0, 0, 1, 1, 1]);
    expect(ordered.map((w) => w.lowConfidence)).toEqual([
      false,
      false,
      false,
      true,
      false,
    ]);
  });

  it('reconstructs selected text with line breaks and preserves horizontal gaps', () => {
    const ordered = orderWordsInReadingOrder(makeParagraphWords());
    // 30px gaps between Hello->world and beta->gamma vs ~12px char width expand to 2 spaces
    expect(selectedText(ordered, selectAll(ordered.length))).toBe(
      'Hello  world\nalpha beta  gamma',
    );
    expect(selectedText(ordered, { start: 1, end: 3 })).toBe('world\nalpha beta');
    expect(selectedText(ordered, selectWord(3, ordered.length))).toBe('beta');
    expect(selectedText(ordered, selectLine(3, ordered))).toBe('alpha beta  gamma');
  });
});

describe('wordSelection: nearestWordIndex, handle move & flipping', () => {
  it('prefers the word on the same line as the pointer over another line', () => {
    const ordered = orderWordsInReadingOrder(makeParagraphWords());
    // Pointer on line 0 vertically (y=30), right of "world" (x=195).
    // Note: "gamma" on line 1 (x0=160) is slightly closer horizontally to x=195 than world (x1=180) vs y distance,
    // wait: y=30 is strictly on line 0 ([20..40]), so line 0 ("world", idx 1) must win.
    expect(nearestWordIndex({ x: 195, y: 30 }, ordered)).toBe(1);
    // Pointer on line 1 (y=70) near "beta"
    expect(nearestWordIndex({ x: 100, y: 70 }, ordered)).toBe(3);
  });

  it('moves handles with clamping and flips when start passes end and back', () => {
    const ordered = orderWordsInReadingOrder(makeParagraphWords());

    // Drag start handle (at idx 1) forward past end (idx 2) to idx 4 (gamma)
    const flipForward = moveHandle(
      { start: 1, end: 2 },
      'start',
      { x: 190, y: 70 },
      ordered,
    );
    expect(flipForward.selection).toEqual({ start: 2, end: 4 });
    expect(flipForward.activeHandle).toBe('end');

    // Drag that active end handle backward past start (idx 2) to idx 0 (Hello)
    const flipBack = moveHandle(
      flipForward.selection,
      flipForward.activeHandle,
      { x: 50, y: 30 },
      ordered,
    );
    expect(flipBack.selection).toEqual({ start: 0, end: 2 });
    expect(flipBack.activeHandle).toBe('start');
  });

  it('supports handle positions, hit testing, extendSelection, and toolbar clamping', () => {
    const ordered = orderWordsInReadingOrder(makeParagraphWords());
    expect(extendSelection(3, 1, ordered.length)).toEqual({ start: 1, end: 3 });
    expect(findWordIndexAtPoint({ x: 50, y: 30 }, ordered)).toBe(0);

    const handles = getWordHandlePositions(ordered, { start: 0, end: 4 }, 6);
    expect(handles).toEqual({
      start: { x: 20, y: 46 },
      end: { x: 220, y: 86 },
    });
    expect(hitTestWordHandles({ x: 22, y: 48 }, handles, 28)).toBe('start');
    expect(hitTestWordHandles({ x: 218, y: 84 }, handles, 28)).toBe('end');
    expect(hitTestWordHandles({ x: 400, y: 400 }, handles, 28)).toBeNull();

    // Above when space exists
    expect(
      computeFloatingToolbarPosition(
        { x: 100, y: 120, width: 200, height: 80 },
        240,
        36,
        1024,
        768,
        10,
      ),
    ).toEqual({ x: 80, y: 74 });

    // Flips below when selection is near top of viewport
    expect(
      computeFloatingToolbarPosition(
        { x: 10, y: 8, width: 120, height: 60 },
        240,
        36,
        1024,
        768,
        10,
      ),
    ).toEqual({ x: 10, y: 78 });
  });

  it('handles 2000+ words efficiently', () => {
    const many: OcrWord[] = [];
    for (let line = 0; line < 100; line++) {
      for (let col = 0; col < 20; col++) {
        many.push({
          text: `w${line}_${col}`,
          confidence: 85,
          bbox: {
            x0: 10 + col * 45,
            y0: 10 + line * 18,
            x1: 48 + col * 45,
            y1: 24 + line * 18,
          },
        });
      }
    }

    const t0 = performance.now();
    const ordered = orderWordsInReadingOrder(many);
    const nearest = nearestWordIndex({ x: 400, y: 500 }, ordered);
    const moved = moveHandle({ start: 10, end: 50 }, 'end', { x: 400, y: 500 }, ordered);
    const elapsedMs = performance.now() - t0;

    expect(ordered).toHaveLength(2000);
    expect(nearest).not.toBeNull();
    expect(moved.selection.end).toBeGreaterThan(50);
    expect(elapsedMs).toBeLessThan(200);
  });
});
