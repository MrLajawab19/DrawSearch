import {
  ATTACH_FAILURE_COOLDOWN_MS,
  createTabAttachState,
  handleAttemptSettled,
  isWithinAttachWindow,
  shouldTriggerOnTabUpdate,
  type TabAttachState,
} from '../shared/attachPlanner';
import { attachImageToPage, type AttachImageResult } from '../shared/attachScript';
import {
  formatAttachTimingSummary,
  getAttachTarget,
  isAutoAttachSite,
  LEGACY_GOOGLE_LENS_ORIGIN,
  OPTIONAL_CLIPBOARD_READ_PERMISSION,
  planImageDestinationAction,
  TAB_ATTACH_WINDOW_MS,
  type AttachStageTimings,
  type AttachTargetConfig,
  type AutoAttachSiteId,
} from '../shared/attachTargets';
import {
  buildAiImageDestinationLink,
  DEFAULT_ACTION_TITLE,
  LENS_UPLOAD_PENDING_TTL_MS,
  LensTabRevealController,
  PendingImageStore,
} from '../shared/destinations';
import {
  getUnsupportedCaptureReason,
  type ExtensionMessage,
  type ImageDestinationResponse,
  type LensUploadReadyResponse,
  type LensUploadSubmittingResponse,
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
      title: DEFAULT_ACTION_TITLE,
    });
  } catch {
    // Ignore
  }
}

// Memory-only store for cropped PNGs awaiting pickup by lens-upload.html (take-once, 10s TTL).
const pendingLensUploads = new PendingImageStore(LENS_UPLOAD_PENDING_TTL_MS);
const pendingLensUploadTimers = new Map<number, ReturnType<typeof setTimeout>>();

function clearPendingLensUpload(tabId: number): void {
  const timerId = pendingLensUploadTimers.get(tabId);
  if (timerId !== undefined) {
    clearTimeout(timerId);
    pendingLensUploadTimers.delete(tabId);
  }
  pendingLensUploads.delete(tabId);
}

function storePendingLensUpload(tabId: number, dataUrl: string): void {
  clearPendingLensUpload(tabId);
  pendingLensUploads.put(tabId, dataUrl);
  const timerId = setTimeout(() => {
    pendingLensUploadTimers.delete(tabId);
    pendingLensUploads.delete(tabId);
  }, LENS_UPLOAD_PENDING_TTL_MS);
  pendingLensUploadTimers.set(tabId, timerId);
}

function takePendingLensUpload(tabId: number): string | null {
  const timerId = pendingLensUploadTimers.get(tabId);
  if (timerId !== undefined) {
    clearTimeout(timerId);
    pendingLensUploadTimers.delete(tabId);
  }
  return pendingLensUploads.take(tabId);
}

const pendingLensReveals = new Map<number, LensTabRevealController>();

function revealLensTab(tabId: number, windowId: number | undefined): void {
  pendingLensReveals.delete(tabId);
  void chrome.tabs.update(tabId, { active: true }).catch(() => {
    // Tab may have been closed
  });
  if (typeof windowId === 'number') {
    void chrome.windows.update(windowId, { focused: true }).catch(() => {
      // Window may have been closed
    });
  }
}

