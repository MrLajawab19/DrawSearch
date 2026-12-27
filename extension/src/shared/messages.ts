/**
 * Shared message contracts and URL restriction checks for the Chrome extension.
 */

import type { ActionDestinationId } from './destinations';
import type { OcrWord } from './layout';

export type ExtensionMessage =
  | { type: 'DRAWSEARCH_TOGGLE_OFF' }
  | { type: 'DRAWSEARCH_OPEN_CAPTURE'; dataUrl: string }
  | {
      target: 'background';
      type: 'DRAWSEARCH_OCR_REQUEST';
      cropDataUrl: string;
      psm?: 3 | 6 | 11;
      preserveInterwordSpaces?: boolean;
    }
  | {
      target: 'offscreen';
      type: 'DRAWSEARCH_OFFSCREEN_OCR';
      cropDataUrl: string;
      psm?: 3 | 6 | 11;
      preserveInterwordSpaces?: boolean;
    }
  | {
      target: 'background';
      type: 'DRAWSEARCH_OPEN_TAB';
      url: string;
    }
  | {
      target: 'background';
      type: 'DRAWSEARCH_IMAGE_DESTINATION';
      destination: ActionDestinationId;
      question: string;
      dataUrl: string;
      clickAtMs?: number;
      clipboardMs?: number;
    }
  | {
      target: 'background';
      type: 'DRAWSEARCH_OPEN_OPTIONS';
    }
  | {
      target: 'background';
      type: 'DRAWSEARCH_LENS_UPLOAD_READY';
    }
  | {
      target: 'background';
      type: 'DRAWSEARCH_LENS_UPLOAD_SUBMITTING';
    };

export type LensUploadSubmittingResponse = { ok: boolean };

export type LensUploadReadyResponse =
  | {
      ok: true;
      dataUrl: string;
    }
  | {
      ok: false;
      error: string;
    };

export type ImageDestinationResponse =
  | {
      ok: true;
      autoAttachAttempted: boolean;
      openExtensionUploadPage?: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface ToggleOffResponse {
  wasOpen: boolean;
}

export interface OpenCaptureResponse {
  ok: boolean;
}

export interface OpenTabResponse {
  ok: boolean;
  error?: string;
}

export type OcrMessageResponse =
  | {
      ok: true;
      words: OcrWord[];
      durationMs: number;
    }
  | {
      ok: false;
      error: string;
      initFailed?: boolean;
    };

/**
 * Returns a human-readable explanation if the tab URL is blocked by Chrome
 * security policies (chrome://, Web Store, internal extension/browser pages),
 * or null if capture should be attempted.
 */
export function getUnsupportedCaptureReason(url?: string): string | null {
  if (!url) {
    return 'Cannot determine the active tab URL. Chrome blocks capturing restricted tabs.';
  }

  const lower = url.toLowerCase();

  if (
    lower.startsWith('chrome://') ||
    lower.startsWith('edge://') ||
    lower.startsWith('brave://') ||
    lower.startsWith('about:') ||
    lower.startsWith('devtools://') ||
    lower.startsWith('view-source:')
  ) {
    return 'DrawSearch cannot capture browser internal pages (such as chrome:// or settings pages). Try again on a regular webpage.';
  }

  if (lower.startsWith('chrome-extension://')) {
    return 'DrawSearch cannot capture extension pages due to Chrome security restrictions. Try again on a regular webpage.';
  }

  if (
    lower.startsWith('https://chrome.google.com/webstore') ||
    lower.startsWith('https://chromewebstore.google.com')
  ) {
    return 'Chrome blocks extensions from capturing or injecting overlays on the Chrome Web Store.';
  }

  return null;
}
