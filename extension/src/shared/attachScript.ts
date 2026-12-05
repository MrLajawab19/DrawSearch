/**
 * Self-contained page injection script for fast, optional image auto-attach.
 * IMPORTANT: attachImageToPage is serialized via chrome.scripting.executeScript({ func }),
 * so it MUST NOT reference any imported runtime values or outer module variables.
 * It NEVER reads clipboard contents via navigator.clipboard.read* and NEVER reads
 * page text, values, cookies, or storage.
 */

import type { AttachTargetConfig } from './attachTargets';
import type { ActionDestinationId } from './destinations';

export interface MethodTimingEntry {
  method: string;
  startMs: number;
  endMs: number;
  ok: boolean;
}

export interface AttachImageResult {
  ok: boolean;
  method: 'execCommand-paste' | 'file-input' | 'simulated-paste' | 'drop' | 'none';
  reason?: string;
  composerFoundMs?: number;
  successDetectedMs?: number;
  methodResults?: MethodTimingEntry[];
}

export async function attachImageToPage(
  destination: ActionDestinationId,
  dataUrl: string,
  siteConfigArg?: AttachTargetConfig,
  attemptNumber = 1,
  clickAtMs?: number,
): Promise<AttachImageResult> {
  const t0 = typeof clickAtMs === 'number' ? clickAtMs : Date.now();
  const elapsed = () => Date.now() - t0;
  const tlog = (stage: string, extra?: Record<string, unknown>) => {
    if (extra) {
      console.log(
        `[DrawSearch][attach][t] attempt=${attemptNumber} ${stage} +${elapsed()}ms`,
        extra,
      );
    } else {
      console.log(
        `[DrawSearch][attach][t] attempt=${attemptNumber} ${stage} +${elapsed()}ms`,
      );
    }
  };

  // Window-level per-tab guard + single-transfer dataUrl cache inside page
  const globalWindow = window as unknown as {
    __drawsearchImageAttached?: boolean;
    __drawsearchPendingDataUrl?: string;
  };
  if (globalWindow.__drawsearchImageAttached) {
    tlog('window-guard already attached');
    return { ok: true, method: 'none', reason: 'Already attached in page' };
  }

  const resolvedDataUrl = dataUrl || globalWindow.__drawsearchPendingDataUrl || '';
  if (dataUrl) {
    globalWindow.__drawsearchPendingDataUrl = dataUrl;
  }

  const markAttachedInPage = () => {
    globalWindow.__drawsearchImageAttached = true;
    delete globalWindow.__drawsearchPendingDataUrl;
  };

  const showToast = (message: string, isSuccess: boolean): void => {
    try {
      const existingHost = document.getElementById(
        'drawsearch-attach-toast-host',
      );
      if (existingHost) {
        existingHost.remove();
      }

      const host = document.createElement('div');
      host.id = 'drawsearch-attach-toast-host';
      const shadow = host.attachShadow({ mode: 'open' });

      const style = document.createElement('style');
      style.textContent = `
        .toast {
          position: fixed;
          right: 20px;
          bottom: 20px;
          z-index: 2147483647;
          background: rgba(15, 23, 42, 0.95);
          color: #f8fafc;
          border: 1px solid ${isSuccess ? 'rgba(34, 197, 94, 0.6)' : 'rgba(245, 158, 11, 0.55)'};
          border-radius: 10px;
          padding: 10px 14px;
          max-width: 380px;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          font-size: 13px;
          font-weight: 600;
          line-height: 1.4;
          box-shadow: 0 10px 30px rgba(0, 0, 0, 0.35);
          pointer-events: none;
        }
      `;
      const pill = document.createElement('div');
      pill.className = 'toast';
      pill.setAttribute('role', 'status');
      pill.textContent = message;

      shadow.appendChild(style);
      shadow.appendChild(pill);
      (document.body || document.documentElement).appendChild(host);

      window.setTimeout(() => {
        host.remove();
      }, 4500);
    } catch {
      // Ignore UI toast failures
    }
  };

  const defaultConfigs: Record<ActionDestinationId, AttachTargetConfig> = {
    chatgpt: {
      id: 'chatgpt',
      label: 'ChatGPT',
      originPattern: 'https://chatgpt.com/*',
      composerSelectors: ['#prompt-textarea', 'form div[contenteditable="true"]'],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: [
        'form img',
        '[data-testid*="attachment"]',
        '[data-testid*="file"]',
        'div[role="progressbar"]',
      ],
      waitTimeoutMs: 15000,
      detectTimeoutMs: 1200,
    },
    claude: {
      id: 'claude',
      label: 'Claude',
      originPattern: 'https://claude.ai/*',
      composerSelectors: [
        'div.ProseMirror[contenteditable="true"]',
        'div[contenteditable="true"]',
      ],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: [
        'fieldset img',
        'form img',
        '[data-testid*="file-thumbnail"]',
        '[data-testid*="attachment"]',
      ],
      waitTimeoutMs: 15000,
      detectTimeoutMs: 1200,
    },
    google: {
      id: 'google',
      label: 'Google Lens',
      originPattern: 'https://lens.google.com/*',
      composerSelectors: ['[role="textbox"]', 'textarea', 'body'],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: ['img[src^="blob:"]', 'img[src^="data:"]'],
      waitTimeoutMs: 15000,
      detectTimeoutMs: 1200,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  if (!config) {
    const reason = 'unsupported destination';
    tlog('failed', { reason });
    showToast(
      `Auto-attach failed: ${reason}. Image copied. Press Ctrl+V.`,
      false,
    );
    return { ok: false, method: 'none', reason };
  }

  const detectLimitMs = Math.min(config.detectTimeoutMs || 1200, 1200);
  const methodResults: MethodTimingEntry[] = [];

  const failAndToast = (
    reason: string,
    composerFoundMs?: number,
  ): AttachImageResult => {
    tlog('failed overall', { reason, methodResults });
    showToast(
      `Auto-attach failed: ${reason}. Image copied. Press Ctrl+V.`,
      false,
    );
    return {
      ok: false,
      method: 'none',
      reason,
      composerFoundMs,
      methodResults,
    };
  };

  const buildFileFromDataUrl = (): File | null => {
    if (!resolvedDataUrl) {
      return null;
    }
    const commaIdx = resolvedDataUrl.indexOf(',');
    if (!resolvedDataUrl.startsWith('data:') || commaIdx === -1) {
      return null;
    }
    const header = resolvedDataUrl.slice(5, commaIdx);
    const base64 = resolvedDataUrl.slice(commaIdx + 1);
    const mimeType = header.split(';')[0] || 'image/png';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], 'drawsearch-selection.png', { type: mimeType });
  };

  const isVisibleEnabledFocusable = (el: Element): boolean => {
    if (
      el instanceof HTMLInputElement &&
      el.type.toLowerCase() === 'file'
    ) {
      return false;
    }

    if (
      (el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLButtonElement) &&
      el.disabled
    ) {
      return false;
    }

    if (
      el.getAttribute('aria-disabled') === 'true' ||
      el.hasAttribute('disabled') ||
      el.hasAttribute('readonly')
    ) {
      return false;
    }

    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.opacity === '0'
    ) {
      return false;
    }

    if (el === document.body) {
      return true;
    }

    if (!(el instanceof HTMLElement)) {
      return false;
    }

    const isFocusable =
      el.isContentEditable ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'INPUT' ||
      el.tabIndex >= 0;
    if (!isFocusable) {
      return false;
    }

    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0;
  };

  const findVisibleComposer = (): { el: Element; selector: string } | null => {
    for (const sel of config.composerSelectors) {
      const matches = document.querySelectorAll(sel);
      for (const match of matches) {
        if (isVisibleEnabledFocusable(match)) {
          return { el: match, selector: sel };
        }
      }
    }
    return null;
  };

  const findAnyFileInput = (): HTMLInputElement | null => {
    for (const sel of config.fileInputSelectors) {
      const el = document.querySelector(sel);
      if (el instanceof HTMLInputElement && !el.disabled) {
        return el;
      }
    }
    return null;
  };

  // Wait via MutationObserver on documentElement + 100ms fallback timer
  const waitForComposer = (
    timeoutMs: number,
  ): Promise<{ composer: Element | null; selector: string | null }> => {
    const immediate = findVisibleComposer();
    if (immediate) {
      return Promise.resolve({
        composer: immediate.el,
        selector: immediate.selector,
      });
    }

    return new Promise((resolve) => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollId: number | null = null;
      let timerId: number | null = null;

      const finish = (
        composer: Element | null,
        selector: string | null,
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        observer?.disconnect();
        if (pollId !== null) {
          window.clearInterval(pollId);
        }
        if (timerId !== null) {
          window.clearTimeout(timerId);
        }
        resolve({ composer, selector });
      };

      const check = () => {
        const hit = findVisibleComposer();
        if (hit) {
          finish(hit.el, hit.selector);
        }
      };

      const root = document.documentElement || document.body;
      if (root && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(check);
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      }
      pollId = window.setInterval(check, 100);
      timerId = window.setTimeout(() => finish(null, null), timeoutMs);
    });
  };

  const resolveAttachmentContainer = (composer: Element | null): Element => {
    if (!composer || composer === document.body) {
      return document.body || document.documentElement;
    }
    return (
      composer.closest(
        'form, fieldset, [data-testid*="composer"], [role="dialog"]',
      ) ||
      composer.parentElement?.parentElement ||
      composer.parentElement ||
      document.body ||
      document.documentElement
    );
  };

  const countSelectors = Array.from(
    new Set<string>([
      'img',
      'canvas',
      'video',
      'img[src^="blob:"]',
      'img[src^="data:"]',
      ...config.attachmentSelectors,
    ]),
  );

  const countAttachmentsInContainer = (container: Element): number => {
    let total = 0;
    for (const sel of countSelectors) {
      total += container.querySelectorAll(sel).length;
    }
    return total;
  };

  const waitForAttachmentIncrease = (
    container: Element,
    baselineCount: number,
    timeoutMs: number,
  ): Promise<boolean> => {
    if (countAttachmentsInContainer(container) > baselineCount) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let timerId: number | null = null;

      const finish = (detected: boolean) => {
        if (settled) {
          return;
        }
        settled = true;
        observer?.disconnect();
        if (timerId !== null) {
          window.clearTimeout(timerId);
        }
        resolve(detected);
      };

      const check = () => {
        if (countAttachmentsInContainer(container) > baselineCount) {
          finish(true);
        }
      };

      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(check);
        observer.observe(container, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      }
      timerId = window.setTimeout(() => finish(false), timeoutMs);
    });
  };

  const focusAndPlaceCaret = (el: Element): void => {
    if (el instanceof HTMLElement) {
      el.focus();
    }
    if (el instanceof HTMLElement && el.isContentEditable) {
      try {
        const selection = window.getSelection();
        if (selection) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } catch {
        // Ignore caret placement failure
      }
    }
  };

  const { composer, selector } = await waitForComposer(config.waitTimeoutMs);
  const composerFoundMs = composer ? elapsed() : undefined;
  const initialFileInput = findAnyFileInput();

  if (composer) {
    tlog('composer found', { selector });
  } else {
    tlog('composer wait timed out', {
      hasFileInput: initialFileInput !== null,
    });
  }

  if (!composer && !initialFileInput) {
    return failAndToast('composer not found within 15s');
  }

  const container = resolveAttachmentContainer(composer);
  const failures: string[] = [];

  const succeed = (
    method: AttachImageResult['method'],
    beforeCount: number,
  ): AttachImageResult => {
    const detectedAt = elapsed();
    markAttachedInPage();
    tlog('success detected', {
      method,
      afterCount: countAttachmentsInContainer(container),
      beforeCount,
    });
    showToast('DrawSearch: image attached', true);
    return {
      ok: true,
      method,
      composerFoundMs,
      successDetectedMs: detectedAt,
      methodResults,
    };
  };

  // Lazy File construction only needed if Method 1 fails
  let cachedFile: File | null | undefined;
  const getFile = (): File | null => {
    if (cachedFile === undefined) {
      cachedFile = buildFileFromDataUrl();
    }
    return cachedFile;
  };

  const buildDataTransfer = (): DataTransfer | null => {
    const f = getFile();
    if (!f) {
      return null;
    }
    const dt = new DataTransfer();
    dt.items.add(f);
    return dt;
  };

  // Track any late detection from the preceding method before starting the next method
  let lastAttemptedMethod: AttachImageResult['method'] | null = null;
  let lastAttemptedBaseline = countAttachmentsInContainer(container);

  const recheckPreviousMethod = (): AttachImageResult | null => {
    if (!lastAttemptedMethod) {
      return null;
    }
    const currentCount = countAttachmentsInContainer(container);
    if (currentCount > lastAttemptedBaseline) {
      tlog('previous method confirmed on pre-next-method recheck', {
        method: lastAttemptedMethod,
        beforeCount: lastAttemptedBaseline,
        currentCount,
      });
      return succeed(lastAttemptedMethod, lastAttemptedBaseline);
    }
    return null;
  };

  // Method 1 (trusted first): document.execCommand('paste') using optional clipboardRead
  if (composer && !globalWindow.__drawsearchImageAttached) {
    const mStart = elapsed();
    const beforeCount = countAttachmentsInContainer(container);
    lastAttemptedMethod = 'execCommand-paste';
    lastAttemptedBaseline = beforeCount;
    tlog('method start: execCommand-paste', { beforeCount });
    let attached = false;
    try {
      focusAndPlaceCaret(composer);
      const execOk = document.execCommand('paste');
      attached = await waitForAttachmentIncrease(
        container,
        beforeCount,
        detectLimitMs,
      );
      const mEnd = elapsed();
      methodResults.push({
        method: 'execCommand-paste',
        startMs: mStart,
        endMs: mEnd,
        ok: attached,
      });
      tlog('method end: execCommand-paste', {
        ok: attached,
        execOk,
        durationMs: mEnd - mStart,
      });
      if (attached) {
        return succeed('execCommand-paste', beforeCount);
      }
      failures.push(
        execOk
          ? 'execCommand-paste: no new attachment within 1200ms'
          : 'execCommand("paste") returned false',
      );
    } catch (err) {
      const mEnd = elapsed();
      const msg = err instanceof Error ? err.message : String(err);
      methodResults.push({
        method: 'execCommand-paste',
        startMs: mStart,
        endMs: mEnd,
        ok: false,
      });
      failures.push(`execCommand-paste: ${msg}`);
      tlog('method end: execCommand-paste threw', { error: msg });
    }
  }

  const lateAfterM1 = recheckPreviousMethod();
  if (lateAfterM1) return lateAfterM1;

  // Method 2: <input type="file"> with DataTransfer
  const fileInputEl = findAnyFileInput();
  if (fileInputEl && !globalWindow.__drawsearchImageAttached) {
    const dt = buildDataTransfer();
    if (dt) {
      const mStart = elapsed();
      const beforeCount = countAttachmentsInContainer(container);
      lastAttemptedMethod = 'file-input';
      lastAttemptedBaseline = beforeCount;
      tlog('method start: file-input', { beforeCount });
      try {
        fileInputEl.files = dt.files;
        fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
        fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));
        const attached = await waitForAttachmentIncrease(
          container,
          beforeCount,
          detectLimitMs,
        );
        const mEnd = elapsed();
        methodResults.push({
          method: 'file-input',
          startMs: mStart,
          endMs: mEnd,
          ok: attached,
        });
        tlog('method end: file-input', {
          ok: attached,
          durationMs: mEnd - mStart,
        });
        if (attached) {
          return succeed('file-input', beforeCount);
        }
        failures.push('file-input: no new attachment within 1200ms');
      } catch (err) {
        const mEnd = elapsed();
        const msg = err instanceof Error ? err.message : String(err);
        methodResults.push({
          method: 'file-input',
          startMs: mStart,
          endMs: mEnd,
          ok: false,
        });
        failures.push(`file-input: ${msg}`);
        tlog('method end: file-input threw', { error: msg });
      }
    }
  }

  const lateAfterM2 = recheckPreviousMethod();
  if (lateAfterM2) return lateAfterM2;

  // Method 3: simulated bubbling cancelable ClipboardEvent("paste")
  if (composer && !globalWindow.__drawsearchImageAttached) {
    const dt = buildDataTransfer();
    if (dt) {
      const mStart = elapsed();
      const beforeCount = countAttachmentsInContainer(container);
      lastAttemptedMethod = 'simulated-paste';
      lastAttemptedBaseline = beforeCount;
      tlog('method start: simulated-paste', { beforeCount });
      try {
        focusAndPlaceCaret(composer);
        let pasteEvent: ClipboardEvent;
        try {
          pasteEvent = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
        } catch {
          pasteEvent = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
          });
          Object.defineProperty(pasteEvent, 'clipboardData', { value: dt });
        }
        composer.dispatchEvent(pasteEvent);

        const attached = await waitForAttachmentIncrease(
          container,
          beforeCount,
          detectLimitMs,
        );
        const mEnd = elapsed();
        methodResults.push({
          method: 'simulated-paste',
          startMs: mStart,
          endMs: mEnd,
          ok: attached,
        });
        tlog('method end: simulated-paste', {
          ok: attached,
          durationMs: mEnd - mStart,
        });
        if (attached) {
          return succeed('simulated-paste', beforeCount);
        }
        failures.push('simulated-paste: no new attachment within 1200ms');
      } catch (err) {
        const mEnd = elapsed();
        const msg = err instanceof Error ? err.message : String(err);
        methodResults.push({
          method: 'simulated-paste',
          startMs: mStart,
          endMs: mEnd,
          ok: false,
        });
        failures.push(`simulated-paste: ${msg}`);
        tlog('method end: simulated-paste threw', { error: msg });
      }
    }
  }

  const lateAfterM3 = recheckPreviousMethod();
  if (lateAfterM3) return lateAfterM3;

  // Method 4: dragenter, dragover, drop events on composer or enclosing form
  if (composer && !globalWindow.__drawsearchImageAttached) {
    const dt = buildDataTransfer();
    if (dt) {
      const mStart = elapsed();
      const beforeCount = countAttachmentsInContainer(container);
      lastAttemptedMethod = 'drop';
      lastAttemptedBaseline = beforeCount;
      const dropTarget = composer.closest?.('form') || composer;
      tlog('method start: drop', { beforeCount, dropTag: dropTarget.tagName });
      try {
        for (const evtType of ['dragenter', 'dragover', 'drop'] as const) {
          let dragEvent: DragEvent;
          try {
            dragEvent = new DragEvent(evtType, {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
            });
          } catch {
            dragEvent = new DragEvent(evtType, {
              bubbles: true,
              cancelable: true,
            });
            Object.defineProperty(dragEvent, 'dataTransfer', { value: dt });
          }
          dropTarget.dispatchEvent(dragEvent);
        }

        const attached = await waitForAttachmentIncrease(
          container,
          beforeCount,
          detectLimitMs,
        );
        const mEnd = elapsed();
        methodResults.push({
          method: 'drop',
          startMs: mStart,
          endMs: mEnd,
          ok: attached,
        });
        tlog('method end: drop', {
          ok: attached,
          durationMs: mEnd - mStart,
        });
        if (attached) {
          return succeed('drop', beforeCount);
        }
        failures.push('drop: no new attachment within 1200ms');
      } catch (err) {
        const mEnd = elapsed();
        const msg = err instanceof Error ? err.message : String(err);
        methodResults.push({
          method: 'drop',
          startMs: mStart,
          endMs: mEnd,
          ok: false,
        });
        failures.push(`drop: ${msg}`);
        tlog('method end: drop threw', { error: msg });
      }
    }
  }

  const lateAfterM4 = recheckPreviousMethod();
  if (lateAfterM4) return lateAfterM4;

  const shortReason = failures[0] || 'all attach methods unconfirmed';
  return failAndToast(shortReason, composerFoundMs);
}
