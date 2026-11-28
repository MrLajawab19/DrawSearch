import './index.css';
import type { CapturePayload } from './platform/types';

export interface CaptureDimensions {
  physicalWidth: number;
  physicalHeight: number;
  scaleFactor: number;
  devicePixelRatio: number;
  displayWidth: number;
  displayHeight: number;
}

const captureImage = document.getElementById(
  'capture-image',
) as HTMLImageElement | null;

// Keep physical-pixel dimensions accessible for selection coordinate translation
let captureDimensions: CaptureDimensions = {
  physicalWidth: 0,
  physicalHeight: 0,
  scaleFactor: 1,
  devicePixelRatio: window.devicePixelRatio || 1,
  displayWidth: window.innerWidth,
  displayHeight: window.innerHeight,
};

(window as unknown as { captureDimensions: CaptureDimensions }).captureDimensions =
  captureDimensions;

/**
 * FR-CAP-2: Display the frozen screen capture in the overlay.
 */
function displayCapture(payload: CapturePayload): void {
  if (!captureImage) {
    return;
  }

  captureDimensions = {
    physicalWidth: payload.display.physicalWidth,
    physicalHeight: payload.display.physicalHeight,
    scaleFactor: payload.display.scaleFactor,
    devicePixelRatio: window.devicePixelRatio || 1,
    displayWidth: payload.display.bounds.width,
    displayHeight: payload.display.bounds.height,
  };
  (window as unknown as { captureDimensions: CaptureDimensions }).captureDimensions =
    captureDimensions;

  captureImage.src = payload.dataUrl;
  captureImage.style.display = 'block';

  // Debug logging for renderer dimensions
  console.log(
    '[DrawSearch Debug] window.innerWidth/innerHeight:',
    window.innerWidth,
    window.innerHeight,
  );
  console.log(
    '[DrawSearch Debug] window.devicePixelRatio:',
    window.devicePixelRatio,
  );
  console.log('[DrawSearch Debug] captureDimensions:', captureDimensions);
}

/**
 * FR-CAP-4: Discard capture from renderer memory.
 */
function clearCapture(): void {
  if (!captureImage) {
    return;
  }
  captureImage.src = '';
  captureImage.style.display = 'none';
}

// FR-ACT-6: Pressing Esc closes the overlay and releases capture
// Call event.preventDefault() so no keystrokes leak to apps underneath
window.addEventListener(
  'keydown',
  (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      clearCapture();
      window.electronAPI?.closeOverlay();
      return;
    }
    event.preventDefault();
  },
  { capture: true },
);

window.addEventListener(
  'keyup',
  (event: KeyboardEvent) => {
    event.preventDefault();
  },
  { capture: true },
);

// Setup IPC event listeners
if (window.electronAPI) {
  window.electronAPI.onDisplayCapture((payload) => {
    displayCapture(payload);
  });

  window.electronAPI.onClearCapture(() => {
    clearCapture();
  });

  // Fetch capture if already available when page finishes loading
  window.electronAPI
    .getCurrentCapture()
    .then((payload) => {
      if (payload) {
        displayCapture(payload);
      }
    })
    .catch((err) => {
      console.error('[DrawSearch] Error fetching initial capture:', err);
    });
}
