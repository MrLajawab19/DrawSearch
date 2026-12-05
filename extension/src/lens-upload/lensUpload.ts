import { decodeDataUrlToBytes } from '../shared/attachTargets';
import {
  DESTINATION_URLS,
  LENS_REVEAL_NO_SIGNAL_FALLBACK_MS,
  LENS_UPLOAD_URL,
} from '../shared/destinations';
import type {
  ExtensionMessage,
  LensUploadReadyResponse,
  LensUploadSubmittingResponse,
} from '../shared/messages';

const RETRY_DELAY_MS = 60;

const statusRowEl = document.getElementById('status-row');
const errorBoxEl = document.getElementById('error-box');
const openLensBtn = document.getElementById(
  'open-lens-btn',
) as HTMLButtonElement | null;
const uploadForm = document.getElementById(
  'lens-upload-form',
) as HTMLFormElement | null;
const encodedImageInput = document.getElementById(
  'encoded-image-input',
) as HTMLInputElement | null;

let settled = false;

function showFailureUi(): void {
  if (settled) {
    return;
  }
  settled = true;
  if (statusRowEl) {
    statusRowEl.hidden = true;
  }
  if (errorBoxEl) {
    errorBoxEl.hidden = false;
  }
}

openLensBtn?.addEventListener('click', () => {
  window.location.href = DESTINATION_URLS.googleLensUrl;
});

const timeoutId = window.setTimeout(() => {
  showFailureUi();
}, LENS_REVEAL_NO_SIGNAL_FALLBACK_MS);

async function requestPendingImage(): Promise<LensUploadReadyResponse> {
  return chrome.runtime.sendMessage<ExtensionMessage, LensUploadReadyResponse>({
    target: 'background',
    type: 'DRAWSEARCH_LENS_UPLOAD_READY',
  });
}

async function startUpload(): Promise<void> {
  try {
    let response = await requestPendingImage();
    if ((!response || !response.ok) && !settled) {
      await new Promise((resolve) => window.setTimeout(resolve, RETRY_DELAY_MS));
      if (settled) {
        return;
      }
      response = await requestPendingImage();
    }

    if (settled) {
      return;
    }

    if (!response?.ok || !response.dataUrl || !uploadForm || !encodedImageInput) {
      window.clearTimeout(timeoutId);
      showFailureUi();
      return;
    }

    const { bytes } = decodeDataUrlToBytes(response.dataUrl);
    const pngBytes = new Uint8Array(bytes.byteLength);
    pngBytes.set(bytes);

    const file = new File([pngBytes], 'selection.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    encodedImageInput.files = dt.files;

    uploadForm.method = 'POST';
    uploadForm.enctype = 'multipart/form-data';
    uploadForm.target = '_self';
    uploadForm.action = LENS_UPLOAD_URL;

    settled = true;
    window.clearTimeout(timeoutId);

    void chrome.runtime
      .sendMessage<ExtensionMessage, LensUploadSubmittingResponse>({
        target: 'background',
        type: 'DRAWSEARCH_LENS_UPLOAD_SUBMITTING',
      })
      .catch(() => {
        // Ignore messaging errors; background safety-net timers will still reveal the tab
      });

    uploadForm.submit();
  } catch {
    window.clearTimeout(timeoutId);
    showFailureUi();
  }
}

void startUpload();
