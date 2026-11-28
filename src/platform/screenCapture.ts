import { desktopCapturer, screen } from 'electron';
import type { DisplayInfo, ScreenCaptureResult } from './types';

/**
 * Captures the screen currently under the mouse cursor into memory.
 *
 * Implements:
 * - FR-CAP-1: In-memory screen capture.
 * - FR-CAP-3: Multiple monitors and mixed DPI scaling, mapping to physical pixels.
 * - C-1, FR-CAP-4, NFR-PR-1: Kept strictly in RAM, no disk I/O or network requests.
 */
export async function captureScreenUnderCursor(): Promise<ScreenCaptureResult> {
  // Determine which display contains the mouse cursor
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);

  // FR-CAP-3: Handle display scaling to capture physical pixels
  const scaleFactor = display.scaleFactor || 1;
  const physicalWidth = Math.round(display.bounds.width * scaleFactor);
  const physicalHeight = Math.round(display.bounds.height * scaleFactor);

  const displayInfo: DisplayInfo = {
    id: display.id,
    bounds: { ...display.bounds },
    scaleFactor,
    physicalWidth,
    physicalHeight,
  };

  // FR-CAP-1: Grab desktop sources with thumbnail matching physical pixel dimensions
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: {
      width: physicalWidth,
      height: physicalHeight,
    },
    fetchWindowIcons: false,
  });

  if (sources.length === 0) {
    throw new Error('No screen sources found for capture.');
  }

  // Match the active display. On Windows Electron, display_id is usually display.id.toString()
  let matchedSource = sources.find(
    (source) => source.display_id === display.id.toString(),
  );

  if (!matchedSource) {
    // Fallback: match by source id substring or screen index
    matchedSource =
      sources.find((source) => source.id.includes(display.id.toString())) ||
      sources[0];
  }

  if (!matchedSource || !matchedSource.thumbnail) {
    throw new Error('Failed to obtain thumbnail for target display.');
  }

  // FR-CAP-4, C-1: Convert to base64 Data URL in RAM; never written to disk.
  const dataUrl = matchedSource.thumbnail.toDataURL();

  return {
    display: displayInfo,
    dataUrl,
    capturedAt: Date.now(),
  };
}
