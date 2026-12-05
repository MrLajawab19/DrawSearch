/**
 * Pure geometry and styling math for adjustable selection rectangles
 * and tapered head-to-tail stroke rendering.
 */

import type { BoundingBox, Point } from './geometry';
import {
  HANDLE_HIT_SIZE_PX,
  MIN_ADJUST_RECT_SIZE_PX,
  STROKE_HEAD_ALPHA,
  STROKE_HEAD_COLOR_RGB,
  STROKE_HEAD_FADE_POINTS,
  STROKE_HEAD_WIDTH_PX,
  STROKE_TAIL_ALPHA,
  STROKE_TAIL_COLOR_RGB,
  STROKE_TAIL_WIDTH_PX,
} from './selectionStyle';

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type HitTestResult = HandleId | 'move' | 'none';

export interface ViewportSize {
  width: number;
  height: number;
}

interface HandlePosition {
  id: HandleId;
  x: number;
  y: number;
  isCorner: boolean;
}

const HANDLE_CURSORS: Record<HandleId, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

export function getCursorForHitTarget(target: HitTestResult): string {
  if (target === 'move') {
    return 'grab';
  }
  if (target === 'none') {
    return 'crosshair';
  }
  return HANDLE_CURSORS[target];
}

export function getHandlePositions(rect: BoundingBox): HandlePosition[] {
  const left = rect.x;
  const midX = rect.x + rect.width / 2;
  const right = rect.x + rect.width;
  const top = rect.y;
  const midY = rect.y + rect.height / 2;
  const bottom = rect.y + rect.height;

  return [
    { id: 'nw', x: left, y: top, isCorner: true },
    { id: 'ne', x: right, y: top, isCorner: true },
    { id: 'se', x: right, y: bottom, isCorner: true },
    { id: 'sw', x: left, y: bottom, isCorner: true },
    { id: 'n', x: midX, y: top, isCorner: false },
    { id: 'e', x: right, y: midY, isCorner: false },
    { id: 's', x: midX, y: bottom, isCorner: false },
    { id: 'w', x: left, y: midY, isCorner: false },
  ];
}

/**
 * Hit-tests an active selection rectangle: returns matching corner/edge handle
 * within `handleSize` px square around handle center, `'move'` inside the rect,
 * or `'none'` outside. Corners break ties cleanly on very small rects.
 */
export function hitTest(
  rect: BoundingBox,
  point: Point,
  handleSize = HANDLE_HIT_SIZE_PX,
): HitTestResult {
  if (rect.width <= 0 || rect.height <= 0) {
    return 'none';
  }

  const half = Math.max(1, handleSize) / 2;
  const handles = getHandlePositions(rect);

  let bestHandle: HandleId | null = null;
  let bestDistSq = Infinity;
  let bestIsCorner = false;

  for (const h of handles) {
    if (Math.abs(point.x - h.x) <= half && Math.abs(point.y - h.y) <= half) {
      const distSq = (point.x - h.x) ** 2 + (point.y - h.y) ** 2;
      if (
        bestHandle === null ||
        distSq < bestDistSq - 0.5 ||
        (Math.abs(distSq - bestDistSq) <= 0.5 && h.isCorner && !bestIsCorner)
      ) {
        bestHandle = h.id;
        bestDistSq = distSq;
        bestIsCorner = h.isCorner;
      }
    }
  }

  if (bestHandle) {
    return bestHandle;
  }

  if (
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height
  ) {
    return 'move';
  }

  return 'none';
}

function resizeAxis1D(
  startEdge: number,
  endEdge: number,
  moveStart: boolean,
  moveEnd: boolean,
  delta: number,
  viewportLimit: number,
  minSize: number,
): { pos: number; size: number } {
  const safeLimit = Math.max(0, viewportLimit);
  const clampedMin = Math.min(minSize, safeLimit);

  if (!moveStart && !moveEnd) {
    const pos = Math.max(0, Math.min(safeLimit - clampedMin, startEdge));
    const size = Math.max(clampedMin, Math.min(safeLimit - pos, endEdge - startEdge));
    return { pos, size };
  }

  const anchor = moveStart ? endEdge : startEdge;
  const rawMoved = (moveStart ? startEdge : endEdge) + delta;
  let moved = Math.max(0, Math.min(safeLimit, rawMoved));

  // Enforce minimum size away from anchor, allowing flipping past anchor cleanly
  if (Math.abs(moved - anchor) < clampedMin) {
    if (moved >= anchor) {
      moved = Math.min(safeLimit, anchor + clampedMin);
      if (moved - anchor < clampedMin) {
        // Not enough room to the right/bottom -> push start inward slightly
        return {
          pos: Math.max(0, moved - clampedMin),
          size: clampedMin,
        };
      }
    } else {
      moved = Math.max(0, anchor - clampedMin);
      if (anchor - moved < clampedMin) {
        return {
          pos: 0,
          size: clampedMin,
        };
      }
    }
  }

  const minPos = Math.min(anchor, moved);
  const maxPos = Math.max(anchor, moved);
  return {
    pos: minPos,
    size: maxPos - minPos,
  };
}

