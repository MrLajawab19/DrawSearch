import type { CapturePayload } from './platform/types';

export interface ElectronAPI {
  onDisplayCapture: (callback: (payload: CapturePayload) => void) => () => void;
  onClearCapture: (callback: () => void) => () => void;
  getCurrentCapture: () => Promise<CapturePayload | null>;
  closeOverlay: () => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
