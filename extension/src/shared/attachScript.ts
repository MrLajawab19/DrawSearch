/**
 * Self-contained page injection script for optional image auto-attach.
 * IMPORTANT: attachImageToPage is serialized via chrome.scripting.executeScript({ func }),
 * so it MUST NOT reference any imported runtime values or outer module variables.
 * It NEVER reads clipboard contents via navigator.clipboard.read* and NEVER reads
 * page text, values, cookies, or storage.
 */

import type { AttachTargetConfig } from './attachTargets';
import type { ActionDestinationId } from './destinations';

export interface AttachImageResult {
  ok: boolean;
  method: 'execCommand-paste' | 'file-input' | 'simulated-paste' | 'drop' | 'none';
  reason?: string;
}

export async function attachImageToPage(
  destination: ActionDestinationId,
  dataUrl: string,
  siteConfigArg?: AttachTargetConfig,
  attemptNumber = 1,
  runId = '',
): Promise<AttachImageResult> {
  const log = (...args: unknown[]) => {
    console.log('[DrawSearch][attach]', `attempt=${attemptNumber}`, ...args);
  };

  // Per-tab / per-run guard inside the page against overlapping SPA re-renders
  const globalWindow = window as unknown as {
    __drawsearchAttachedRuns?: Record<string, boolean>;
  };
  if (runId && globalWindow.__drawsearchAttachedRuns?.[runId]) {
    log('in-page guard: already attached for run', runId);
    return { ok: true, method: 'none', reason: 'Already attached in page' };
  }

  const markAttachedInPage = () => {
    if (!runId) return;
    if (!globalWindow.__drawsearchAttachedRuns) {
      globalWindow.__drawsearchAttachedRuns = {};
    }
    globalWindow.__drawsearchAttachedRuns[runId] = true;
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

  const failAndToast = (
    reason: string,
  ): AttachImageResult => {
    log('failed overall:', reason);
    showToast(
      `Auto-attach failed: ${reason}. Image copied. Press Ctrl+V.`,
      false,
    );
    return { ok: false, method: 'none', reason };
  };

  // Inline defaults mirror src/shared/attachTargets.ts so 2-arg calls remain self-contained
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
      detectTimeoutMs: 3000,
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
      detectTimeoutMs: 3000,
    },
    google: {
      id: 'google',
      label: 'Google Lens',
      originPattern: 'https://lens.google.com/*',
      composerSelectors: ['[role="textbox"]', 'textarea', 'body'],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: ['img[src^="blob:"]', 'img[src^="data:"]'],
      waitTimeoutMs: 15000,
      detectTimeoutMs: 3000,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  if (!config) {
    return failAndToast('unsupported destination');
  }

  log('starting in page', {
    destination,
    composerSelectors: config.composerSelectors,
    fileInputSelectors: config.fileInputSelectors,
  });

  let file: File;
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (!dataUrl.startsWith('data:') || commaIdx === -1) {
      throw new Error('Invalid data URL');
    }
    const header = dataUrl.slice(5, commaIdx);
    const base64 = dataUrl.slice(commaIdx + 1);
    const mimeType = header.split(';')[0] || 'image/png';
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    file = new File([bytes], 'drawsearch-selection.png', { type: mimeType });
  } catch (err) {
    return failAndToast(
      err instanceof Error ? err.message : 'failed to decode image',
    );
  }

  const isVisibleAndEnabledForPaste = (el: Element): boolean => {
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

    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && el.getClientRects().length > 0;
  };

  const findVisibleComposer = (): { el: Element; selector: string } | null => {
    for (const sel of config.composerSelectors) {
      const matches = document.querySelectorAll(sel);
      for (const match of matches) {
        if (isVisibleAndEnabledForPaste(match)) {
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

  const waitForComposerOrFileInput = (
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
          attributeFilter: ['style', 'class', 'hidden', 'disabled', 'aria-disabled'],
        });
      }
      pollId = window.setInterval(check, 250);
      timerId = window.setTimeout(() => finish(null, null), timeoutMs);
    });
  };

  const countAttachments = (): number => {
    let total = 0;
    for (const sel of config.attachmentSelectors) {
      total += document.querySelectorAll(sel).length;
    }
    return total;
  };

  const waitForAttachmentIncrease = (
    baselineCount: number,
    timeoutMs: number,
  ): Promise<boolean> => {
    if (countAttachments() > baselineCount) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollId: number | null = null;
      let timerId: number | null = null;

      const finish = (detected: boolean) => {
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
        resolve(detected);
      };

      const check = () => {
        if (countAttachments() > baselineCount) {
          finish(true);
        }
      };

      const root = document.body || document.documentElement;
      if (root && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(check);
        observer.observe(root, { childList: true, subtree: true, attributes: true });
      }
      pollId = window.setInterval(check, 150);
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

  const buildDataTransfer = (): DataTransfer => {
    const dt = new DataTransfer();
    dt.items.add(file);
    return dt;
  };

  const { composer, selector } = await waitForComposerOrFileInput(
    config.waitTimeoutMs,
  );
  const initialFileInput = findAnyFileInput();

  log('target resolution complete', {
    foundComposerSelector: selector,
    hasFileInput: initialFileInput !== null,
  });

  if (!composer && !initialFileInput) {
    return failAndToast('composer not found within 15s');
  }

  const failures: string[] = [];

  // Method 1 (trusted first): document.execCommand('paste') using optional clipboardRead
  if (composer) {
    try {
      const beforeCount = countAttachments();
      focusAndPlaceCaret(composer);
      const execOk = document.execCommand('paste');
      log('method 1 (execCommand-paste) called', {
        selector,
        execOk,
        beforeCount,
      });

      const attached = await waitForAttachmentIncrease(
        beforeCount,
        config.detectTimeoutMs,
      );
      if (attached) {
        markAttachedInPage();
        log('method 1 (execCommand-paste) succeeded');
        showToast('DrawSearch: image attached', true);
        return { ok: true, method: 'execCommand-paste' };
      }

      const reason = execOk
        ? 'no attachment appeared after execCommand paste'
        : 'execCommand("paste") returned false';
      failures.push(`execCommand-paste: ${reason}`);
      log('method 1 (execCommand-paste) failed:', reason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`execCommand-paste: ${msg}`);
      log('method 1 (execCommand-paste) threw:', msg);
    }
  } else {
    failures.push('execCommand-paste: no visible enabled composer');
    log('method 1 (execCommand-paste) skipped: no visible enabled composer');
  }

  // Method 2: <input type="file"> with DataTransfer
  const fileInputEl = findAnyFileInput();
  if (fileInputEl) {
    try {
      const beforeCount = countAttachments();
      const dt = buildDataTransfer();
      fileInputEl.files = dt.files;
      fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
      fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));
      log('method 2 (file-input) dispatched', { beforeCount });

      const attached = await waitForAttachmentIncrease(
        beforeCount,
        config.detectTimeoutMs,
      );
      if (attached) {
        markAttachedInPage();
        log('method 2 (file-input) succeeded');
        showToast('DrawSearch: image attached', true);
        return { ok: true, method: 'file-input' };
      }

      const reason = 'no attachment appeared after setting file input';
      failures.push(`file-input: ${reason}`);
      log('method 2 (file-input) failed:', reason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`file-input: ${msg}`);
      log('method 2 (file-input) threw:', msg);
    }
  } else {
    failures.push('file-input: no file input found');
    log('method 2 (file-input) skipped: no file input found');
  }

  // Method 3: simulated bubbling cancelable ClipboardEvent("paste")
  if (composer) {
    try {
      const beforeCount = countAttachments();
      focusAndPlaceCaret(composer);
      const dt = buildDataTransfer();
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
      log('method 3 (simulated-paste) dispatched', { selector, beforeCount });

      const attached = await waitForAttachmentIncrease(
        beforeCount,
        config.detectTimeoutMs,
      );
      if (attached) {
        markAttachedInPage();
        log('method 3 (simulated-paste) succeeded');
        showToast('DrawSearch: image attached', true);
        return { ok: true, method: 'simulated-paste' };
      }

      const reason = 'no attachment appeared after simulated paste';
      failures.push(`simulated-paste: ${reason}`);
      log('method 3 (simulated-paste) failed:', reason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`simulated-paste: ${msg}`);
      log('method 3 (simulated-paste) threw:', msg);
    }
  } else {
    failures.push('simulated-paste: no visible enabled composer');
    log('method 3 (simulated-paste) skipped: no visible enabled composer');
  }

  // Method 4: dragenter, dragover, drop events on composer or enclosing form
  if (composer) {
    try {
      const beforeCount = countAttachments();
      const dropTarget = composer.closest?.('form') || composer;
      const dt = buildDataTransfer();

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
      log('method 4 (drop) dispatched', {
        dropTag: dropTarget.tagName,
        beforeCount,
      });

      const attached = await waitForAttachmentIncrease(
        beforeCount,
        config.detectTimeoutMs,
      );
      if (attached) {
        markAttachedInPage();
        log('method 4 (drop) succeeded');
        showToast('DrawSearch: image attached', true);
        return { ok: true, method: 'drop' };
      }

      const reason = 'no attachment appeared after drop';
      failures.push(`drop: ${reason}`);
      log('method 4 (drop) failed:', reason);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failures.push(`drop: ${msg}`);
      log('method 4 (drop) threw:', msg);
    }
  } else {
    failures.push('drop: no drop target found');
    log('method 4 (drop) skipped: no visible composer');
  }

  const shortReason = failures[0] || 'all attach methods timed out';
  return failAndToast(shortReason);
}