function registerLensRevealController(
  tabId: number,
  windowId: number | undefined,
): void {
  pendingLensReveals.get(tabId)?.markClosed();
  const controller = new LensTabRevealController({
    tabId,
    windowId,
    onReveal: (revealedTabId, revealedWindowId) => {
      revealLensTab(revealedTabId, revealedWindowId);
    },
  });
  pendingLensReveals.set(tabId, controller);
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

// Open onboarding page once when extension is freshly installed,
// and revoke deprecated lens.google.com host permission on update.
chrome.runtime.onInstalled.addListener((details) => {
  if (shouldOpenOnboarding(details.reason)) {
    void chrome.tabs.create({
      url: chrome.runtime.getURL('onboarding.html'),
    });
  }
  if (details.reason === 'update') {
    void (async () => {
      try {
        await chrome.permissions.remove({
          origins: [LEGACY_GOOGLE_LENS_ORIGIN],
        });
      } catch {
        // Ignore errors if deprecated permission was not granted or cannot be removed
      }
    })();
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

const tabAttachStates = new Map<number, TabAttachState>();

chrome.tabs.onRemoved.addListener((tabId) => {
  clearPendingLensUpload(tabId);
  pendingLensReveals.get(tabId)?.markClosed();
  pendingLensReveals.delete(tabId);
  const existing = tabAttachStates.get(tabId);
  if (existing) {
    existing.closed = true;
    tabAttachStates.delete(tabId);
  }
});

/**
 * Monitors a newly created active tab for up to 20s, serializing injections
 * via { idle, injecting, done, failed } with >= 300ms cooldown after failures.
 */
  const monitorAndAutoAttachTab = (
    tabId: number,
    windowId: number | undefined,
    destination: AutoAttachSiteId,
    dataUrl: string,
    target: AttachTargetConfig,
    t0: number,
    timings: AttachStageTimings,
    initialTabStatus?: string,
    initialTabUrl?: string,
  ): void => {
  const elapsed = () => Date.now() - t0;
  const runId = `${tabId}-${Date.now()}`;
  const existing = tabAttachStates.get(tabId);
  if (existing && (existing.status === 'injecting' || existing.status === 'done')) {
    console.log(
      `[DrawSearch][attach] blocked duplicate: existing tab monitor is "${existing.status}" (tabId=${tabId})`,
    );
    return;
  }

  const state = createTabAttachState(
    tabId,
    runId,
    Date.now(),
    TAB_ATTACH_WINDOW_MS,
  );
  tabAttachStates.set(tabId, state);

  const sentDataUrlForDocs = new Set<string>();
  let currentWindowId = windowId;
  let cleanedUp = false;
  let sawFirstUpdate = false;
  let lastSeenUrl: string | undefined;
  let cooldownTimerId: ReturnType<typeof setTimeout> | null = null;

  const printSummaryOnce = (ok: boolean, finalResult?: AttachImageResult) => {
    timings.ok = ok;
    timings.totalMs = elapsed();
    if (finalResult) {
      timings.method = finalResult.method;
      if (typeof finalResult.composerFoundMs === 'number') {
        timings.composerFoundMs = finalResult.composerFoundMs;
      }
      if (typeof finalResult.successDetectedMs === 'number') {
        timings.successDetectedMs = finalResult.successDetectedMs;
      }
      if (finalResult.methodResults) {
        timings.methodResults = finalResult.methodResults;
      }
      if (finalResult.readyState) {
        timings.readyState = finalResult.readyState;
      }
    }
    console.log(formatAttachTimingSummary(timings));
  };

  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.tabs.onRemoved.removeListener(onRemoved);
    clearTimeout(timerId);
    if (cooldownTimerId !== null) {
      clearTimeout(cooldownTimerId);
      cooldownTimerId = null;
    }
  };

  const scheduleCooldownAttempt = (delayMs: number, reason: string) => {
    if (cooldownTimerId !== null || cleanedUp || state.status === 'done') {
      return;
    }
    console.log(
      `[DrawSearch][attach] tab=${tabId} scheduling retry after ${delayMs}ms cooldown (${reason}) +${elapsed()}ms`,
    );
    cooldownTimerId = setTimeout(() => {
      cooldownTimerId = null;
      if (cleanedUp || state.closed || state.status !== 'failed') {
        return;
      }
      if (!isWithinAttachWindow(state, Date.now())) {
        printSummaryOnce(false);
        cleanup();
        return;
      }
      const retryDecision = shouldTriggerOnTabUpdate(
        state,
        'complete',
        lastSeenUrl,
        target.originPattern,
        Date.now(),
        ATTACH_FAILURE_COOLDOWN_MS,
      );
      if (retryDecision.action === 'launch') {
        console.log(
          `[DrawSearch][attach] tab=${tabId} state failed -> injecting (attempt=${retryDecision.attempt}, reason=cooldown-${reason})`,
        );
        void runAttempt(
          retryDecision.attempt,
          `cooldown-${reason}`,
          lastSeenUrl,
        );
      } else {
        console.log(
          `[DrawSearch][attach] blocked duplicate: cooldown wakeup decision=${retryDecision.action}`,
        );
      }
    }, delayMs);
  };

  const runAttempt = async (
    attempt: number,
    triggerReason: string,
    targetUrl?: string,
  ): Promise<void> => {
    if (state.status === 'done') {
      console.log(
        `[DrawSearch][attach] blocked duplicate: tab=${tabId} already done (attempt=${attempt})`,
      );
      cleanup();
      return;
    }

    const startMs = elapsed();
    if (typeof timings.executeStartMs !== 'number') {
      timings.executeStartMs = startMs;
    }

    // Pass full dataUrl to executeScript only once per committed document URL
    const docKey = (targetUrl || 'initial').split('#')[0];
    const shouldTransferDataUrl =
      sentDataUrlForDocs.size === 0 || !sentDataUrlForDocs.has(docKey);
    const dataUrlArg = shouldTransferDataUrl ? dataUrl : '';
    if (shouldTransferDataUrl) {
      sentDataUrlForDocs.add(docKey);
    }

    console.log(
      `[DrawSearch][attach][t] executeScript start attempt=${attempt} +${startMs}ms`,
      {
        tabId,
        destination,
        triggerReason,
        transferredDataUrl: shouldTransferDataUrl,
      },
    );

    let ok = false;
    let finalResult: AttachImageResult | undefined;
    try {
      // Trigger tab activation / window focus without delaying script injection on commit
      void chrome.tabs.update(tabId, { active: true }).catch(() => {});
      if (typeof currentWindowId === 'number') {
        void chrome.windows
          .update(currentWindowId, { focused: true })
          .catch(() => {});
      }

      const extensionVersion = chrome.runtime.getManifest().version;
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        injectImmediately: true,
        func: attachImageToPage,
        args: [
          destination,
          dataUrlArg,
          target,
          attempt,
          t0,
          extensionVersion,
          timings.tabCreatedMs,
        ],
      });
      finalResult = results?.[0]?.result as AttachImageResult | undefined;
      const endMs = elapsed();
      timings.executeEndMs = endMs;
      const firstInjectionMs =
        typeof finalResult?.firstInjectionMs === 'number'
          ? finalResult.firstInjectionMs
          : startMs;
      const tabToInjectionGapMs =
        typeof timings.tabCreatedMs === 'number'
          ? Math.round(firstInjectionMs - timings.tabCreatedMs)
          : null;
      console.log(
        `[DrawSearch][attach][t] tabCreated->firstInjection=${tabToInjectionGapMs !== null ? `${tabToInjectionGapMs}ms` : 'unknown'}`,
        {
          tabId,
          attempt,
          tabCreatedMs: timings.tabCreatedMs ?? null,
          executeStartMs: startMs,
          firstInjectionMs,
        },
      );
      console.log(
        `[DrawSearch][attach][t] executeScript end attempt=${attempt} +${endMs}ms`,
        {
          tabId,
          result: finalResult ?? null,
        },
      );
      ok = Boolean(finalResult?.ok);
    } catch (err) {
      const endMs = elapsed();
      timings.executeEndMs = endMs;
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.log(
        `[DrawSearch][attach][t] executeScript error attempt=${attempt} +${endMs}ms`,
        {
          tabId,
          error: errorMsg,
        },
      );
      ok = false;
    }

    const prevStatus = state.status;
    const decision = handleAttemptSettled(
      state,
      ok,
      Date.now(),
      lastSeenUrl,
      ATTACH_FAILURE_COOLDOWN_MS,
    );
    console.log(
      `[DrawSearch][attach] tab=${tabId} state ${prevStatus} -> ${state.status} (ok=${ok}, decision=${decision.action}) +${elapsed()}ms`,
    );

    if (decision.action === 'done') {
      printSummaryOnce(true, finalResult);
      cleanup();
      return;
    }

    if (decision.action === 'give-up') {
      console.log(
        `[DrawSearch][attach][t] giving up +${elapsed()}ms (${decision.reason})`,
        { tabId },
      );
      printSummaryOnce(false, finalResult);
      cleanup();
      return;
    }

    if (decision.action === 'schedule-retry') {
      scheduleCooldownAttempt(decision.delayMs, decision.reason);
    }
  };

  const evaluateUpdate = (
    status: string | undefined,
    committedUrl: string | undefined,
  ) => {
    if (committedUrl) {
      lastSeenUrl = committedUrl;
    }

    if (state.status === 'done') {
      console.log(
        `[DrawSearch][attach] blocked duplicate: tab=${tabId} is done, removing listener`,
      );
      cleanup();
      return;
    }

    const prevStatus = state.status;
    const decision = shouldTriggerOnTabUpdate(
      state,
      status,
      committedUrl,
      target.originPattern,
      Date.now(),
      ATTACH_FAILURE_COOLDOWN_MS,
    );

    if (decision.action === 'launch') {
      console.log(
        `[DrawSearch][attach] tab=${tabId} state ${prevStatus} -> ${state.status} (attempt=${decision.attempt}, trigger=${decision.triggerReason})`,
      );
      void runAttempt(decision.attempt, decision.triggerReason, committedUrl);
    } else if (decision.action === 'queue') {
      console.log(
        `[DrawSearch][attach] blocked duplicate: tab=${tabId} already injecting (${decision.triggerReason}) +${elapsed()}ms`,
      );
    } else if (decision.action === 'wait-cooldown') {
      console.log(
        `[DrawSearch][attach] blocked duplicate: failure cooldown ${decision.remainingMs}ms remaining (${decision.triggerReason}) +${elapsed()}ms`,
      );
      scheduleCooldownAttempt(decision.remainingMs + 5, decision.triggerReason);
    } else if (
      decision.reason.startsWith('blocked duplicate:') ||
      decision.reason === 'tab-closed' ||
      decision.reason === 'window-expired'
    ) {
      if (decision.reason.startsWith('blocked duplicate:')) {
        console.log(`[DrawSearch][attach] ${decision.reason} (tabId=${tabId})`);
      }
      cleanup();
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
    if (typeof tab?.windowId === 'number') {
      currentWindowId = tab.windowId;
    }
    const nowElapsed = elapsed();
    const committedUrl = changeInfo.url ?? tab?.url;

    if (!sawFirstUpdate) {
      sawFirstUpdate = true;
      timings.firstUpdateMs = nowElapsed;
      timings.firstUpdateStatus = changeInfo.status ?? tab?.status;
      console.log(
        `[DrawSearch][attach][t] first tabs.onUpdated +${nowElapsed}ms`,
        {
          tabId,
          status: changeInfo.status ?? null,
          url: committedUrl ?? null,
        },
      );
    } else if (changeInfo.status === 'complete') {
      if (typeof timings.firstCompleteMs !== 'number') {
        timings.firstCompleteMs = nowElapsed;
      }
      console.log(
        `[DrawSearch][attach][t] tabs.onUpdated complete +${nowElapsed}ms`,
        {
          tabId,
          url: committedUrl ?? null,
        },
      );
    } else {
      console.log(
        `[DrawSearch][attach][t] tabs.onUpdated +${nowElapsed}ms`,
        {
          tabId,
          status: changeInfo.status ?? null,
          url: committedUrl ?? null,
        },
      );
    }

    evaluateUpdate(changeInfo.status ?? tab?.status, committedUrl);
  };

  const onRemoved = (removedTabId: number) => {
    if (removedTabId !== tabId) {
      return;
    }
    state.closed = true;
    console.log(
      `[DrawSearch][attach][t] tab closed +${elapsed()}ms`,
      { tabId },
    );
    printSummaryOnce(false);
    cleanup();
  };

  const timerId = setTimeout(() => {
    console.log(
      `[DrawSearch][attach][t] 20s window expired +${elapsed()}ms`,
      {
        tabId,
        attemptCount: state.attemptCount,
        status: state.status,
      },
    );
    if (state.status !== 'injecting') {
      printSummaryOnce(state.status === 'done');
      cleanup();
    } else {
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }
  }, TAB_ATTACH_WINDOW_MS);

  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);

  if (initialTabUrl || initialTabStatus === 'complete') {
    evaluateUpdate(initialTabStatus, initialTabUrl);
  } else {
    void chrome.tabs
      .get(tabId)
      .then((tab) => {
        if (tab?.url || tab?.status === 'complete') {
          console.log(
            `[DrawSearch][attach][t] initial tab state +${elapsed()}ms`,
            {
              tabId,
              status: tab?.status ?? null,
              url: tab?.url ?? null,
            },
          );
          evaluateUpdate(tab?.status, tab?.url);
        }
      })
      .catch((err) => {
        console.log(
          `[DrawSearch][attach][t] initial tabs.get failed +${elapsed()}ms`,
          {
            tabId,
            error: err instanceof Error ? err.message : String(err),
          },
        );
      });
  }
}

// FR-OCR-1, NFR-PR-1, FR-SRC-1, FR-AI-1: Relay OCR requests and open destination tabs
chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    sender,
    sendResponse: (
      response:
        | OcrMessageResponse
        | OpenTabResponse
        | ImageDestinationResponse
        | LensUploadReadyResponse
        | LensUploadSubmittingResponse,
    ) => void,
  ) => {
    if (!('target' in message) || message.target !== 'background') {
      return false;
    }

    if (message.type === 'DRAWSEARCH_LENS_UPLOAD_READY') {
      const senderTabId = sender.tab?.id;
      if (typeof senderTabId !== 'number') {
        sendResponse({ ok: false, error: 'Missing tab ID for upload.' });
        return false;
      }
      pendingLensReveals.get(senderTabId)?.markReady();
      const dataUrl = takePendingLensUpload(senderTabId);
      if (!dataUrl) {
        sendResponse({
          ok: false,
          error: 'No pending image available or upload expired.',
        });
        return false;
      }
      sendResponse({ ok: true, dataUrl });
      return false;
    }

    if (message.type === 'DRAWSEARCH_LENS_UPLOAD_SUBMITTING') {
      const senderTabId = sender.tab?.id;
      if (typeof senderTabId === 'number') {
        pendingLensReveals.get(senderTabId)?.markSubmitting();
      }
      sendResponse({ ok: true });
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
            psm: message.psm,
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
          if (message.requireHttps) {
            if (
              parsed.protocol !== 'https:' ||
              parsed.username.length > 0 ||
              parsed.password.length > 0
            ) {
              throw new Error(
                `Refusing non-HTTPS destination URL: ${parsed.protocol}`,
              );
            }
          } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            throw new Error(`Refusing non-HTTP(S) destination URL: ${parsed.protocol}`);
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
        const t0 =
          typeof message.clickAtMs === 'number'
            ? message.clickAtMs
            : Date.now();
        const elapsed = () => Date.now() - t0;

        try {
          console.log(
            `[DrawSearch][attach][t] click received +${elapsed()}ms`,
            {
              destination: message.destination,
              clipboardMs: message.clipboardMs ?? null,
            },
          );

          const autoAttachDest = isAutoAttachSite(message.destination)
            ? message.destination
            : null;
          const target = autoAttachDest ? getAttachTarget(autoAttachDest) : null;

          let hasOriginPermission = false;
          let hasClipboardReadPermission = false;
          if (target) {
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
          }

          const plan = planImageDestinationAction(
            message.destination,
            hasOriginPermission,
            hasClipboardReadPermission,
          );

          const targetUrl = plan.openExtensionUploadPage
            ? chrome.runtime.getURL('lens-upload.html')
            : buildAiImageDestinationLink(
                autoAttachDest!,
                message.question,
              ).url;

          if (!plan.openExtensionUploadPage) {
            const parsed = new URL(targetUrl);
            if (parsed.protocol !== 'https:') {
              throw new Error(
                `Refusing non-HTTPS destination URL: ${parsed.protocol}`,
              );
            }
          }

          console.log(
            `[DrawSearch][attach][t] permission check +${elapsed()}ms`,
            {
              destination: message.destination,
              origin: plan.originPattern,
              hasOriginPermission,
              hasClipboardReadPermission,
              runAutoAttach: plan.runAutoAttach,
              openExtensionUploadPage: plan.openExtensionUploadPage,
            },
          );

          const createProps: chrome.tabs.CreateProperties = {
            url: targetUrl,
            active: !plan.openExtensionUploadPage,
          };
          if (plan.openExtensionUploadPage) {
            if (typeof sender.tab?.id === 'number') {
              createProps.openerTabId = sender.tab.id;
            }
            if (typeof sender.tab?.index === 'number') {
              createProps.index = sender.tab.index + 1;
            }
            if (typeof sender.tab?.windowId === 'number') {
              createProps.windowId = sender.tab.windowId;
            }
          }

          const createdTab = await chrome.tabs.create(createProps);
          const tabId = createdTab?.id;
          const tabCreatedMs = elapsed();

          console.log(
            `[DrawSearch][attach][t] tab created +${tabCreatedMs}ms`,
            {
              tabId: tabId ?? null,
              destination: message.destination,
              targetUrl,
              active: createProps.active,
            },
          );

          if (plan.openExtensionUploadPage) {
            if (typeof tabId === 'number') {
              storePendingLensUpload(tabId, message.dataUrl);
              registerLensRevealController(
                tabId,
                createdTab.windowId ?? sender.tab?.windowId,
              );
            }
            sendResponse({
              ok: true,
              autoAttachAttempted: false,
              openExtensionUploadPage: true,
            });
            return;
          }

          if (!plan.runAutoAttach || !autoAttachDest || !target || typeof tabId !== 'number') {
            sendResponse({
              ok: true,
              autoAttachAttempted: false,
              openExtensionUploadPage: false,
            });
            return;
          }

          const timings: AttachStageTimings = {
            destination: autoAttachDest,
            ok: false,
            clipboardMs: message.clipboardMs,
            tabCreatedMs,
            totalMs: tabCreatedMs,
          };

          sendResponse({
            ok: true,
            autoAttachAttempted: true,
            openExtensionUploadPage: false,
          });
          monitorAndAutoAttachTab(
            tabId,
            createdTab.windowId,
            autoAttachDest,
            message.dataUrl,
            target,
            t0,
            timings,
            createdTab.status,
            createdTab.url,
          );
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          console.error(
            `[DrawSearch][attach][t] destination flow error +${elapsed()}ms`,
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
