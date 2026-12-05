import {
  getUnsupportedCaptureReason,
  type ExtensionMessage,
  type OcrMessageResponse,
  type OpenCaptureResponse,
  type OpenTabResponse,
  type ToggleOffResponse,
} from '../shared/messages';
import { shouldOpenOnboarding } from '../shared/onboarding';

const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html';

let noticeWindowId: number | null = null;
let creatingOffscreen: Promise<void> | null = null;

/**
 * FR-OCR-1: Lazily creates the offscreen document on the first OCR request and reuses it.
 */
async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [offscreenUrl],
  });

  if (existingContexts.length > 0) {
    return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: [chrome.offscreen.Reason.WORKERS],
    justification: 'Run local Tesseract.js OCR worker off the page UI thread',
  });

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

/**
 * Displays a clear error badge and opens a lightweight notice window when capture
 * cannot run on a page (chrome://, Chrome Web Store, file:// without permission, etc.).
 */
async function showCaptureError(tabId: number | undefined, reason: string): Promise<void> {
  console.warn('[DrawSearch Extension] Capture blocked:', reason);

  if (typeof tabId === 'number') {
    try {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: '#ef4444' });
      await chrome.action.setBadgeText({ tabId, text: '!' });
      await chrome.action.setTitle({ tabId, title: `DrawSearch: ${reason}` });
    } catch {
      // Ignore if tab closed
    }
  }

  // Close previous error notice popup if still open
  if (noticeWindowId !== null) {
    try {
      await chrome.windows.remove(noticeWindowId);
    } catch {
      // Already closed
    }
    noticeWindowId = null;
  }

  try {
    const url = chrome.runtime.getURL(
      `notice.html?reason=${encodeURIComponent(reason)}`,
    );
    const created = await chrome.windows.create({
      url,
      type: 'popup',
      width: 420,
      height: 200,
      focused: true,
    });
    noticeWindowId = created?.id ?? null;
  } catch (err) {
    console.error('[DrawSearch Extension] Failed to open notice popup:', err);
  }
}

async function clearTabBadge(tabId: number): Promise<void> {
  try {
    await chrome.action.setBadgeText({ tabId, text: '' });
    await chrome.action.setTitle({
      tabId,
      title: 'DrawSearch Capture (Alt+Shift+S)',
    });
  } catch {
    // Ignore
  }
}

function formatCaptureFailureReason(err: unknown, url?: string): string {
  const message = err instanceof Error ? err.message : String(err);
  if (
    url?.toLowerCase().startsWith('file://') &&
    message.toLowerCase().includes('cannot access')
  ) {
    return 'To capture local file:// pages, enable "Allow access to file URLs" in chrome://extensions for DrawSearch.';
  }
  if (
    message.includes('Cannot access contents of url') ||
    message.includes('Cannot access a chrome://') ||
    message.includes('extensions gallery cannot be scripted')
  ) {
    return 'Chrome blocks extensions from capturing or drawing on this page (such as chrome://, the Chrome Web Store, or restricted tabs).';
  }
  return `Unable to capture this page: ${message}`;
}

/**
 * FR-ACT-1, FR-ACT-6, FR-CAP-1, FR-CAP-4:
 * Handles toolbar click or keyboard shortcut (Alt+Shift+S).
 * If overlay is already open on the active tab, closes it; otherwise captures the
 * visible tab into memory and injects/displays the Shadow DOM overlay.
 */
