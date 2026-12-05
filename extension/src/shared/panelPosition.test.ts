import { describe, expect, it } from 'vitest';
import {
  clampPanelPosition,
  decidePanelPlacement,
  placeAutomatically,
} from './panelPosition';
import { PANEL_MIN_VISIBLE_HEADER_PX } from './selectionStyle';

describe('panelPosition: clampPanelPosition', () => {
  it('keeps at least 48px of the panel header inside every viewport side', () => {
    const size = { width: 420, height: 360 };
    const viewport = { width: 1200, height: 800 };

    // Pushing far off the left edge still leaves 48px visible on the left
    expect(
      clampPanelPosition({ x: -1000, y: 100 }, size, viewport, PANEL_MIN_VISIBLE_HEADER_PX),
    ).toEqual({ x: 48 - 420, y: 100 });

    // Pushing far off the right edge still leaves 48px visible on the right
    expect(
      clampPanelPosition({ x: 5000, y: 100 }, size, viewport, PANEL_MIN_VISIBLE_HEADER_PX),
    ).toEqual({ x: 1200 - 48, y: 100 });

    // Pushing above top edge clamps to 0 so header stays reachable
    expect(
      clampPanelPosition({ x: 200, y: -60 }, size, viewport, PANEL_MIN_VISIBLE_HEADER_PX),
    ).toEqual({ x: 200, y: 0 });

    // Pushing below bottom edge still keeps top 48px header inside viewport
    expect(
      clampPanelPosition({ x: 200, y: 2000 }, size, viewport, PANEL_MIN_VISIBLE_HEADER_PX),
    ).toEqual({ x: 200, y: 800 - 48 });
  });
});

describe('panelPosition: placeAutomatically', () => {
  it('places right of selection when room exists, left when crowded, or below/above wide selections', () => {
    const panelSize = { width: 380, height: 240 };
    const viewport = { width: 1280, height: 720 };

    // Fits cleanly to the right
    expect(
      placeAutomatically({ x: 100, y: 120, width: 200, height: 150 }, panelSize, viewport),
    ).toEqual({ x: 312, y: 120 });

    // Selection near right edge -> flips to left
    expect(
      placeAutomatically({ x: 960, y: 120, width: 220, height: 150 }, panelSize, viewport),
    ).toEqual({ x: 568, y: 120 });

    // Full-width selection -> places below
    expect(
      placeAutomatically({ x: 20, y: 40, width: 1200, height: 150 }, panelSize, viewport),
    ).toEqual({ x: 20, y: 202 });
  });
});

describe('panelPosition: decidePanelPlacement', () => {
  it('preserves manual position across resize/move, mode switches, OCR reruns, collapse, and window resize', () => {
    for (const ev of [
      'resize-selection',
      'move-selection',
      'mode-switch',
      'ocr-rerun',
      'window-resize',
      'toggle-collapse',
    ] as const) {
      expect(decidePanelPlacement(true, ev)).toEqual({
        strategy: 'keep-manual',
        clearManualPosition: false,
      });
      expect(decidePanelPlacement(false, ev)).toEqual({
        strategy: 'auto',
        clearManualPosition: false,
      });
    }
  });

  it('resets manual position only on new-selection, clear-selection, or header double-click', () => {
    for (const ev of [
      'new-selection',
      'clear-selection',
      'reset-header-dblclick',
    ] as const) {
      expect(decidePanelPlacement(true, ev)).toEqual({
        strategy: 'auto',
        clearManualPosition: true,
      });
    }
  });
});
