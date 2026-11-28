import './index.css';
import type { CapturePayload } from './platform/types';

const captureImage = document.getElementById(
  'capture-image',
) as HTMLImageElement | null;

/**
 * FR-CAP-2: Display the frozen screen capture in the overlay.
 */
function displayCapture(payload: CapturePayload): void {
  if (!captureImage) {
    return;
  }
  captureImage.src = payload.dataUrl;
  captureImage.style.display = 'block';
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
window.addEventListener('keydown', (event: KeyboardEvent) => {
  if (event.key === 'Escape') {
    clearCapture();
    window.electronAPI?.closeOverlay();
  }
});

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