async function handleCaptureTrigger(tab?: chrome.tabs.Tab): Promise<void> {
  const targetTab =
    tab ??
    (
      await chrome.tabs.query({
        active: true,
        lastFocusedWindow: true,
      })
    )[0];

  if (!targetTab || typeof targetTab.id !== 'number') {
    await showCaptureError(
      undefined,
      'No active browser tab found to capture.',
    );
    return;
  }

  const tabId = targetTab.id;

  // Check known restricted URLs upfront before attempting capture/injection
  const unsupportedReason = getUnsupportedCaptureReason(targetTab.url);
  if (unsupportedReason) {
    await showCaptureError(tabId, unsupportedReason);
    return;
  }

  // Clear any prior error badge on this tab
  await clearTabBadge(tabId);

  // FR-ACT-6: If overlay is already open, pressing the shortcut/icon again closes it
  try {
    const toggleRes = await chrome.tabs.sendMessage<
      ExtensionMessage,
      ToggleOffResponse
    >(tabId, { type: 'DRAWSEARCH_TOGGLE_OFF' });

    if (toggleRes?.wasOpen) {
      return;
    }
  } catch {
    // Content script not yet injected on this tab; proceed with capture & injection
  }

  try {
    // FR-CAP-1: Capture visible tab strictly in memory (PNG preserves crisp text)
    const dataUrl = await chrome.tabs.captureVisibleTab(targetTab.windowId, {
      format: 'png',
    });

    // Ensure content script is injected into the active tab
    try {
      await chrome.tabs.sendMessage<ExtensionMessage, OpenCaptureResponse>(
        tabId,
        { type: 'DRAWSEARCH_OPEN_CAPTURE', dataUrl },
      );
      return;
    } catch {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });

      await chrome.tabs.sendMessage<ExtensionMessage, OpenCaptureResponse>(
        tabId,
        { type: 'DRAWSEARCH_OPEN_CAPTURE', dataUrl },
      );
    }
  } catch (err) {
    await showCaptureError(
      tabId,
      formatCaptureFailureReason(err, targetTab.url),
    );
  }
}

// Open onboarding page once when extension is freshly installed
chrome.runtime.onInstalled.addListener((details) => {
  if (shouldOpenOnboarding(details.reason)) {
    void chrome.tabs.create({
      url: chrome.runtime.getURL('onboarding.html'),
    });
  }
});

// FR-ACT-1: Toolbar icon click triggers capture
chrome.action.onClicked.addListener((tab) => {
  void handleCaptureTrigger(tab);
});

// FR-ACT-1: Keyboard shortcut command (Alt+Shift+S) triggers capture
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'trigger-capture') {
    void handleCaptureTrigger(tab);
  }
});

chrome.windows.onRemoved.addListener((windowId) => {
  if (windowId === noticeWindowId) {
    noticeWindowId = null;
  }
});

// FR-OCR-1, NFR-PR-1, FR-SRC-1, FR-AI-1: Relay OCR requests and open destination tabs
chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (response: OcrMessageResponse | OpenTabResponse) => void,
  ) => {
    if (!('target' in message) || message.target !== 'background') {
      return false;
    }

    if (message.type === 'DRAWSEARCH_OCR_REQUEST') {
      (async () => {
        try {
          await ensureOffscreenDocument();
          const ocrResponse = await chrome.runtime.sendMessage<
            ExtensionMessage,
            OcrMessageResponse
          >({
            target: 'offscreen',
            type: 'DRAWSEARCH_OFFSCREEN_OCR',
            cropDataUrl: message.cropDataUrl,
          });
          sendResponse(ocrResponse);
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          console.error('[DrawSearch Extension] OCR relay failed:', errorMsg);
          sendResponse({
            ok: false,
            initFailed: true,
            error: errorMsg,
          });
        }
      })();
      return true;
    }

    if (message.type === 'DRAWSEARCH_OPEN_TAB') {
      (async () => {
        try {
          const parsed = new URL(message.url);
          if (parsed.protocol !== 'https:') {
            throw new Error(`Refusing non-HTTPS destination URL: ${parsed.protocol}`);
          }
          await chrome.tabs.create({ url: message.url });
          sendResponse({ ok: true });
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          console.error('[DrawSearch Extension] Failed to open tab:', errorMsg);
          sendResponse({ ok: false, error: errorMsg });
        }
      })();
      return true;
    }

    return false;
  },
);
