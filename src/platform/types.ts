/**
 * Platform types for screen capture and display management.
 */

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplaySize {
  width: number;
  height: number;
}

// FR-CAP-1, FR-CAP-3: Display info with physical resolution and scaling
export interface DisplayInfo {
  id: number | string;
  bounds: DisplayBounds;
  size: DisplaySize;
  scaleFactor: number;
  physicalWidth: number;
  physicalHeight: number;
}

// FR-CAP-1, FR-CAP-4: In-memory screen capture result
export interface ScreenCaptureResult {
  display: DisplayInfo;
  dataUrl: string; // In-memory data URL (no disk storage)
  capturedAt: number;
}

export interface CapturePayload {
  dataUrl: string;
  display: DisplayInfo;
  activeHotkey?: string | null;
}
