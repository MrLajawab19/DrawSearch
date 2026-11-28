import { desktopCapturer, screen } from 'electron';
import type { DisplayInfo, ScreenCaptureResult } from './types';

/**
 * Captures the screen currently under the mouse cursor into memory.
 *
 * Implements:
 * - FR-CAP-1: In-memory screen capture.
 * - FR-CAP-3: Multiple monitors and mixed DPI scaling, mapping physical pixels 1:1.
 * - C-1, FR-CAP-4, NFR-PR-1: Kept strictly in RAM, no disk I/O or network requests.
 */
export async function captureScreenUnderCursor(): Promise<ScreenCaptureResult> {
  // Determine which display contains the mouse cursor
  const cursorPoint = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursorPoint);

  // FR-CAP-3: Request thumbnailSize = display.size * display.scaleFactor
  const scaleFactor = display.scaleFactor || 1;
  const physicalWidth = Math.round(display.size.width * scaleFactor);
  const physicalHeight = Math.round(display.size.height * scaleFactor);

  const displayInfo: DisplayInfo = {
    id: display.id,
    bounds: { ...display.bounds },
    size: { ...display.size },
    scaleFactor,
    physicalWidth,
    physicalHeight,
  };

  // FR-CAP-1: Request desktop capture with thumbnail matching physical pixel dimensions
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

  // 1. Find the desktopCapturer source whose display_id matches target display
  const targetDisplayIdStr = String(display.id);
  let matchedSource = sources.find(
    (source) => String(source.display_id) === targetDisplayIdStr,
  );

  // Fallback 1: match by source id containing target display id (e.g. 'screen:12345:0')
  if (!matchedSource) {
    matchedSource = sources.find(
      (source) =>
        source.id.startsWith(`screen:${targetDisplayIdStr}:`) ||
        source.id.includes(targetDisplayIdStr),
    );
  }

  // Fallback 2: match by display index across screen.getAllDisplays()
  if (!matchedSource) {
    const allDisplays = screen.getAllDisplays();
    const displayIndex = allDisplays.findIndex((d) => d.id === display.id);
    if (displayIndex !== -1 && sources[displayIndex]) {
      matchedSource = sources[displayIndex];
    }
  }

  // Fallback 3: first source if still unmatched
  if (!matchedSource) {
    matchedSource = sources[0];
  }

  if (!matchedSource || !matchedSource.thumbnail) {
    throw new Error('Failed to obtain thumbnail for target display.');
  }

  const captureSize = matchedSource.thumbnail.getSize();

  // Temporary debug logging (FR-CAP-1, FR-CAP-3)
  console.log('[DrawSearch Debug] display.bounds:', display.bounds);
  console.log('[DrawSearch Debug] display.size:', display.size);
  console.log('[DrawSearch Debug] scaleFactor:', scaleFactor);
  console.log(
    '[DrawSearch Debug] capture image width/height:',
    captureSize.width,
    captureSize.height,
  );

  // FR-CAP-4, C-1: Convert to base64 Data URL in RAM; never written to disk.
  const dataUrl = matchedSource.thumbnail.toDataURL();

  return {
    display: displayInfo,
    dataUrl,
    capturedAt: Date.now(),
  };
}
