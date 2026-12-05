import { decodeDataUrlToBytes } from '../shared/attachTargets';
import { DESTINATION_URLS, LENS_UPLOAD_URL } from '../shared/destinations';
import type { ExtensionMessage, LensUploadReadyResponse } from '../shared/messages';

const UPLOAD_READY_TIMEOUT_MS = 3000;
const RETRY_DELAY_MS = 60;

const statusTextEl = document.getElementById('status-text');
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
  if (statusTextEl) {
    statusTextEl.hidden = true;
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
}, UPLOAD_READY_TIMEOUT_MS);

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

    if (!response?.ok || !response.dataUrl) {
      window.clearTimeout(timeoutId);
      showFailureUi();
      return;
    }

    if (!uploadForm || !encodedImageInput) {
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
    uploadForm.submit();
  } catch {
    window.clearTimeout(timeoutId);
    showFailureUi();
  }
}

void startUpload();
