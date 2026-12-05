import {
  createTabAttachState,
  handleAttemptSettled,
  handleTabCompleteEvent,
} from '../shared/attachPlanner';
import { attachImageToPage, type AttachImageResult } from '../shared/attachScript';
import {
  getAttachTarget,
  OPTIONAL_CLIPBOARD_READ_PERMISSION,
  planImageDestinationAction,
  TAB_ATTACH_WINDOW_MS,
  type AttachTargetConfig,
} from '../shared/attachTargets';
import {
  buildAiImageDestinationLink,
  DESTINATION_URLS,
  type ActionDestinationId,
} from '../shared/destinations';
import {
  getUnsupportedCaptureReason,
  type ExtensionMessage,
  type ImageDestinationResponse,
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

const attachedTabIds = new Set<number>();

chrome.tabs.onRemoved.addListener((tabId) => {
  attachedTabIds.delete(tabId);
});

/**
 * Monitors a newly created tab for up to 20s, re-injecting on every `complete`
 * update (redirects / SPA hydration) until `{ ok: true }` or timeout.
 */
function monitorAndAutoAttachTab(
  tabId: number,
  destination: ActionDestinationId,
  dataUrl: string,
  target: AttachTargetConfig,
): void {
  const runId = `${tabId}-${Date.now()}`;
  const state = createTabAttachState(
    tabId,
    runId,
    Date.now(),
    TAB_ATTACH_WINDOW_MS,
  );
  let cleanedUp = false;

  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.tabs.onRemoved.removeListener(onRemoved);
    clearTimeout(timerId);
  };

  const runAttempt = async (attempt: number): Promise<void> => {
    if (attachedTabIds.has(tabId)) {
      state.attached = true;
      state.inFlight = false;
      console.log('[DrawSearch][attach] per-tab guard blocked duplicate attempt', {
        tabId,
        attempt,
      });
      cleanup();
      return;
    }

    console.log('[DrawSearch][attach] executeScript attempt start', {
      tabId,
      attempt,
      destination,
    });

    let ok = false;
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: attachImageToPage,
        args: [destination, dataUrl, target, attempt, runId],
      });
      const result = results?.[0]?.result as AttachImageResult | undefined;
      console.log('[DrawSearch][attach] executeScript result', {
        tabId,
        attempt,
        result: result ?? null,
      });
      ok = Boolean(result?.ok);
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.log('[DrawSearch][attach] executeScript threw', {
        tabId,
        attempt,
        error: errorMsg,
      });
      ok = false;
    }

    if (ok) {
      attachedTabIds.add(tabId);
    }

    const decision = handleAttemptSettled(state, ok, Date.now());
    if (decision.action === 'done') {
      console.log('[DrawSearch][attach] attached successfully, stopping listener', {
        tabId,
        attempt,
      });
      cleanup();
      return;
    }

    if (decision.action === 'give-up') {
      console.log('[DrawSearch][attach] stopping retries', {
        tabId,
        reason: decision.reason,
      });
      cleanup();
      return;
    }

    if (decision.action === 'retry-now') {
      void runAttempt(decision.attempt);
    }
  };

  const processCompleteStatus = () => {
    if (attachedTabIds.has(tabId)) {
      state.attached = true;
      console.log('[DrawSearch][attach] per-tab guard: already attached', {
        tabId,
      });
      cleanup();
      return;
    }

    const decision = handleTabCompleteEvent(state, Date.now());
    if (decision.action === 'launch') {
      void runAttempt(decision.attempt);
    } else if (decision.action === 'queue') {
      console.log('[DrawSearch][attach] complete queued while attempt in flight', {
        tabId,
      });
    } else {
      console.log('[DrawSearch][attach] ignoring complete event', {
        tabId,
        reason: decision.reason,
      });
      if (decision.reason === 'already-attached' || decision.reason === 'tab-closed' || decision.reason === 'window-expired') {
        cleanup();
      }
    }
  };

  const onUpdated = (
    updatedTabId: number,
    changeInfo: chrome.tabs.TabChangeInfo,
    tab: chrome.tabs.Tab,
  ) => {
    if (updatedTabId !== tabId) {
      return;
    }
    console.log('[DrawSearch][attach] tabs.onUpdated', {
      tabId,
      status: changeInfo.status ?? null,
      url: changeInfo.url ?? tab?.url ?? null,
    });
    if (changeInfo.status === 'complete') {
      processCompleteStatus();
    }
  };

  const onRemoved = (removedTabId: number) => {
    if (removedTabId !== tabId) {
      return;
    }
    state.closed = true;
    console.log('[DrawSearch][attach] tab closed before attach finished', {
      tabId,
    });
    cleanup();
  };

  const timerId = setTimeout(() => {
    console.log('[DrawSearch][attach] 20s attach window timed out', {
      tabId,
      attemptCount: state.attemptCount,
      attached: state.attached,
    });
    if (!state.inFlight) {
      cleanup();
    } else {
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }
  }, TAB_ATTACH_WINDOW_MS);

  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);

  void chrome.tabs
    .get(tabId)
    .then((tab) => {
      console.log('[DrawSearch][attach] initial tab state', {
        tabId,
        status: tab?.status ?? null,
        url: tab?.url ?? null,
      });
      if (tab?.status === 'complete') {
        processCompleteStatus();
      }
    })
    .catch((err) => {
      console.log('[DrawSearch][attach] initial tabs.get failed', {
        tabId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
}

// FR-OCR-1, NFR-PR-1, FR-SRC-1, FR-AI-1: Relay OCR requests and open destination tabs
chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (
      response: OcrMessageResponse | OpenTabResponse | ImageDestinationResponse,
    ) => void,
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

    if (message.type === 'DRAWSEARCH_OPEN_OPTIONS') {
      (async () => {
        try {
          await chrome.runtime.openOptionsPage();
          sendResponse({ ok: true });
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          sendResponse({ ok: false, error: errorMsg });
        }
      })();
      return true;
    }

    if (message.type === 'DRAWSEARCH_IMAGE_DESTINATION') {
      (async () => {
        try {
          const target = getAttachTarget(message.destination);
          const targetUrl =
            message.destination === 'google'
              ? DESTINATION_URLS.googleLensUrl
              : buildAiImageDestinationLink(
                  message.destination,
                  message.question,
                ).url;

          const parsed = new URL(targetUrl);
          if (parsed.protocol !== 'https:') {
            throw new Error(
              `Refusing non-HTTPS destination URL: ${parsed.protocol}`,
            );
          }

          let hasOriginPermission = false;
          let hasClipboardReadPermission = false;
          try {
            hasOriginPermission = await chrome.permissions.contains({
              origins: [target.originPattern],
            });
            hasClipboardReadPermission = await chrome.permissions.contains({
              permissions: [OPTIONAL_CLIPBOARD_READ_PERMISSION],
            });
          } catch {
            hasOriginPermission = false;
            hasClipboardReadPermission = false;
          }

          const plan = planImageDestinationAction(
            message.destination,
            hasOriginPermission,
            hasClipboardReadPermission,
          );

          console.log('[DrawSearch][attach] permission check', {
            destination: message.destination,
            origin: target.originPattern,
            hasOriginPermission,
            hasClipboardReadPermission,
            runAutoAttach: plan.runAutoAttach,
          });

          const createdTab = await chrome.tabs.create({ url: targetUrl });
          const tabId = createdTab?.id;

          console.log('[DrawSearch][attach] tab opened', {
            tabId: tabId ?? null,
            destination: message.destination,
            targetUrl,
          });

          if (!plan.runAutoAttach || typeof tabId !== 'number') {
            sendResponse({ ok: true, autoAttachAttempted: false });
            return;
          }

          sendResponse({ ok: true, autoAttachAttempted: true });
          monitorAndAutoAttachTab(tabId, message.destination, message.dataUrl, target);
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          console.error(
            '[DrawSearch Extension] Image destination flow failed:',
            errorMsg,
          );
          sendResponse({ ok: false, error: errorMsg });
        }
      })();
      return true;
    }

    return false;
  },
);