/**
 * Resizes a rectangle by dragging any of the 8 handles, supporting viewport
 * clamping, minimum size enforcement, and flipping past opposite sides.
 */
export function resizeRect(
  rect: BoundingBox,
  handle: HandleId,
  dx: number,
  dy: number,
  viewport: ViewportSize,
  minSize = MIN_ADJUST_RECT_SIZE_PX,
): BoundingBox {
  const moveLeft = handle === 'nw' || handle === 'w' || handle === 'sw';
  const moveRight = handle === 'ne' || handle === 'e' || handle === 'se';
  const moveTop = handle === 'nw' || handle === 'n' || handle === 'ne';
  const moveBottom = handle === 'sw' || handle === 's' || handle === 'se';

  const horiz = resizeAxis1D(
    rect.x,
    rect.x + rect.width,
    moveLeft,
    moveRight,
    dx,
    viewport.width,
    minSize,
  );
  const vert = resizeAxis1D(
    rect.y,
    rect.y + rect.height,
    moveTop,
    moveBottom,
    dy,
    viewport.height,
    minSize,
  );

  return {
    x: horiz.pos,
    y: vert.pos,
    width: horiz.size,
    height: vert.size,
  };
}

/**
 * Translates a rectangle by (dx, dy) while keeping its dimensions unchanged
 * and clamping cleanly inside the viewport.
 */
export function moveRect(
  rect: BoundingBox,
  dx: number,
  dy: number,
  viewport: ViewportSize,
): BoundingBox {
  const width = Math.min(rect.width, Math.max(0, viewport.width));
  const height = Math.min(rect.height, Math.max(0, viewport.height));
  const maxX = Math.max(0, viewport.width - width);
  const maxY = Math.max(0, viewport.height - height);

  return {
    x: Math.max(0, Math.min(maxX, rect.x + dx)),
    y: Math.max(0, Math.min(maxY, rect.y + dy)),
    width,
    height,
  };
}

export interface StrokeSegmentStyle {
  /** Normalized fade position along head taper: 0 = tail, 1 = leading tip. */
  t: number;
  width: number;
  alpha: number;
  color: string;
}

/**
 * Computes per-segment width, alpha, and RGB color from segment index and
 * the head fade length (tail = thinner blue, head = thick lavender-white).
 */
export function computeStrokeSegmentStyle(
  segmentIndex: number,
  totalSegments: number,
  fadeLength = STROKE_HEAD_FADE_POINTS,
): StrokeSegmentStyle {
  if (totalSegments <= 0 || fadeLength <= 0) {
    return {
      t: 1,
      width: STROKE_HEAD_WIDTH_PX,
      alpha: STROKE_HEAD_ALPHA,
      color: `rgba(${STROKE_HEAD_COLOR_RGB.r}, ${STROKE_HEAD_COLOR_RGB.g}, ${STROKE_HEAD_COLOR_RGB.b}, ${STROKE_HEAD_ALPHA})`,
    };
  }

  const fadeStart = Math.max(0, totalSegments - fadeLength);
  let t = 0;
  if (segmentIndex >= fadeStart) {
    const activeSpan = Math.max(1, totalSegments - fadeStart);
    const linear = (segmentIndex - fadeStart + 1) / activeSpan;
    // Slight ease-in so the very tip blooms thicker/brighter smoothly
    t = Math.max(0, Math.min(1, linear * linear * (3 - 2 * linear)));
  }

  const width =
    STROKE_TAIL_WIDTH_PX + (STROKE_HEAD_WIDTH_PX - STROKE_TAIL_WIDTH_PX) * t;
  const alpha = STROKE_TAIL_ALPHA + (STROKE_HEAD_ALPHA - STROKE_TAIL_ALPHA) * t;
  const r = Math.round(
    STROKE_TAIL_COLOR_RGB.r +
      (STROKE_HEAD_COLOR_RGB.r - STROKE_TAIL_COLOR_RGB.r) * t,
  );
  const g = Math.round(
    STROKE_TAIL_COLOR_RGB.g +
      (STROKE_HEAD_COLOR_RGB.g - STROKE_TAIL_COLOR_RGB.g) * t,
  );
  const b = Math.round(
    STROKE_TAIL_COLOR_RGB.b +
      (STROKE_HEAD_COLOR_RGB.b - STROKE_TAIL_COLOR_RGB.b) * t,
  );

  return {
    t,
    width,
    alpha: Number(alpha.toFixed(3)),
    color: `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`,
  };
}
