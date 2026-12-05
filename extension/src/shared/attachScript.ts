/**
 * Self-contained page injection script for fast, single-action optional image auto-attach.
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
  maybeAttached?: boolean;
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
  actions?: number;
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
  const alog = (msg: string, extra?: Record<string, unknown>) => {
    const line = `[DrawSearch][attach] attempt=${attemptNumber} ${msg} (+${elapsed()}ms)`;
    if (extra) {
      console.log(line, extra);
    } else {
      console.log(line);
    }
  };
  const tlog = (stage: string, extra?: Record<string, unknown>) => {
    const base = `[DrawSearch][attach][t] attempt=${attemptNumber} ${stage} +${elapsed()}ms`;
    if (extra) {
      console.log(base, extra);
    } else {
      console.log(base);
    }
  };

  type InPageLockState = 'idle' | 'running' | 'done' | 'maybe-done';
  const globalWindow = window as unknown as {
    __drawsearchAttachState?: InPageLockState;
    __drawsearchPendingDataUrl?: string;
  };

  const priorLockState: InPageLockState =
    globalWindow.__drawsearchAttachState ?? 'idle';
  if (
    priorLockState === 'running' ||
    priorLockState === 'done' ||
    priorLockState === 'maybe-done'
  ) {
    alog(`blocked duplicate: in-page __drawsearchAttachState="${priorLockState}"`);
    return {
      ok: priorLockState === 'done' || priorLockState === 'maybe-done',
      maybeAttached: priorLockState === 'maybe-done',
      method: 'none',
      reason: `blocked duplicate: in-page state is ${priorLockState}`,
      actions: 0,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
    };
  }

  globalWindow.__drawsearchAttachState = 'running';
  alog(`in-page state ${priorLockState} -> running`);

  const resolvedDataUrl =
    dataUrl || globalWindow.__drawsearchPendingDataUrl || '';
  if (dataUrl) {
    globalWindow.__drawsearchPendingDataUrl = dataUrl;
  }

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
          max-width: 460px;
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
      detectTimeoutMs: 2500,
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
      detectTimeoutMs: 2500,
    },
    google: {
      id: 'google',
      label: 'Google Lens',
      originPattern: 'https://lens.google.com/*',
      composerSelectors: ['[role="textbox"]', 'textarea', 'body'],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: ['img[src^="blob:"]', 'img[src^="data:"]'],
      waitTimeoutMs: 4000,
      detectTimeoutMs: 2500,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  let actionsExecuted = 0;

  const setLockStateOnExit = (outcome: 'done' | 'maybe-done' | 'idle') => {
    const nextState: InPageLockState =
      outcome === 'done'
        ? 'done'
        : actionsExecuted > 0 || outcome === 'maybe-done'
          ? 'maybe-done'
          : 'idle';
    globalWindow.__drawsearchAttachState = nextState;
    if (nextState === 'done' || nextState === 'maybe-done') {
      delete globalWindow.__drawsearchPendingDataUrl;
    }
    alog(`in-page state running -> ${nextState} (actions=${actionsExecuted})`);
  };

  if (!config) {
    setLockStateOnExit('idle');
    const hasFocusNow = document.hasFocus();
    const reason = hasFocusNow
      ? 'unsupported destination'
      : 'document did not have focus (hasFocus=false); unsupported destination';
    showToast(
      `Auto-attach failed: ${reason}. Image copied. Press Ctrl+V. [composer none, attempts 0, actions=0, hasFocus ${hasFocusNow}]`,
      false,
    );
    return {
      ok: false,
      method: 'none',
      reason,
      attempts: 0,
      actions: 0,
      hasFocus: hasFocusNow,
    };
  }

  const composerWaitCapMs = Math.min(config.waitTimeoutMs || 4000, 4000);
  const detectLimitMs = 2500;

  const methodResults: MethodTimingEntry[] = [];
  let totalMethodAttempts = 0;
  let pageReadyMs: number | undefined;

  const failAndToast = (baseReason: string): AttachImageResult => {
    setLockStateOnExit('idle');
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
      actions: actionsExecuted,
      hasFocus: hasFocusNow,
      methodResults,
    });
    showToast(
      `Auto-attach failed: ${fullReason}. Image copied. Press Ctrl+V. [composer ${composerText}, attempts ${totalMethodAttempts}, actions=${actionsExecuted}, hasFocus ${hasFocusNow}]`,
      false,
    );
    return {
      ok: false,
      method: 'none',
      reason: fullReason,
      composerFoundMs: pageReadyMs,
      attempts: totalMethodAttempts,
      actions: actionsExecuted,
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

  // Document-wide attachment detector counting unique media/attachment elements
  const documentAttachmentSelector =
    'img[src^="blob:"], img[src^="data:"], canvas, video, [data-testid*="attach" i], [data-testid*="upload" i], [data-testid*="file" i], [aria-label*="attach" i], [aria-label*="upload" i], [aria-label*="file" i], [class*="attach" i], [class*="upload" i], [class*="file" i]';

  const countDocumentAttachments = (): number => {
    const nodes = document.querySelectorAll(documentAttachmentSelector);
    let count = 0;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node.id === 'drawsearch-attach-toast-host') {
        continue;
      }
      count += 1;
    }
    return count;
  };

  const waitForDocumentAttachmentIncrease = (
    baselineCount: number,
    timeoutMs: number,
  ): Promise<boolean> => {
    if (countDocumentAttachments() > baselineCount) {
      return Promise.resolve(true);
    }

    const observeRoot = document.documentElement || document.body;
    if (!observeRoot) {
      return Promise.resolve(false);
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
        if (countDocumentAttachments() > baselineCount) {
          finish(true);
        }
      };

      if (typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(check);
        observer.observe(observeRoot, {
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
    beforeCount: number,
  ): AttachImageResult => {
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    setLockStateOnExit('done');
    const afterCount = countDocumentAttachments();
    tlog('success detected', {
      method,
      totalMs,
      pageReadyMs: readyMs,
      beforeCount,
      afterCount,
      actions: actionsExecuted,
      hasFocus: document.hasFocus(),
    });
    showToast(
      `DrawSearch: attached via ${method} in ${Math.round(totalMs)} ms (page ready at ${Math.round(readyMs)} ms, actions=${actionsExecuted})`,
      true,
    );
    return {
      ok: true,
      method,
      composerFoundMs: readyMs,
      successDetectedMs: totalMs,
      attempts: totalMethodAttempts,
      actions: actionsExecuted,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
      methodResults,
    };
  };

  const maybeAttached = (
    method: AttachImageResult['method'],
    beforeCount: number,
  ): AttachImageResult => {
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    setLockStateOnExit('maybe-done');
    alog(
      `method="${method}" action returned true; no count increase after ${detectLimitMs}ms -> maybe-done (stopping without running another method)`,
      { beforeCount, afterCount: countDocumentAttachments(), actions: actionsExecuted },
    );
    showToast(
      `DrawSearch: image sent to the chat box. If it is missing, press Ctrl+V. (${Math.round(totalMs)} ms, page ready at ${Math.round(readyMs)} ms, actions=${actionsExecuted})`,
      true,
    );
    return {
      ok: true,
      maybeAttached: true,
      method,
      reason: 'maybe attached: action returned true without DOM confirmation',
      composerFoundMs: readyMs,
      attempts: totalMethodAttempts,
      actions: actionsExecuted,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
      methodResults,
    };
  };

  const failures: string[] = [];

  /**
   * Executes one attach action, counts it, logs its return value, and waits up to 2500ms
   * document-wide when it returns true. Never runs another method if the action returned true.
   */
  const runSingleAction = async (
    methodName: AttachImageResult['method'],
    executeFn: () => boolean,
  ): Promise<AttachImageResult | null> => {
    const beforeCount = countDocumentAttachments();
    totalMethodAttempts += 1;
    const mStart = elapsed();

    tlog(`method start: ${methodName}`, {
      beforeCount,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
    });

    let returnedOk = false;
    try {
      actionsExecuted += 1;
      returnedOk = Boolean(executeFn());
      alog(`action method=${methodName} returned=${returnedOk} actions=${actionsExecuted}`);
    } catch (err) {
      const mEnd = elapsed();
      const msg = err instanceof Error ? err.message : String(err);
      methodResults.push({
        method: methodName,
        startMs: mStart,
        endMs: mEnd,
        ok: false,
      });
      alog(`action method=${methodName} threw=${msg} actions=${actionsExecuted}`);
      failures.push(`${methodName}: ${msg}`);
      return null;
    }

    if (!returnedOk) {
      const mEnd = elapsed();
      methodResults.push({
        method: methodName,
        startMs: mStart,
        endMs: mEnd,
        ok: false,
      });
      tlog(`method end: ${methodName}`, {
        ok: false,
        returnedOk: false,
        durationMs: mEnd - mStart,
      });
      failures.push(`${methodName}: action returned false`);
      return null;
    }

    const attached = await waitForDocumentAttachmentIncrease(
      beforeCount,
      detectLimitMs,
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
      returnedOk: true,
      durationMs: mEnd - mStart,
    });

    if (attached) {
      return succeed(methodName, beforeCount);
    }

    // Action returned true, nothing detected after 2500ms -> maybe-attached; never run another method
    return maybeAttached(methodName, beforeCount);
  };

  /**
   * Wait up to 4000ms for a focused editable element OR a known composer selector.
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
   * Tries fallback attach methods sequentially (at most ONE action each), stopping immediately
   * whenever any action returns true (confirmed or maybe-attached).
   */
  const runFallbackMethodsOnTarget = async (
    targetEl: Element | null,
    methodLabelPrefix: AttachImageResult['method'] | null,
    skipExecCommandOnTarget: boolean,
  ): Promise<AttachImageResult | null> => {
    if (targetEl && !skipExecCommandOnTarget) {
      const methodName: AttachImageResult['method'] =
        methodLabelPrefix || 'execCommand-paste';
      const pasteRes = await runSingleAction(methodName, () => {
        focusAndPlaceCaret(targetEl);
        return document.execCommand('paste');
      });
      if (pasteRes) {
        return pasteRes;
      }
    }

    const fileInputEl = findAnyFileInput();
    if (fileInputEl) {
      const dt = buildDataTransfer();
      if (dt) {
        const fileRes = await runSingleAction('file-input', () => {
          fileInputEl.files = dt.files;
          fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
          fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));
          return (fileInputEl.files?.length ?? 0) > 0;
        });
        if (fileRes) {
          return fileRes;
        }
      }
    }

    if (targetEl) {
      const dt = buildDataTransfer();
      if (dt) {
        const simRes = await runSingleAction('simulated-paste', () => {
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
          return true;
        });
        if (simRes) {
          return simRes;
        }
      }
    }

    if (targetEl) {
      const dt = buildDataTransfer();
      if (dt) {
        const dropTarget = targetEl.closest?.('form') || targetEl;
        const dropRes = await runSingleAction('drop', () => {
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
          return true;
        });
        if (dropRes) {
          return dropRes;
        }
      }
    }

    return null;
  };

  // Start immediately!
  const outcome = await waitForFocusedOrComposer(composerWaitCapMs);

  if (outcome.kind === 'focused') {
    pageReadyMs = elapsed();
    if (isEditableElement(document.activeElement)) {
      const focusedRes = await runSingleAction('focused-paste', () =>
        document.execCommand('paste'),
      );
      if (focusedRes) {
        return focusedRes;
      }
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
    return failAndToast(failures[0] || 'focused-paste and fallbacks returned false');
  }

  if (outcome.kind === 'composer') {
    pageReadyMs = elapsed();
    tlog('composer found via selector', {
      selector: outcome.selector,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
    });

    let skippedActivePaste = false;
    if (isEditableElement(document.activeElement)) {
      const focusedRes = await runSingleAction('focused-paste', () =>
        document.execCommand('paste'),
      );
      if (focusedRes) {
        return focusedRes;
      }
      skippedActivePaste = outcome.el === document.activeElement;
    }

    const composerRes = await runFallbackMethodsOnTarget(
      outcome.el,
      'execCommand-paste',
      skippedActivePaste,
    );
    if (composerRes) {
      return composerRes;
    }
    return failAndToast(failures[0] || 'composer methods returned false');
  }

  // Timeout after 4s: try focused-element method once, then largest visible editable element
  tlog('4s composer wait timed out, trying late focused & largest editable fallbacks', {
    hasFocus: document.hasFocus(),
    activeElementTag: document.activeElement?.tagName ?? null,
  });

  if (isEditableElement(document.activeElement)) {
    pageReadyMs = elapsed();
    const lateFocusedRes = await runSingleAction('focused-paste', () =>
      document.execCommand('paste'),
    );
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
    const fileOnlyRes = await runFallbackMethodsOnTarget(null, null, true);
    if (fileOnlyRes) {
      return fileOnlyRes;
    }
  }

  return failAndToast(
    failures[0] || 'no focused input or composer matched within 4s',
  );
}
