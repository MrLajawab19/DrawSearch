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
  method:
    | 'focused-paste'
    | 'execCommand-paste'
    | 'file-input'
    | 'simulated-paste'
    | 'drop'
    | 'largest-editable'
    | 'none';
  reason?: string;
  composerFoundMs?: number;
  successDetectedMs?: number;
  attempts?: number;
  hasFocus?: boolean;
  activeElementTag?: string | null;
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
    const base = `[DrawSearch][attach][t] attempt=${attemptNumber} ${stage} +${elapsed()}ms`;
    if (extra) {
      console.log(base, extra);
    } else {
      console.log(base);
    }
  };

  // Window-level per-tab guard + single-transfer dataUrl cache inside page
  const globalWindow = window as unknown as {
    __drawsearchImageAttached?: boolean;
    __drawsearchPendingDataUrl?: string;
  };
  if (globalWindow.__drawsearchImageAttached) {
    tlog('window-guard already attached');
    return {
      ok: true,
      method: 'none',
      reason: 'Already attached in page',
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
    };
  }

  const resolvedDataUrl =
    dataUrl || globalWindow.__drawsearchPendingDataUrl || '';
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
          background: rgba(15, 23, 42, 0.96);
          color: #f8fafc;
          border: 1px solid ${isSuccess ? 'rgba(34, 197, 94, 0.65)' : 'rgba(245, 158, 11, 0.6)'};
          border-radius: 10px;
          padding: 10px 14px;
          max-width: 440px;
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
      }, 5000);
    } catch {
      // Ignore UI toast failures
    }
  };

  tlog('injected', {
    hasFocus: document.hasFocus(),
    activeElementTag: document.activeElement?.tagName ?? null,
  });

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
      waitTimeoutMs: 4000,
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
      waitTimeoutMs: 4000,
      detectTimeoutMs: 1200,
    },
    google: {
      id: 'google',
      label: 'Google Lens',
      originPattern: 'https://lens.google.com/*',
      composerSelectors: ['[role="textbox"]', 'textarea', 'body'],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: ['img[src^="blob:"]', 'img[src^="data:"]'],
      waitTimeoutMs: 4000,
      detectTimeoutMs: 1200,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  if (!config) {
    const hasFocusNow = document.hasFocus();
    const reason = hasFocusNow
      ? 'unsupported destination'
      : 'document did not have focus (hasFocus=false); unsupported destination';
    showToast(
      `Auto-attach failed: ${reason}. Image copied. Press Ctrl+V. [composer none, attempts 0, hasFocus ${hasFocusNow}]`,
      false,
    );
    return {
      ok: false,
      method: 'none',
      reason,
      attempts: 0,
      hasFocus: hasFocusNow,
    };
  }

  const composerWaitCapMs = Math.min(config.waitTimeoutMs || 4000, 4000);
  const focusedPasteLimitMs = 900;
  const fallbackDetectLimitMs = Math.min(config.detectTimeoutMs || 1200, 1200);
  const maxFocusedRetries = 3;

  const methodResults: MethodTimingEntry[] = [];
  let totalMethodAttempts = 0;
  let pageReadyMs: number | undefined;

  const failAndToast = (baseReason: string): AttachImageResult => {
    const hasFocusNow = document.hasFocus();
    const fullReason = hasFocusNow
      ? baseReason
      : baseReason
        ? `document did not have focus (hasFocus=false); ${baseReason}`
        : 'document did not have focus (hasFocus=false)';
    const composerText =
      typeof pageReadyMs === 'number'
        ? `${Math.round(pageReadyMs)} ms`
        : 'none';
    tlog('failed overall', {
      reason: fullReason,
      composerMs: pageReadyMs ?? null,
      attempts: totalMethodAttempts,
      hasFocus: hasFocusNow,
      methodResults,
    });
    showToast(
      `Auto-attach failed: ${fullReason}. Image copied. Press Ctrl+V. [composer ${composerText}, attempts ${totalMethodAttempts}, hasFocus ${hasFocusNow}]`,
      false,
    );
    return {
      ok: false,
      method: 'none',
      reason: fullReason,
      composerFoundMs: pageReadyMs,
      attempts: totalMethodAttempts,
      hasFocus: hasFocusNow,
      activeElementTag: document.activeElement?.tagName ?? null,
      methodResults,
    };
  };

  const isVisibleAndEnabled = (el: Element): boolean => {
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

    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0;
  };

  const isEditableElement = (el: Element | null): el is HTMLElement => {
    if (!el || !(el instanceof HTMLElement)) {
      return false;
    }
    if (el === document.body) {
      return false;
    }
    if (el.tagName === 'INPUT') {
      const inputEl = el as HTMLInputElement;
      if (inputEl.type.toLowerCase() === 'file') {
        return false;
      }
      return isVisibleAndEnabled(el);
    }
    if (el.tagName === 'TEXTAREA') {
      return isVisibleAndEnabled(el);
    }
    if (el.isContentEditable) {
      return isVisibleAndEnabled(el);
    }
    return false;
  };

  const isVisibleFocusableComposer = (el: Element): boolean => {
    if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'file') {
      return false;
    }
    if (el === document.body) {
      return false;
    }
    if (!isVisibleAndEnabled(el) || !(el instanceof HTMLElement)) {
      return false;
    }
    return (
      el.isContentEditable ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'INPUT' ||
      el.tabIndex >= 0
    );
  };

  const findVisibleComposerBySelector = (): {
    el: HTMLElement;
    selector: string;
  } | null => {
    for (const sel of config.composerSelectors) {
      if (sel === 'body') {
        continue;
      }
      const matches = document.querySelectorAll(sel);
      for (const match of matches) {
        if (isVisibleFocusableComposer(match)) {
          return { el: match as HTMLElement, selector: sel };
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

  const findLargestVisibleEditableElement = (): HTMLElement | null => {
    const candidates = document.querySelectorAll(
      '[contenteditable="true"], [contenteditable=""], textarea',
    );
    let bestEl: HTMLElement | null = null;
    let bestArea = 0;
    for (const candidate of candidates) {
      if (!isEditableElement(candidate)) {
        continue;
      }
      const rect = candidate.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        bestEl = candidate;
      }
    }
    return bestEl;
  };

  const resolveAttachmentContainer = (targetEl: Element | null): Element => {
    if (!targetEl || targetEl === document.body) {
      return document.body || document.documentElement;
    }
    return (
      targetEl.closest(
        'form, fieldset, [data-testid*="composer"], [role="dialog"]',
      ) ||
      targetEl.parentElement?.parentElement ||
      targetEl.parentElement ||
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

  const succeed = (
    method: AttachImageResult['method'],
    container: Element,
    beforeCount: number,
  ): AttachImageResult => {
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    markAttachedInPage();
    tlog('success detected', {
      method,
      totalMs,
      pageReadyMs: readyMs,
      afterCount: countAttachmentsInContainer(container),
      beforeCount,
      hasFocus: document.hasFocus(),
    });
    showToast(
      `DrawSearch: attached via ${method} in ${Math.round(totalMs)} ms (page ready at ${Math.round(readyMs)} ms)`,
      true,
    );
    return {
      ok: true,
      method,
      composerFoundMs: readyMs,
      successDetectedMs: totalMs,
      attempts: totalMethodAttempts,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
      methodResults,
    };
  };

  const failures: string[] = [];

  /**
   * Method 0 / First method: focused-element paste with 250ms/900ms retries (up to 3 retries).
   */
  const tryFocusedElementPasteLoop = async (
    maxRetriesCount: number,
  ): Promise<AttachImageResult | null> => {
    let activeEl = document.activeElement;
    if (!isEditableElement(activeEl)) {
      return null;
    }

    if (typeof pageReadyMs !== 'number') {
      pageReadyMs = elapsed();
      tlog('focused editable activeElement ready', {
        tag: activeEl.tagName,
        hasFocus: document.hasFocus(),
      });
    }

    let container = resolveAttachmentContainer(activeEl);
    let lastBaseline = countAttachmentsInContainer(container);

    for (let tryNum = 1; tryNum <= 1 + maxRetriesCount; tryNum++) {
      if (globalWindow.__drawsearchImageAttached) {
        return {
          ok: true,
          method: 'focused-paste',
          composerFoundMs: pageReadyMs,
          successDetectedMs: elapsed(),
          attempts: totalMethodAttempts,
          hasFocus: document.hasFocus(),
          methodResults,
        };
      }

      // Re-check counts right before every retry
      if (tryNum > 1 && countAttachmentsInContainer(container) > lastBaseline) {
        return succeed('focused-paste', container, lastBaseline);
      }

      activeEl = document.activeElement;
      if (!isEditableElement(activeEl)) {
        failures.push('focused-paste: activeElement lost focus');
        break;
      }

      container = resolveAttachmentContainer(activeEl);
      const beforeCount = countAttachmentsInContainer(container);
      lastBaseline = beforeCount;
      totalMethodAttempts += 1;
      const mStart = elapsed();

      tlog(`method start: focused-paste (try=${tryNum})`, {
        hasFocus: document.hasFocus(),
        activeElementTag: activeEl.tagName,
        beforeCount,
      });

      try {
        const execOk = document.execCommand('paste');
        const attached = await waitForAttachmentIncrease(
          container,
          beforeCount,
          focusedPasteLimitMs,
        );
        const mEnd = elapsed();
        methodResults.push({
          method: `focused-paste#${tryNum}`,
          startMs: mStart,
          endMs: mEnd,
          ok: attached,
        });
        tlog(`method end: focused-paste (try=${tryNum})`, {
          ok: attached,
          execOk,
          durationMs: mEnd - mStart,
          hasFocus: document.hasFocus(),
        });

        // Re-check count before deciding retry/fallback
        if (attached || countAttachmentsInContainer(container) > beforeCount) {
          return succeed('focused-paste', container, beforeCount);
        }

        if (tryNum > maxRetriesCount) {
          failures.push(
            execOk
              ? `focused-paste: no attachment after ${tryNum} tries`
              : 'focused-paste: execCommand("paste") returned false',
          );
        }
      } catch (err) {
        const mEnd = elapsed();
        const msg = err instanceof Error ? err.message : String(err);
        methodResults.push({
          method: `focused-paste#${tryNum}`,
          startMs: mStart,
          endMs: mEnd,
          ok: false,
        });
        failures.push(`focused-paste: ${msg}`);
        break;
      }
    }

    return null;
  };

  /**
   * Immediately check document.activeElement at injection and every 250ms,
   * while simultaneously watching for selector-based composer up to 4000ms.
   */
  const waitForFocusedOrComposer = (
    timeoutMs: number,
  ): Promise<
    | { kind: 'focused' }
    | { kind: 'composer'; el: HTMLElement; selector: string }
    | { kind: 'timeout' }
  > => {
    if (isEditableElement(document.activeElement)) {
      return Promise.resolve({ kind: 'focused' });
    }
    const immediateSelector = findVisibleComposerBySelector();
    if (immediateSelector) {
      return Promise.resolve({
        kind: 'composer',
        el: immediateSelector.el,
        selector: immediateSelector.selector,
      });
    }

    return new Promise((resolve) => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollId: number | null = null;
      let timerId: number | null = null;

      const finish = (
        outcome:
          | { kind: 'focused' }
          | { kind: 'composer'; el: HTMLElement; selector: string }
          | { kind: 'timeout' },
      ) => {
        if (settled) {
          return;
        }
        settled = true;
        observer?.disconnect();
        window.removeEventListener('focusin', onFocusIn, true);
        if (pollId !== null) {
          window.clearInterval(pollId);
        }
        if (timerId !== null) {
          window.clearTimeout(timerId);
        }
        resolve(outcome);
      };

      const check = () => {
        if (isEditableElement(document.activeElement)) {
          finish({ kind: 'focused' });
          return;
        }
        const hit = findVisibleComposerBySelector();
        if (hit) {
          finish({ kind: 'composer', el: hit.el, selector: hit.selector });
        }
      };

      const onFocusIn = () => check();
      window.addEventListener('focusin', onFocusIn, true);

      const root = document.documentElement || document.body;
      if (root && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(check);
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      }
      pollId = window.setInterval(check, 250);
      timerId = window.setTimeout(() => finish({ kind: 'timeout' }), timeoutMs);
    });
  };

  /**
   * Runs fallback attach methods (execCommand-paste, file-input, simulated-paste, drop)
   * on a target element + container, stopping immediately if count increases.
   */
  const runFallbackMethodsOnTarget = async (
    targetEl: Element | null,
    methodLabelPrefix: AttachImageResult['method'] | null,
    skipExecCommandOnTarget: boolean,
  ): Promise<AttachImageResult | null> => {
    const container = resolveAttachmentContainer(targetEl);
    let prevBaseline = countAttachmentsInContainer(container);
    let prevMethod: AttachImageResult['method'] | null = null;

    const recheckPrev = (): AttachImageResult | null => {
      if (
        prevMethod &&
        countAttachmentsInContainer(container) > prevBaseline
      ) {
        return succeed(prevMethod, container, prevBaseline);
      }
      return null;
    };

    if (
      targetEl &&
      !skipExecCommandOnTarget &&
      !globalWindow.__drawsearchImageAttached
    ) {
      const methodName: AttachImageResult['method'] =
        methodLabelPrefix || 'execCommand-paste';
      const beforeCount = countAttachmentsInContainer(container);
      prevBaseline = beforeCount;
      prevMethod = methodName;
      totalMethodAttempts += 1;
      const mStart = elapsed();

      tlog(`method start: ${methodName}`, {
        beforeCount,
        hasFocus: document.hasFocus(),
        activeElementTag: document.activeElement?.tagName ?? null,
      });

      try {
        focusAndPlaceCaret(targetEl);
        const execOk = document.execCommand('paste');
        const attached = await waitForAttachmentIncrease(
          container,
          beforeCount,
          fallbackDetectLimitMs,
        );
        const mEnd = elapsed();
        methodResults.push({
          method: methodName,
          startMs: mStart,
          endMs: mEnd,
          ok: attached,
        });
        tlog(`method end: ${methodName}`, {
          ok: attached,
          execOk,
          durationMs: mEnd - mStart,
        });
        if (attached) {
          return succeed(methodName, container, beforeCount);
        }
        failures.push(
          execOk
            ? `${methodName}: no attachment within ${fallbackDetectLimitMs}ms`
            : `${methodName}: execCommand("paste") returned false`,
        );
      } catch (err) {
        const mEnd = elapsed();
        const msg = err instanceof Error ? err.message : String(err);
        methodResults.push({
          method: methodName,
          startMs: mStart,
          endMs: mEnd,
          ok: false,
        });
        failures.push(`${methodName}: ${msg}`);
      }
    }

    const late1 = recheckPrev();
    if (late1) return late1;

    const fileInputEl = findAnyFileInput();
    if (fileInputEl && !globalWindow.__drawsearchImageAttached) {
      const dt = buildDataTransfer();
      if (dt) {
        const beforeCount = countAttachmentsInContainer(container);
        prevBaseline = beforeCount;
        prevMethod = 'file-input';
        totalMethodAttempts += 1;
        const mStart = elapsed();

        tlog('method start: file-input', {
          beforeCount,
          hasFocus: document.hasFocus(),
        });

        try {
          fileInputEl.files = dt.files;
          fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
          fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));
          const attached = await waitForAttachmentIncrease(
            container,
            beforeCount,
            fallbackDetectLimitMs,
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
            return succeed('file-input', container, beforeCount);
          }
          failures.push('file-input: no attachment within 1200ms');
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
        }
      }
    }

    const late2 = recheckPrev();
    if (late2) return late2;

    if (targetEl && !globalWindow.__drawsearchImageAttached) {
      const dt = buildDataTransfer();
      if (dt) {
        const beforeCount = countAttachmentsInContainer(container);
        prevBaseline = beforeCount;
        prevMethod = 'simulated-paste';
        totalMethodAttempts += 1;
        const mStart = elapsed();

        tlog('method start: simulated-paste', {
          beforeCount,
          hasFocus: document.hasFocus(),
        });

        try {
          focusAndPlaceCaret(targetEl);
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
          targetEl.dispatchEvent(pasteEvent);

          const attached = await waitForAttachmentIncrease(
            container,
            beforeCount,
            fallbackDetectLimitMs,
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
            return succeed('simulated-paste', container, beforeCount);
          }
          failures.push('simulated-paste: no attachment within 1200ms');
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
        }
      }
    }

    const late3 = recheckPrev();
    if (late3) return late3;

    if (targetEl && !globalWindow.__drawsearchImageAttached) {
      const dt = buildDataTransfer();
      if (dt) {
        const beforeCount = countAttachmentsInContainer(container);
        prevBaseline = beforeCount;
        prevMethod = 'drop';
        totalMethodAttempts += 1;
        const mStart = elapsed();
        const dropTarget = targetEl.closest?.('form') || targetEl;

        tlog('method start: drop', {
          beforeCount,
          dropTag: dropTarget.tagName,
          hasFocus: document.hasFocus(),
        });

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
            fallbackDetectLimitMs,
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
            return succeed('drop', container, beforeCount);
          }
          failures.push('drop: no attachment within 1200ms');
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
        }
      }
    }

    return recheckPrev();
  };

  // Start immediately!
  const outcome = await waitForFocusedOrComposer(composerWaitCapMs);

  if (outcome.kind === 'focused') {
    const focusedRes = await tryFocusedElementPasteLoop(maxFocusedRetries);
    if (focusedRes) {
      return focusedRes;
    }

    const activeFallbackTarget = isEditableElement(document.activeElement)
      ? document.activeElement
      : findVisibleComposerBySelector()?.el || findLargestVisibleEditableElement();
    const afterFocusedFallback = await runFallbackMethodsOnTarget(
      activeFallbackTarget,
      null,
      true,
    );
    if (afterFocusedFallback) {
      return afterFocusedFallback;
    }
    return failAndToast(failures[0] || 'focused-paste and fallbacks did not attach');
  }

  if (outcome.kind === 'composer') {
    pageReadyMs = elapsed();
    tlog('composer found via selector', {
      selector: outcome.selector,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
    });

    // Check if an editable element also became focused right as composer appeared
    if (isEditableElement(document.activeElement)) {
      const focusedRes = await tryFocusedElementPasteLoop(maxFocusedRetries);
      if (focusedRes) {
        return focusedRes;
      }
    }

    const composerRes = await runFallbackMethodsOnTarget(
      outcome.el,
      'execCommand-paste',
      false,
    );
    if (composerRes) {
      return composerRes;
    }
    return failAndToast(failures[0] || 'composer methods did not attach');
  }

  // Timeout after 4s: try focused-element method once more, then largest visible editable element
  tlog('4s composer wait timed out, trying late focused & largest editable fallbacks', {
    hasFocus: document.hasFocus(),
    activeElementTag: document.activeElement?.tagName ?? null,
  });

  if (isEditableElement(document.activeElement)) {
    const lateFocusedRes = await tryFocusedElementPasteLoop(0);
    if (lateFocusedRes) {
      return lateFocusedRes;
    }
  }

  const largestEditable = findLargestVisibleEditableElement();
  const lensBodyFallback =
    !largestEditable && destination === 'google' ? document.body : null;
  const fallbackTarget = largestEditable || lensBodyFallback;

  if (fallbackTarget) {
    if (typeof pageReadyMs !== 'number') {
      pageReadyMs = elapsed();
    }
    const largestRes = await runFallbackMethodsOnTarget(
      fallbackTarget,
      largestEditable ? 'largest-editable' : 'execCommand-paste',
      false,
    );
    if (largestRes) {
      return largestRes;
    }
  } else {
    // Still try file input if Lens / uploader has input[type=file] without any textbox
    const fileOnlyRes = await runFallbackMethodsOnTarget(null, null, true);
    if (fileOnlyRes) {
      return fileOnlyRes;
    }
  }

  return failAndToast(
    failures[0] || 'no focused input or composer matched within 4s',
  );
}
