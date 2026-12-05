/**
 * Self-contained page injection script for optional image auto-attach.
 * IMPORTANT: attachImageToPage is serialized via chrome.scripting.executeScript({ func }),
 * so it MUST NOT reference any imported runtime values or outer module variables.
 * It reads NO page content (cookies, text, storage, or input values).
 */

import type { AttachTargetConfig } from './attachTargets';
import type { ActionDestinationId } from './destinations';

export interface AttachImageResult {
  ok: boolean;
  method: 'paste' | 'file-input' | 'drop' | 'none';
  reason?: string;
}

export async function attachImageToPage(
  destination: ActionDestinationId,
  dataUrl: string,
  siteConfigArg?: AttachTargetConfig,
): Promise<AttachImageResult> {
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
          background: rgba(15, 23, 42, 0.94);
          color: #f8fafc;
          border: 1px solid ${isSuccess ? 'rgba(34, 197, 94, 0.55)' : 'rgba(56, 189, 248, 0.45)'};
          border-radius: 10px;
          padding: 10px 14px;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          font-size: 13px;
          font-weight: 600;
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
      }, 3600);
    } catch {
      // Ignore UI toast failures
    }
  };

  // Inline defaults mirror src/shared/attachTargets.ts so 2-arg calls remain self-contained
  const defaultConfigs: Record<ActionDestinationId, AttachTargetConfig> = {
    chatgpt: {
      id: 'chatgpt',
      label: 'ChatGPT',
      originPattern: 'https://chatgpt.com/*',
      targetSelectors: ['#prompt-textarea', 'form div[contenteditable="true"]'],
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
      targetSelectors: [
        'div.ProseMirror[contenteditable="true"]',
        'div[contenteditable="true"]',
        'input[type="file"]',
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
      targetSelectors: ['input[type="file"]', 'body'],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: ['img[src^="blob:"]', 'img[src^="data:"]'],
      waitTimeoutMs: 15000,
      detectTimeoutMs: 3000,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  if (!config) {
    showToast('Image copied. Press Ctrl+V to paste.', false);
    return { ok: false, method: 'none', reason: 'Unsupported destination' };
  }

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
    showToast('Image copied. Press Ctrl+V to paste.', false);
    return {
      ok: false,
      method: 'none',
      reason: err instanceof Error ? err.message : 'Failed to decode image',
    };
  }

  const findFirstElement = (selectors: string[]): Element | null => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        return el;
      }
    }
    return null;
  };

  const waitForTarget = (
    selectors: string[],
    timeoutMs: number,
  ): Promise<Element | null> => {
    const immediate = findFirstElement(selectors);
    if (immediate) {
      return Promise.resolve(immediate);
    }

    return new Promise((resolve) => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollId: number | null = null;
      let timerId: number | null = null;

      const finish = (found: Element | null) => {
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
        resolve(found);
      };

      const check = () => {
        const el = findFirstElement(selectors);
        if (el) {
          finish(el);
        }
      };

      const root = document.documentElement || document.body;
      if (root && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver(check);
        observer.observe(root, { childList: true, subtree: true });
      }
      pollId = window.setInterval(check, 250);
      timerId = window.setTimeout(() => finish(null), timeoutMs);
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

  const buildDataTransfer = (): DataTransfer => {
    const dt = new DataTransfer();
    dt.items.add(file);
    return dt;
  };

  const target = await waitForTarget(
    config.targetSelectors,
    config.waitTimeoutMs,
  );
  if (!target) {
    showToast('Image copied. Press Ctrl+V to paste.', false);
    return {
      ok: false,
      method: 'none',
      reason: 'Target input did not appear within 15s',
    };
  }

  // Method a: bubbling cancelable ClipboardEvent("paste")
  try {
    const beforePasteCount = countAttachments();
    if (target instanceof HTMLElement) {
      target.focus();
    }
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
    target.dispatchEvent(pasteEvent);

    const attached = await waitForAttachmentIncrease(
      beforePasteCount,
      config.detectTimeoutMs,
    );
    if (attached) {
      showToast('DrawSearch: image attached', true);
      return { ok: true, method: 'paste' };
    }
  } catch {
    // Proceed to file input fallback
  }

  // Method b: HTMLInputElement[type=file] with DataTransfer
  try {
    const fileInputEl = findFirstElement(config.fileInputSelectors);
    if (fileInputEl instanceof HTMLInputElement) {
      const beforeFileCount = countAttachments();
      const dt = buildDataTransfer();
      fileInputEl.files = dt.files;
      fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
      fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));

      const attached = await waitForAttachmentIncrease(
        beforeFileCount,
        config.detectTimeoutMs,
      );
      if (attached) {
        showToast('DrawSearch: image attached', true);
        return { ok: true, method: 'file-input' };
      }
    }
  } catch {
    // Proceed to drop fallback
  }

  // Method c: dragenter, dragover, drop events on target or its enclosing form
  try {
    const beforeDropCount = countAttachments();
    const dropTarget = target.closest?.('form') || target;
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

    const attached = await waitForAttachmentIncrease(
      beforeDropCount,
      config.detectTimeoutMs,
    );
    if (attached) {
      showToast('DrawSearch: image attached', true);
      return { ok: true, method: 'drop' };
    }
  } catch {
    // Fall back to user paste toast
  }

  showToast('Image copied. Press Ctrl+V to paste.', false);
  return {
    ok: false,
    method: 'none',
    reason: 'No attachment confirmation element appeared',
  };
}
