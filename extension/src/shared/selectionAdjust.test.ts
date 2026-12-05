import { describe, expect, it } from 'vitest';
import {
  computeStrokeSegmentStyle,
  getCursorForHitTarget,
  hitTest,
  moveRect,
  resizeRect,
} from './selectionAdjust';
import {
  STROKE_HEAD_ALPHA,
  STROKE_HEAD_WIDTH_PX,
  STROKE_TAIL_ALPHA,
  STROKE_TAIL_WIDTH_PX,
} from './selectionStyle';

const VIEWPORT = { width: 1280, height: 720 };

describe('selectionAdjust: hitTest', () => {
  const rect = { x: 100, y: 100, width: 200, height: 120 };

  it('detects all 4 corner handles and 4 edge-midpoint handles within handleSize', () => {
    expect(hitTest(rect, { x: 100, y: 100 }, 28)).toBe('nw');
    expect(hitTest(rect, { x: 200, y: 105 }, 28)).toBe('n');
    expect(hitTest(rect, { x: 300, y: 100 }, 28)).toBe('ne');
    expect(hitTest(rect, { x: 305, y: 160 }, 28)).toBe('e');
    expect(hitTest(rect, { x: 295, y: 218 }, 28)).toBe('se');
    expect(hitTest(rect, { x: 200, y: 222 }, 28)).toBe('s');
    expect(hitTest(rect, { x: 102, y: 220 }, 28)).toBe('sw');
    expect(hitTest(rect, { x: 96, y: 160 }, 28)).toBe('w');
  });

  it('returns move inside interior and none outside handles', () => {
    expect(hitTest(rect, { x: 200, y: 160 }, 28)).toBe('move');
    expect(hitTest(rect, { x: 50, y: 50 }, 28)).toBe('none');
    expect(hitTest(rect, { x: 330, y: 160 }, 28)).toBe('none');
  });

  it('maps hit targets to intuitive CSS cursors', () => {
    expect(getCursorForHitTarget('nw')).toBe('nwse-resize');
    expect(getCursorForHitTarget('ne')).toBe('nesw-resize');
    expect(getCursorForHitTarget('n')).toBe('ns-resize');
    expect(getCursorForHitTarget('e')).toBe('ew-resize');
    expect(getCursorForHitTarget('move')).toBe('grab');
    expect(getCursorForHitTarget('none')).toBe('crosshair');
  });
});

describe('selectionAdjust: resizeRect (clamping, minSize, flipping)', () => {
  const base = { x: 200, y: 150, width: 160, height: 100 };

  it('resizes from corners and edges while keeping opposite anchor fixed', () => {
    expect(resizeRect(base, 'se', 40, 20, VIEWPORT, 24)).toEqual({
      x: 200,
      y: 150,
      width: 200,
      height: 120,
    });
    expect(resizeRect(base, 'nw', -30, -20, VIEWPORT, 24)).toEqual({
      x: 170,
      y: 130,
      width: 190,
      height: 120,
    });
    expect(resizeRect(base, 'n', 50, -30, VIEWPORT, 24)).toEqual({
      x: 200,
      y: 120,
      width: 160,
      height: 130,
    });
  });

  it('enforces minimum size 24 px when shrinking without crossing anchor', () => {
    expect(resizeRect(base, 'w', 150, 0, VIEWPORT, 24)).toEqual({
      x: 336,
      y: 150,
      width: 24,
      height: 100,
    });
  });

  it('flips cleanly when handle is dragged past the opposite side', () => {
    // Drag west edge (x=200) past east anchor (x=360) by dx=+210 -> new east=410
    expect(resizeRect(base, 'w', 210, 0, VIEWPORT, 24)).toEqual({
      x: 360,
      y: 150,
      width: 50,
      height: 100,
    });
    // Drag south-east corner past north-west anchor (200, 150)
    expect(resizeRect(base, 'se', -220, -140, VIEWPORT, 24)).toEqual({
      x: 140,
      y: 110,
      width: 60,
      height: 40,
    });
  });

  it('clamps resized bounds inside viewport edges', () => {
    expect(resizeRect(base, 'nw', -500, -500, VIEWPORT, 24)).toEqual({
      x: 0,
      y: 0,
      width: 360,
      height: 250,
    });
    expect(resizeRect(base, 'se', 2000, 2000, VIEWPORT, 24)).toEqual({
      x: 200,
      y: 150,
      width: 1080,
      height: 570,
    });
  });
});

describe('selectionAdjust: moveRect', () => {
  const rect = { x: 100, y: 100, width: 200, height: 120 };

  it('translates smoothly and clamps inside viewport without altering size', () => {
    expect(moveRect(rect, 50, 40, VIEWPORT)).toEqual({
      x: 150,
      y: 140,
      width: 200,
      height: 120,
    });
    expect(moveRect(rect, -500, -500, VIEWPORT)).toEqual({
      x: 0,
      y: 0,
      width: 200,
      height: 120,
    });
    expect(moveRect(rect, 2000, 2000, VIEWPORT)).toEqual({
      x: 1080,
      y: 600,
      width: 200,
      height: 120,
    });
  });
});

describe('selectionAdjust: computeStrokeSegmentStyle', () => {
  it('tapers width and brightness from thin blue tail to thick lavender-white head', () => {
    const total = 40;
    const fadeLen = 18;

    const farTail = computeStrokeSegmentStyle(2, total, fadeLen);
    expect(farTail.t).toBe(0);
    expect(farTail.width).toBe(STROKE_TAIL_WIDTH_PX);
    expect(farTail.alpha).toBe(STROKE_TAIL_ALPHA);

    const midHead = computeStrokeSegmentStyle(30, total, fadeLen);
    expect(midHead.t).toBeGreaterThan(0);
    expect(midHead.t).toBeLessThan(1);
    expect(midHead.width).toBeGreaterThan(STROKE_TAIL_WIDTH_PX);
    expect(midHead.width).toBeLessThan(STROKE_HEAD_WIDTH_PX);

    const tip = computeStrokeSegmentStyle(total - 1, total, fadeLen);
    expect(tip.t).toBe(1);
    expect(tip.width).toBe(STROKE_HEAD_WIDTH_PX);
    expect(tip.alpha).toBe(STROKE_HEAD_ALPHA);
  });
});
