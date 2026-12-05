/**
 * Pure placement, viewport clamping, and position-memory decision helpers for the result panel.
 */

import type { BoundingBox, Point } from './geometry';
import {
  PANEL_AUTO_MARGIN_PX,
  PANEL_MIN_VISIBLE_HEADER_PX,
} from './selectionStyle';

export interface PanelSize {
  width: number;
  height: number;
}

export interface ViewportBounds {
  width: number;
  height: number;
}

export type PanelPlacementEvent =
  | 'new-selection'
  | 'reset-header-dblclick'
  | 'clear-selection'
  | 'resize-selection'
  | 'move-selection'
  | 'mode-switch'
  | 'ocr-rerun'
  | 'window-resize'
  | 'toggle-collapse';

export interface PanelPlacementDecision {
  strategy: 'auto' | 'keep-manual';
  clearManualPosition: boolean;
}

/**
 * Clamps a dragged or resized panel position so at least `minVisible` px of the
 * top header remains inside every viewport edge.
 */
export function clampPanelPosition(
  position: Point,
  panelSize: PanelSize,
  viewport: ViewportBounds,
  minVisible = PANEL_MIN_VISIBLE_HEADER_PX,
): Point {
  const safeW = Math.max(1, panelSize.width);
  const safeH = Math.max(1, panelSize.height);
  const safeViewW = Math.max(1, viewport.width);
  const safeViewH = Math.max(1, viewport.height);

  const visibleX = Math.min(minVisible, safeW, safeViewW);
  const visibleY = Math.min(minVisible, safeH, safeViewH);

  const minX = visibleX - safeW;
  const maxX = safeViewW - visibleX;
  const minY = 0;
  const maxY = Math.max(0, safeViewH - visibleY);

  const x = Math.max(minX, Math.min(maxX, position.x));
  const y = Math.max(minY, Math.min(maxY, position.y));

  return {
    x: Math.round(x),
    y: Math.round(y),
  };
}

/**
 * Places the panel beside the selection rectangle (right -> left -> below -> above),
 * clamped within `margin` inside the viewport. Extracted cleanly from content.ts.
 */
export function placeAutomatically(
  selectionRect: BoundingBox,
  panelSize: PanelSize,
  viewport: ViewportBounds,
  margin = PANEL_AUTO_MARGIN_PX,
): Point {
  const screenWidth = Math.max(margin * 2 + 1, viewport.width);
  const screenHeight = Math.max(margin * 2 + 1, viewport.height);
  const panelWidth = panelSize.width;
  const panelHeight = panelSize.height;

  let x = selectionRect.x + selectionRect.width + margin;
  let y = selectionRect.y;

  if (x + panelWidth > screenWidth - margin) {
    x = selectionRect.x - panelWidth - margin;
  }

  if (x < margin) {
    x = Math.max(
      margin,
      Math.min(screenWidth - panelWidth - margin, selectionRect.x),
    );
    y = selectionRect.y + selectionRect.height + margin;
    if (y + panelHeight > screenHeight - margin) {
      y = selectionRect.y - panelHeight - margin;
    }
  }

  x = Math.max(margin, Math.min(screenWidth - panelWidth - margin, x));
  y = Math.max(margin, Math.min(screenHeight - panelHeight - margin, y));

  return {
    x: Math.round(x),
    y: Math.round(y),
  };
}

/**
 * Decides whether to keep the user's manual panel coordinates or re-place automatically.
 * Only a brand-new selection, explicit clear, or double-clicking the header resets manual position.
 */
export function decidePanelPlacement(
  hasManualPosition: boolean,
  eventType: PanelPlacementEvent,
): PanelPlacementDecision {
  if (
    eventType === 'new-selection' ||
    eventType === 'reset-header-dblclick' ||
    eventType === 'clear-selection'
  ) {
    return {
      strategy: 'auto',
      clearManualPosition: true,
    };
  }

  return {
    strategy: hasManualPosition ? 'keep-manual' : 'auto',
    clearManualPosition: false,
  };
}
