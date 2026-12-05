/**
 * Pure geometry functions for selection, smoothing, bounding boxes,
 * and coordinate translation.
 *
 * Implements:
 * - FR-SEL-3: Path smoothing and auto-closing.
 * - FR-SEL-6: Rectangle mode.
 * - FR-SEL-10: Bounding box with margins and polygon representation.
 * - FR-CAP-3: DevicePixelRatio and browser zoom coordinate mapping.
 */

export interface Point {
  x: number;
  y: number;
}

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * FR-SEL-10: Computes the axis-aligned bounding box for a set of points.
 */
export function computeBoundingBox(points: Point[]): BoundingBox {
  if (points.length === 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  let minX = points[0].x;
  let maxX = points[0].x;
  let minY = points[0].y;
  let maxY = points[0].y;

  for (let i = 1; i < points.length; i++) {
    const pt = points[i];
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * Computes the axis-aligned bounding rectangle of a polygon/stroke and clamps
 * it cleanly inside [0, viewportWidth] x [0, viewportHeight].
 */
export function boundingRect(
  points: Point[],
  viewportWidth: number,
  viewportHeight: number,
): BoundingBox {
  if (points.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const raw = computeBoundingBox(points);
  const left = Math.max(0, Math.min(viewportWidth, raw.x));
  const top = Math.max(0, Math.min(viewportHeight, raw.y));
  const right = Math.max(left, Math.min(viewportWidth, raw.x + raw.width));
  const bottom = Math.max(top, Math.min(viewportHeight, raw.y + raw.height));

  return {
    x: left,
    y: top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

export type SelectionRectStatus = 'accepted' | 'expanded' | 'too_small';

export interface SelectionRectResolution {
  status: SelectionRectStatus;
  rect: BoundingBox;
  rawBox: BoundingBox;
  reason?: string;
}

function expandSideCentered(
  pos: number,
  size: number,
  minSize: number,
  viewportLimit: number,
): { pos: number; size: number; expanded: boolean } {
  const target = Math.min(viewportLimit, minSize);
  if (size >= target) {
    return { pos, size, expanded: false };
  }
  const center = pos + size / 2;
  let nextPos = center - target / 2;
  if (nextPos < 0) {
    nextPos = 0;
  }
  if (nextPos + target > viewportLimit) {
    nextPos = Math.max(0, viewportLimit - target);
  }
  return {
    pos: nextPos,
    size: target,
    expanded: true,
  };
}

/**
 * Resolves a raw freehand or rectangle stroke into a viewport-clamped
 * selection rectangle without requiring path closure.
 * - Rejects accidental gestures where both width and height are under 10 px.
 * - Expands any single thin side (< 24 px, e.g. underline/vertical stroke) to at
 *   least 24 px centered on the stroke and clamped inside the viewport.
 */
export function resolveSelectionRect(
  points: Point[],
  viewportWidth: number,
  viewportHeight: number,
  minGestureDimension = 10,
  minSelectionSide = 24,
): SelectionRectResolution {
  const rawBox = computeBoundingBox(points);

  if (viewportWidth <= 0 || viewportHeight <= 0) {
    return {
      status: 'too_small',
      rect: { x: 0, y: 0, width: 0, height: 0 },
      rawBox,
      reason: 'Invalid viewport dimensions',
    };
  }

  if (points.length < 2) {
    return {
      status: 'too_small',
      rect: { x: 0, y: 0, width: 0, height: 0 },
      rawBox,
      reason: `Fewer than 2 points recorded (${points.length})`,
    };
  }

  const clamped = boundingRect(points, viewportWidth, viewportHeight);

  if (
    clamped.width < minGestureDimension &&
    clamped.height < minGestureDimension
  ) {
    return {
      status: 'too_small',
      rect: clamped,
      rawBox,
      reason: `Both width (${Math.round(clamped.width)}px) and height (${Math.round(clamped.height)}px) are under ${minGestureDimension}px`,
    };
  }

  const horiz = expandSideCentered(
    clamped.x,
    clamped.width,
    minSelectionSide,
    viewportWidth,
  );
  const vert = expandSideCentered(
    clamped.y,
    clamped.height,
    minSelectionSide,
    viewportHeight,
  );

  const rect: BoundingBox = {
    x: horiz.pos,
    y: vert.pos,
    width: horiz.size,
    height: vert.size,
  };

  if (horiz.expanded || vert.expanded) {
    return {
      status: 'expanded',
      rect,
      rawBox,
    };
  }

  return {
    status: 'accepted',
    rect,
    rawBox,
  };
}

/**
 * FR-SEL-10: Expands a bounding box by a given margin, clamped to image dimensions.
 */
export function expandBoundingBox(
  box: BoundingBox,
  margin: number,
  clampWidth: number,
  clampHeight: number,
): BoundingBox {
  const minX = Math.max(0, box.x - margin);
  const minY = Math.max(0, box.y - margin);
  const maxX = Math.min(clampWidth, box.x + box.width + margin);
  const maxY = Math.min(clampHeight, box.y + box.height + margin);

  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * FR-SEL-3: Chaikin corner-cutting smoothing algorithm.
 * Applies smoothing passes to remove jitter from freehand drawing strokes.
 */
export function smoothPath(points: Point[], iterations = 2): Point[] {
  if (!Array.isArray(points) || points.length < 3 || iterations <= 0) {
    return Array.isArray(points) ? [...points] : [];
  }

  let smoothed = [...points];

  for (let it = 0; it < iterations; it++) {
    const next: Point[] = [];
    const len = smoothed.length;

    for (let i = 0; i < len; i++) {
      const p0 = smoothed[i];
      const p1 = smoothed[(i + 1) % len];

      // Q = 0.75 * p0 + 0.25 * p1
      const q: Point = {
        x: 0.75 * p0.x + 0.25 * p1.x,
        y: 0.75 * p0.y + 0.25 * p1.y,
      };

      // R = 0.25 * p0 + 0.75 * p1
      const r: Point = {
        x: 0.25 * p0.x + 0.75 * p1.x,
        y: 0.25 * p0.y + 0.75 * p1.y,
      };

      next.push(q, r);
    }
    smoothed = next;
  }

  return smoothed;
}

/**
 * FR-SEL-3: Automatically closes a polygon by connecting the last point to the first.
 */
export function autoClosePolygon(points: Point[]): Point[] {
  if (points.length === 0) {
    return [];
  }
  const result = [...points];
  const first = result[0];
  const last = result[result.length - 1];

  if (first.x !== last.x || first.y !== last.y) {
    result.push({ x: first.x, y: first.y });
  }

  return result;
}

/**
 * FR-SEL-3: Determines whether a drawn shape is an accidental tiny gesture (under minDimension px).
 */
export function isTinyShape(points: Point[], minDimension = 10): boolean {
  if (points.length < 2) {
    return true;
  }
  const box = computeBoundingBox(points);
  return box.width < minDimension && box.height < minDimension;
}

/**
 * FR-SEL-6: Creates a 4-point rectangle polygon from start and end points.
 */
export function createRectanglePolygon(start: Point, end: Point): Point[] {
  const minX = Math.min(start.x, end.x);
  const maxX = Math.max(start.x, end.x);
  const minY = Math.min(start.y, end.y);
  const maxY = Math.max(start.y, end.y);

  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
    { x: minX, y: minY }, // closed
  ];
}

/**
 * Ray-casting algorithm to test whether a point falls inside a polygon.
 */
export function pointInPolygon(point: Point, polygon: Point[]): boolean {
  if (polygon.length < 3) {
    return false;
  }

  let inside = false;
  const x = point.x;
  const y = point.y;
  const len = polygon.length;

  for (let i = 0, j = len - 1; i < len; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;

    if (intersect) {
      inside = !inside;
    }
  }

  return inside;
}

/**
 * Converts CSS pixel point to image (physical) pixels using display scale / zoom.
 */
export function cssToImagePoint(
  point: Point,
  scaleX: number,
  scaleY = scaleX,
): Point {
  return {
    x: Math.round(point.x * scaleX),
    y: Math.round(point.y * scaleY),
  };
}

/**
 * Converts CSS pixel polygon to image (physical) pixels.
 */
export function cssToImagePolygon(
  polygon: Point[],
  scaleX: number,
  scaleY = scaleX,
): Point[] {
  return polygon.map((pt) => cssToImagePoint(pt, scaleX, scaleY));
}

/**
 * Converts CSS bounding box to image (physical) pixels.
 */
export function cssToImageBoundingBox(
  box: BoundingBox,
  scaleX: number,
  scaleY = scaleX,
): BoundingBox {
  const x = Math.round(box.x * scaleX);
  const y = Math.round(box.y * scaleY);
  const width = Math.round(box.width * scaleX);
  const height = Math.round(box.height * scaleY);

  return { x, y, width, height };
}
