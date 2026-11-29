import type { Point } from './geometry/geometry';
import type { CapturePayload } from './platform/types';

export interface OcrRequestPayload {
  cropDataUrl: string;
  physicalPolygon: Point[];
  cropOffset: { x: number; y: number };
  scale: number;
}

export interface OcrResult {
  text: string;
  wordCount: number;
  durationMs: number;
}

export interface ElectronAPI {
  onDisplayCapture: (callback: (payload: CapturePayload) => void) => () => void;
  onClearCapture: (callback: () => void) => () => void;
  getCurrentCapture: () => Promise<CapturePayload | null>;
  closeOverlay: () => void;
  recognizeText: (payload: OcrRequestPayload) => Promise<OcrResult>;
  copyToClipboard: (text: string) => Promise<boolean>;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
