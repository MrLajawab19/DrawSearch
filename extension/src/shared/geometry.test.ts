import { describe, expect, it } from 'vitest';
import {
  autoClosePolygon,
  boundingRect,
  computeBoundingBox,
  createRectanglePolygon,
  cssToImageBoundingBox,
  cssToImagePoint,
  cssToImagePolygon,
  expandBoundingBox,
  isTinyShape,
  pointInPolygon,
  resolveSelectionRect,
  smoothPath,
  type Point,
} from './geometry';

describe('Geometry: computeBoundingBox', () => {
  it('handles empty points array', () => {
    expect(computeBoundingBox([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('computes bounding box for single point', () => {
    expect(computeBoundingBox([{ x: 50, y: 100 }])).toEqual({
      x: 50,
      y: 100,
      width: 0,
      height: 0,
    });
  });

  it('computes correct bounds for multiple points', () => {
    const points: Point[] = [
      { x: 10, y: 30 },
      { x: 100, y: 15 },
      { x: 50, y: 80 },
      { x: 5, y: 40 },
    ];
    const box = computeBoundingBox(points);
    expect(box).toEqual({
      x: 5,
      y: 15,
      width: 95,
      height: 65,
    });
  });
});

describe('Geometry: expandBoundingBox', () => {
  it('expands bounding box by margin', () => {
    const box = { x: 50, y: 50, width: 100, height: 100 };
    const expanded = expandBoundingBox(box, 16, 1920, 1080);
    expect(expanded).toEqual({
      x: 34,
      y: 34,
      width: 132,
      height: 132,
    });
  });

  it('clamps expansion at top-left origin (0, 0)', () => {
    const box = { x: 5, y: 8, width: 50, height: 50 };
    const expanded = expandBoundingBox(box, 16, 1920, 1080);
    expect(expanded.x).toBe(0);
    expect(expanded.y).toBe(0);
    expect(expanded.width).toBe(5 + 50 + 16);
    expect(expanded.height).toBe(8 + 50 + 16);
  });

  it('clamps expansion at bottom-right edge', () => {
    const box = { x: 1900, y: 1060, width: 15, height: 15 };
    const expanded = expandBoundingBox(box, 16, 1920, 1080);
    expect(expanded.x).toBe(1884);
    expect(expanded.y).toBe(1044);
    expect(expanded.x + expanded.width).toBe(1920);
    expect(expanded.y + expanded.height).toBe(1080);
  });
});

describe('Geometry: smoothPath', () => {
  it('returns original points if fewer than 3 points', () => {
    const pts = [
      { x: 0, y: 0 },
      { x: 10, y: 10 },
    ];
    expect(smoothPath(pts)).toEqual(pts);
  });

  it('smooths triangle and increases point count with Chaikin passes', () => {
    const pts: Point[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 100 },
    ];
    const smoothed = smoothPath(pts, 1);
    expect(smoothed.length).toBe(6); // 3 segments * 2 points each
  });
});

describe('Geometry: autoClosePolygon', () => {
  it('returns empty array if input empty', () => {
    expect(autoClosePolygon([])).toEqual([]);
  });

  it('appends first point if not already closed', () => {
    const pts: Point[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 50 },
    ];
    const closed = autoClosePolygon(pts);
    expect(closed.length).toBe(4);
    expect(closed[closed.length - 1]).toEqual({ x: 0, y: 0 });
  });

  it('does not duplicate point if already closed', () => {
    const pts: Point[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 0 },
    ];
    const closed = autoClosePolygon(pts);
    expect(closed.length).toBe(3);
  });
});

describe('Geometry: isTinyShape', () => {
  it('identifies small shapes under 10px threshold', () => {
    const tiny = [
      { x: 5, y: 5 },
      { x: 8, y: 9 },
    ];
    expect(isTinyShape(tiny, 10)).toBe(true);
  });

  it('returns false for shapes meeting or exceeding threshold', () => {
    const normal = [
      { x: 0, y: 0 },
      { x: 50, y: 50 },
    ];
    expect(isTinyShape(normal, 10)).toBe(false);
  });
});

describe('Geometry: createRectanglePolygon', () => {
  it('creates closed rectangle polygon regardless of drag direction', () => {
    const rect = createRectanglePolygon({ x: 100, y: 80 }, { x: 20, y: 10 });
    expect(rect).toEqual([
      { x: 20, y: 10 },
      { x: 100, y: 10 },
      { x: 100, y: 80 },
      { x: 20, y: 80 },
      { x: 20, y: 10 },
    ]);
  });
});

describe('Geometry: pointInPolygon', () => {
  const square: Point[] = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ];

  it('returns true for point inside polygon', () => {
    expect(pointInPolygon({ x: 50, y: 50 }, square)).toBe(true);
  });

  it('returns false for point outside polygon', () => {
    expect(pointInPolygon({ x: 150, y: 50 }, square)).toBe(false);
    expect(pointInPolygon({ x: -10, y: 50 }, square)).toBe(false);
  });
});

describe('Geometry: Coordinate Scaling & Browser Zoom', () => {
  it('scales point by uniform scale factor', () => {
    expect(cssToImagePoint({ x: 100, y: 200 }, 1.5)).toEqual({ x: 150, y: 300 });
  });

  it('scales polygon points with fractional DPR/zoom', () => {
    const pts = [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ];
    expect(cssToImagePolygon(pts, 1.25)).toEqual([
      { x: 13, y: 25 },
      { x: 38, y: 50 },
    ]);
  });

  it('scales bounding box uniformly and with per-axis zoom ratio', () => {
    const box = { x: 10, y: 20, width: 100, height: 200 };
    expect(cssToImageBoundingBox(box, 2)).toEqual({
      x: 20,
      y: 40,
      width: 200,
      height: 400,
    });
    expect(cssToImageBoundingBox(box, 1.875, 1.88)).toEqual({
      x: 19,
      y: 38,
      width: 188,
      height: 376,
    });
  });
});

describe('Geometry: boundingRect', () => {
  it('computes axis-aligned bounding rectangle clamped to viewport bounds', () => {
    const polygon = [
      { x: -20, y: 15 },
      { x: 250, y: -10 },
      { x: 1400, y: 950 },
      { x: 40, y: 600 },
    ];
    expect(boundingRect(polygon, 1280, 720)).toEqual({
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
    });
  });

  it('preserves interior polygon bounds without expansion', () => {
    const stroke = [
      { x: 120, y: 80 },
      { x: 310, y: 95 },
      { x: 290, y: 240 },
      { x: 110, y: 210 },
    ];
    expect(boundingRect(stroke, 1280, 720)).toEqual({
      x: 110,
      y: 80,
      width: 200,
      height: 160,
    });
  });

  it('returns zero rectangle for empty points, out-of-bounds shapes, or invalid viewport', () => {
    expect(boundingRect([], 1280, 720)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(
      boundingRect(
        [
          { x: -50, y: -30 },
          { x: -10, y: -5 },
        ],
        1280,
        720,
      ),
    ).toEqual({ x: 0, y: 0, width: 0, height: 0 });
    expect(boundingRect([{ x: 10, y: 10 }, { x: 50, y: 50 }], 0, 720)).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
  });
});

describe('Geometry: resolveSelectionRect (open strokes, lines, tiny clicks, viewport clamping)', () => {
  it('accepts an open C-shaped path using all raw points without closure', () => {
    const cShape = [
      { x: 260, y: 100 },
      { x: 180, y: 100 },
      { x: 120, y: 150 },
      { x: 120, y: 230 },
      { x: 180, y: 280 },
      { x: 265, y: 280 },
    ];
    const res = resolveSelectionRect(cShape, 1280, 720);
    expect(res.status).toBe('accepted');
    expect(res.rect).toEqual({ x: 120, y: 100, width: 145, height: 180 });
  });

  it('expands a straight horizontal line (underline) to at least 24 px height centered on stroke', () => {
    const horizontalLine = [
      { x: 200, y: 300 },
      { x: 350, y: 300 },
      { x: 460, y: 300 },
    ];
    const res = resolveSelectionRect(horizontalLine, 1280, 720);
    expect(res.status).toBe('expanded');
    expect(res.rect).toEqual({ x: 200, y: 288, width: 260, height: 24 });
  });

  it('expands a vertical line to at least 24 px width centered on stroke', () => {
    const verticalLine = [
      { x: 500, y: 100 },
      { x: 502, y: 260 },
    ];
    const res = resolveSelectionRect(verticalLine, 1280, 720);
    expect(res.status).toBe('expanded');
    expect(res.rect).toEqual({ x: 489, y: 100, width: 24, height: 160 });
  });

  it('ignores a tiny click or jitter smaller than 10x10 px', () => {
    expect(resolveSelectionRect([{ x: 300, y: 300 }], 1280, 720).status).toBe(
      'too_small',
    );
    const tinyClick = [
      { x: 300, y: 300 },
      { x: 304, y: 303 },
      { x: 306, y: 307 },
    ];
    const res = resolveSelectionRect(tinyClick, 1280, 720);
    expect(res.status).toBe('too_small');
    expect(res.reason).toContain('under 10px');
  });

  it('clamps a path that leaves the viewport cleanly to viewport edges', () => {
    const leavingViewport = [
      { x: -40, y: 4 },
      { x: 140, y: 6 },
      { x: 1350, y: 780 },
    ];
    const res = resolveSelectionRect(leavingViewport, 1280, 720);
    expect(res.status).toBe('accepted');
    expect(res.rect).toEqual({ x: 0, y: 4, width: 1280, height: 716 });

    // Thin horizontal underline right near top viewport edge stays inside [0, viewportHeight]
    const topEdgeLine = [
      { x: 50, y: 2 },
      { x: 250, y: 2 },
    ];
    const edgeRes = resolveSelectionRect(topEdgeLine, 1280, 720);
    expect(edgeRes.status).toBe('expanded');
    expect(edgeRes.rect).toEqual({ x: 50, y: 0, width: 200, height: 24 });
  });

  it('accepts a closed circle and matches its exact outer bounding rectangle', () => {
    const circle: Point[] = [];
    const cx = 400;
    const cy = 300;
    const r = 80;
    for (let deg = 0; deg <= 360; deg += 15) {
      const rad = (deg * Math.PI) / 180;
      circle.push({
        x: Math.round(cx + r * Math.cos(rad)),
        y: Math.round(cy + r * Math.sin(rad)),
      });
    }
    const res = resolveSelectionRect(circle, 1280, 720);
    expect(res.status).toBe('accepted');
    expect(res.rect).toEqual({ x: 320, y: 220, width: 160, height: 160 });
  });

  it('never throws or blocks on open paths in smoothPath and autoClosePolygon', () => {
    const openArc = [
      { x: 10, y: 10 },
      { x: 50, y: 40 },
      { x: 90, y: 15 },
    ];
    expect(() => smoothPath(openArc, 2)).not.toThrow();
    expect(() => autoClosePolygon(openArc)).not.toThrow();
    expect(smoothPath([], 2)).toEqual([]);
    expect(autoClosePolygon([])).toEqual([]);
  });
});
