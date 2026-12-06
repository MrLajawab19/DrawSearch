/**
 * Self-contained page injection script for fast, single-action optional image auto-attach.
 * IMPORTANT: attachImageToPage is serialized via chrome.scripting.executeScript({ func }),
 * so it MUST NOT reference any imported runtime values or outer module variables.
 * It NEVER reads clipboard contents via navigator.clipboard.read* and NEVER reads
 * page text, values, cookies, or storage.
 */

import type {
  AttachMethodId,
  AttachTargetConfig,
  AutoAttachSiteId,
} from './attachTargets';

export interface MethodTimingEntry {
  method: string;
  returnedOk?: boolean;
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
  readyState?: DocumentReadyState;
  methodResults?: MethodTimingEntry[];
}

export async function attachImageToPage(
  destination: AutoAttachSiteId,
  dataUrl: string,
  siteConfigArg?: AttachTargetConfig,
  attemptNumber = 1,
  clickAtMs?: number,
  extensionVersionArg?: string,
): Promise<AttachImageResult> {
  const injectionAtMs = Date.now();
  const t0 = typeof clickAtMs === 'number' ? clickAtMs : injectionAtMs;
  const elapsed = () => Date.now() - t0;
  const sinceInjection = () => Date.now() - injectionAtMs;
  const extensionVersion =
    extensionVersionArg ||
    (typeof chrome !== 'undefined' && chrome.runtime?.getManifest
      ? chrome.runtime.getManifest().version
      : 'unknown');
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
      readyState: document.readyState,
    };
  }

  globalWindow.__drawsearchAttachState = 'running';
  alog(`in-page state ${priorLockState} -> running`);

  const resolvedDataUrl =
    dataUrl || globalWindow.__drawsearchPendingDataUrl || '';
  if (dataUrl) {
    globalWindow.__drawsearchPendingDataUrl = dataUrl;
  }

  const toastWindow = window as unknown as {
    __drawsearchToastTimerId?: number;
  };

  const copyTextToClipboardLocal = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', 'true');
      helper.style.position = 'fixed';
      helper.style.left = '-9999px';
      (document.body || document.documentElement).appendChild(helper);
      helper.select();
      try {
        return document.execCommand('copy');
      } catch {
        return false;
      } finally {
        helper.remove();
      }
    }
  };

  const showToast = (
    message: string,
    isSuccess: boolean,
    durationMs = 5000,
    getDebugJson?: () => string,
  ): void => {
    try {
      if (typeof toastWindow.__drawsearchToastTimerId === 'number') {
        window.clearTimeout(toastWindow.__drawsearchToastTimerId);
        delete toastWindow.__drawsearchToastTimerId;
      }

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
          pointer-events: auto;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .toast-debug-row {
          display: flex;
          justify-content: flex-end;
        }
        .toast-debug-link {
          background: none;
          border: none;
          padding: 0;
          color: #7dd3fc;
          font-family: inherit;
          font-size: 11px;
          font-weight: 600;
          text-decoration: underline;
          cursor: pointer;
        }
        .toast-debug-link:hover {
          color: #bae6fd;
        }
      `;
      const pill = document.createElement('div');
      pill.className = 'toast';
      pill.setAttribute('role', 'status');

      const msgEl = document.createElement('div');
      msgEl.textContent = message;
      pill.appendChild(msgEl);

      const scheduleHide = (ms: number) => {
        if (typeof toastWindow.__drawsearchToastTimerId === 'number') {
          window.clearTimeout(toastWindow.__drawsearchToastTimerId);
        }
        toastWindow.__drawsearchToastTimerId = window.setTimeout(() => {
          delete toastWindow.__drawsearchToastTimerId;
          host.remove();
        }, ms);
      };

      if (getDebugJson) {
        const debugRow = document.createElement('div');
        debugRow.className = 'toast-debug-row';
        const debugBtn = document.createElement('button');
        debugBtn.type = 'button';
        debugBtn.className = 'toast-debug-link';
        debugBtn.textContent = 'Copy debug info';
        debugBtn.addEventListener('click', (event) => {
          event.stopPropagation();
          void copyTextToClipboardLocal(getDebugJson()).then((copied) => {
            debugBtn.textContent = copied ? 'Copied debug info' : 'Copy failed';
            scheduleHide(2500);
          });
        });
        debugRow.appendChild(debugBtn);
        pill.appendChild(debugRow);
      }

      shadow.appendChild(style);
      shadow.appendChild(pill);
      (document.body || document.documentElement).appendChild(host);

      scheduleHide(durationMs);
    } catch {
      // Ignore UI toast failures
    }
  };

  tlog('injected', {
    hasFocus: document.hasFocus(),
    activeElementTag: document.activeElement?.tagName ?? null,
  });

  const defaultConfigs: Record<AutoAttachSiteId, AttachTargetConfig> = {
    chatgpt: {
      id: 'chatgpt',
      label: 'ChatGPT',
      originPattern: 'https://chatgpt.com/*',
      methodOrder: ['file-input', 'focused-paste', 'simulated-paste', 'drop'],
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
      enableBackupAction: true,
    },
    claude: {
      id: 'claude',
      label: 'Claude',
      originPattern: 'https://claude.ai/*',
      methodOrder: ['focused-paste', 'file-input', 'simulated-paste', 'drop'],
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
      enableBackupAction: true,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  const methodOrder: AttachMethodId[] = config.methodOrder ?? [
    'focused-paste',
    'file-input',
    'simulated-paste',
    'drop',
  ];
  const enableBackupAction = config.enableBackupAction !== false;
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
      readyState: document.readyState,
    };
  }

  const detectLimitMs = 2500;
  const backupWaitMs = 6000;
  const lateConfirmationMs = 8000;
  const maxActionsPerDoc = 2;
  const minContainerHeightGrowthPx = 24;
  const readinessFallbackMs = 8000;
  const readinessQuietMs = 500;
  const readinessCapMs = 10000;

  const methodResults: MethodTimingEntry[] = [];
  let totalMethodAttempts = 0;
  let pageReadyMs: number | undefined;

  let gateInfo = {
    satisfied: false,
    fullySatisfied: false,
    reason: 'not-started',
    timeMs: 0,
  };
  let latestReadyState: DocumentReadyState = document.readyState;
  let latestCountBefore = 0;
  let latestCountAfter = 0;
  let latestHeightBefore: number | null = null;
  let latestHeightAfter: number | null = null;
  let firstEvidenceAtMs: number | 'never' = 'never';

  const getDebugJsonString = (): string =>
    JSON.stringify(
      {
        destination,
        readyState: latestReadyState,
        gate: {
          satisfied: gateInfo.satisfied,
          fullySatisfied: gateInfo.fullySatisfied,
          reason: gateInfo.reason,
          timeMs: Math.round(gateInfo.timeMs),
        },
        methodsTried: methodResults.map((m) => ({
          method: m.method,
          returnedOk: Boolean(m.returnedOk),
          ok: Boolean(m.ok),
          startMs: Math.round(m.startMs),
          endMs: Math.round(m.endMs),
        })),
        evidence: {
          countBefore: latestCountBefore,
          countAfter: latestCountAfter,
          heightBeforePx: latestHeightBefore,
          heightAfterPx: latestHeightAfter,
          firstAppearedMs:
            typeof firstEvidenceAtMs === 'number'
              ? Math.round(firstEvidenceAtMs)
              : 'never',
        },
        actions: actionsExecuted,
        totalTimeMs: Math.round(elapsed()),
        extensionVersion,
      },
      null,
      2,
    );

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
      6000,
      getDebugJsonString,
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
      readyState: document.readyState,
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

  const inputAcceptsImages = (input: HTMLInputElement): boolean => {
    if (input.disabled) {
      return false;
    }
    const rawAccept = (input.getAttribute('accept') || '').trim().toLowerCase();
    if (!rawAccept) {
      return true;
    }
    const tokens = rawAccept.split(',').map((t) => t.trim());
    return tokens.some(
      (tok) =>
        tok === '*/*' ||
        tok === 'image/*' ||
        tok.startsWith('image/') ||
        tok === '.png' ||
        tok === '.jpg' ||
        tok === '.jpeg' ||
        tok === '.webp' ||
        tok === '.gif',
    );
  };

  const hasExplicitImageAccept = (input: HTMLInputElement): boolean => {
    const rawAccept = (input.getAttribute('accept') || '').trim().toLowerCase();
    if (!rawAccept) {
      return false;
    }
    return rawAccept.includes('image/') || rawAccept.includes('.png');
  };

  const getElementDistanceToComposer = (
    composerEl: Element | null,
    candidate: Element,
  ): number => {
    if (!composerEl) {
      return 1000;
    }
    const composerAncestors = new Map<Element, number>();
    let cur: Element | null = composerEl;
    let steps = 0;
    while (cur && steps < 20) {
      composerAncestors.set(cur, steps);
      cur = cur.parentElement;
      steps += 1;
    }
    let candCur: Element | null = candidate;
    let candSteps = 0;
    while (candCur && candSteps < 20) {
      const hit = composerAncestors.get(candCur);
      if (typeof hit === 'number') {
        return hit + candSteps;
      }
      candCur = candCur.parentElement;
      candSteps += 1;
    }
    return 1000;
  };

  const findBestImageFileInput = (
    composerEl: Element | null,
  ): HTMLInputElement | null => {
    const seen = new Set<HTMLInputElement>();
    const candidates: HTMLInputElement[] = [];
    for (const sel of config.fileInputSelectors) {
      const nodes = document.querySelectorAll(sel);
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (
          node instanceof HTMLInputElement &&
          node.type.toLowerCase() === 'file' &&
          !seen.has(node) &&
          inputAcceptsImages(node)
        ) {
          seen.add(node);
          candidates.push(node);
        }
      }
    }
    if (candidates.length === 0) {
      return null;
    }

    const composerForm = composerEl?.closest?.('form') ?? null;
    candidates.sort((a, b) => {
      const aInForm = composerForm ? composerForm.contains(a) : false;
      const bInForm = composerForm ? composerForm.contains(b) : false;
      if (aInForm !== bInForm) {
        return aInForm ? -1 : 1;
      }
      const aExplicit = hasExplicitImageAccept(a);
      const bExplicit = hasExplicitImageAccept(b);
      if (aExplicit !== bExplicit) {
        return aExplicit ? -1 : 1;
      }
      return (
        getElementDistanceToComposer(composerEl, a) -
        getElementDistanceToComposer(composerEl, b)
      );
    });
    return candidates[0];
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

  const hasVisibleBorderOrBackground = (el: HTMLElement): boolean => {
    const style = window.getComputedStyle(el);
    if (style.backgroundImage && style.backgroundImage !== 'none') {
      return true;
    }
    if (
      style.backgroundColor &&
      style.backgroundColor !== 'transparent' &&
      style.backgroundColor !== 'rgba(0, 0, 0, 0)'
    ) {
      return true;
    }
    const sides = [
      { w: style.borderTopWidth, s: style.borderTopStyle },
      { w: style.borderRightWidth, s: style.borderRightStyle },
      { w: style.borderBottomWidth, s: style.borderBottomStyle },
      { w: style.borderLeftWidth, s: style.borderLeftStyle },
    ];
    for (const side of sides) {
      if (side.s && side.s !== 'none' && side.s !== 'hidden') {
        const px = parseFloat(side.w);
        if (Number.isFinite(px) && px > 0) {
          return true;
        }
      }
    }
    return false;
  };

  const findComposerContainer = (targetEl: Element | null): HTMLElement | null => {
    if (!targetEl) {
      return null;
    }
    const nearestForm = targetEl.closest?.('form');
    if (nearestForm instanceof HTMLElement) {
      return nearestForm;
    }
    let cur = targetEl.parentElement;
    for (let level = 0; level < 4 && cur; level++) {
      if (hasVisibleBorderOrBackground(cur)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return targetEl instanceof HTMLElement ? targetEl : null;
  };

  const measureContainerHeight = (el: HTMLElement | null): number | null => {
    if (!el || !el.isConnected) {
      return null;
    }
    const h = el.getBoundingClientRect().height;
    return Number.isFinite(h) && h > 0 ? Math.round(h) : null;
  };

  const getActiveContainer = (initialContainer: HTMLElement | null): HTMLElement | null => {
    if (initialContainer && initialContainer.isConnected) {
      return initialContainer;
    }
    const fallbackEl =
      findVisibleComposerBySelector()?.el ||
      findLargestVisibleEditableElement() ||
      document.activeElement;
    return findComposerContainer(fallbackEl);
  };

  const hasHeightGrownEvidence = (
    baselineHeight: number | null,
    currentHeight: number | null,
  ): boolean => {
    if (
      baselineHeight === null ||
      currentHeight === null ||
      baselineHeight <= 0 ||
      currentHeight <= 0
    ) {
      return false;
    }
    return currentHeight - baselineHeight >= minContainerHeightGrowthPx;
  };

  const waitForAttachmentEvidence = (
    baselineCount: number,
    baselineHeight: number | null,
    initialContainer: HTMLElement | null,
    timeoutMs: number,
  ): Promise<{ detected: boolean; firstEvidenceMs: number | null }> => {
    const initialAfterHeight = measureContainerHeight(
      getActiveContainer(initialContainer),
    );
    if (
      countDocumentAttachments() > baselineCount ||
      hasHeightGrownEvidence(baselineHeight, initialAfterHeight)
    ) {
      return Promise.resolve({ detected: true, firstEvidenceMs: elapsed() });
    }

    const observeRoot = document.documentElement || document.body;
    if (!observeRoot) {
      return Promise.resolve({ detected: false, firstEvidenceMs: null });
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
        resolve({
          detected,
          firstEvidenceMs: detected ? elapsed() : null,
        });
      };

      const check = () => {
        const afterCount = countDocumentAttachments();
        const afterHeight = measureContainerHeight(
          getActiveContainer(initialContainer),
        );
        if (
          afterCount > baselineCount ||
          hasHeightGrownEvidence(baselineHeight, afterHeight)
        ) {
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
      pollId = window.setInterval(check, 250);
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

  const containerAttachmentSelector =
    'img[src^="blob:"], img[src^="data:"], form img, fieldset img, canvas, video, div[role="progressbar"], [data-testid*="attachment" i], [data-testid*="file-thumbnail" i]';

  const hasAttachmentInsideContainer = (
    containerEl: HTMLElement | null,
  ): boolean => {
    if (!containerEl || !containerEl.isConnected) {
      return false;
    }
    const nodes = containerEl.querySelectorAll(containerAttachmentSelector);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      if (el.id === 'drawsearch-attach-toast-host') {
        continue;
      }
      if (
        el.tagName === 'BUTTON' ||
        el.getAttribute('role') === 'button' ||
        el.tagName === 'INPUT'
      ) {
        continue;
      }
      return true;
    }
    return false;
  };

  const logAttachDiag = (params: {
    method: AttachImageResult['method'];
    readyState: DocumentReadyState;
    hasFocus: boolean;
    activeElementTag: string | null;
    beforeHeight: number | null;
    afterHeight: number | null;
    beforeCount: number;
    afterCount: number;
    firstEvidenceMs: number | null;
  }): void => {
    latestReadyState = params.readyState;
    latestCountBefore = params.beforeCount;
    latestCountAfter = params.afterCount;
    latestHeightBefore = params.beforeHeight;
    latestHeightAfter = params.afterHeight;
    firstEvidenceAtMs =
      typeof params.firstEvidenceMs === 'number'
        ? Math.round(params.firstEvidenceMs)
        : 'never';

    console.log('[DrawSearch][attach][diag]', {
      method: params.method,
      readyState: params.readyState,
      gate: gateInfo,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      composerHeightBefore: params.beforeHeight,
      composerHeightAfter: params.afterHeight,
      evidenceCountBefore: params.beforeCount,
      evidenceCountAfter: params.afterCount,
      evidenceFirstAppearedMs: firstEvidenceAtMs,
    });
  };

  const startLateConfirmationWatcher = (params: {
    method: AttachImageResult['method'];
    readyState: DocumentReadyState;
    hasFocus: boolean;
    activeElementTag: string | null;
    beforeCount: number;
    beforeHeight: number | null;
    initialContainer: HTMLElement | null;
    actionElapsedMs: number;
  }): void => {
    const observeRoot = document.documentElement || document.body;
    let settled = false;
    let observer: MutationObserver | null = null;
    let pollId: number | null = null;
    let timerId: number | null = null;

    const cleanup = () => {
      observer?.disconnect();
      observer = null;
      if (pollId !== null) {
        window.clearInterval(pollId);
        pollId = null;
      }
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
    };

    const confirmLate = (afterCount: number, afterHeight: number | null) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const firstEvidenceMs = elapsed();
      const sinceActionMs = Math.max(0, firstEvidenceMs - params.actionElapsedMs);
      const tookSeconds = Math.max(1, Math.round(sinceActionMs / 1000));
      setLockStateOnExit('done');
      logAttachDiag({
        method: params.method,
        readyState: params.readyState,
        hasFocus: params.hasFocus,
        activeElementTag: params.activeElementTag,
        beforeHeight: params.beforeHeight,
        afterHeight,
        beforeCount: params.beforeCount,
        afterCount,
        firstEvidenceMs,
      });
      showToast(
        `DrawSearch: image attached (took ${tookSeconds} s)`,
        true,
        5000,
        getDebugJsonString,
      );
    };

    const timeoutLate = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const afterCount = countDocumentAttachments();
      const afterHeight = measureContainerHeight(
        getActiveContainer(params.initialContainer),
      );
      logAttachDiag({
        method: params.method,
        readyState: params.readyState,
        hasFocus: params.hasFocus,
        activeElementTag: params.activeElementTag,
        beforeHeight: params.beforeHeight,
        afterHeight,
        beforeCount: params.beforeCount,
        afterCount,
        firstEvidenceMs: null,
      });
      showToast(
        'Image copied. If it is not in the chat box, click the box and press Ctrl+V.',
        false,
        6000,
        getDebugJsonString,
      );
    };

    const check = () => {
      const afterCount = countDocumentAttachments();
      const afterHeight = measureContainerHeight(
        getActiveContainer(params.initialContainer),
      );
      if (
        afterCount > params.beforeCount ||
        hasHeightGrownEvidence(params.beforeHeight, afterHeight)
      ) {
        confirmLate(afterCount, afterHeight);
      }
    };

    if (observeRoot && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(check);
      observer.observe(observeRoot, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    }
    pollId = window.setInterval(check, 500);
    timerId = window.setTimeout(timeoutLate, lateConfirmationMs);
    check();
  };

  const succeed = (params: {
    method: AttachImageResult['method'];
    readyState: DocumentReadyState;
    hasFocus: boolean;
    activeElementTag: string | null;
    beforeCount: number;
    beforeHeight: number | null;
    initialContainer: HTMLElement | null;
    firstEvidenceMs: number | null;
  }): AttachImageResult => {
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    setLockStateOnExit('done');
    const afterCount = countDocumentAttachments();
    const afterHeight = measureContainerHeight(
      getActiveContainer(params.initialContainer),
    );
    logAttachDiag({
      method: params.method,
      readyState: params.readyState,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      beforeHeight: params.beforeHeight,
      afterHeight,
      beforeCount: params.beforeCount,
      afterCount,
      firstEvidenceMs: params.firstEvidenceMs ?? totalMs,
    });
    tlog('success detected', {
      method: params.method,
      totalMs,
      pageReadyMs: readyMs,
      beforeCount: params.beforeCount,
      afterCount,
      beforeHeight: params.beforeHeight,
      afterHeight,
      actions: actionsExecuted,
      hasFocus: params.hasFocus,
      readyState: params.readyState,
    });
    showToast(
      `DrawSearch: attached via ${params.method} in ${Math.round(totalMs)} ms (page ready at ${Math.round(readyMs)} ms, actions=${actionsExecuted})`,
      true,
      5000,
      getDebugJsonString,
    );
    return {
      ok: true,
      method: params.method,
      composerFoundMs: readyMs,
      successDetectedMs: totalMs,
      attempts: totalMethodAttempts,
      actions: actionsExecuted,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      readyState: params.readyState,
      methodResults,
    };
  };

  const maybeAttached = (params: {
    method: AttachImageResult['method'];
    readyState: DocumentReadyState;
    hasFocus: boolean;
    activeElementTag: string | null;
    beforeCount: number;
    beforeHeight: number | null;
    initialContainer: HTMLElement | null;
    actionElapsedMs: number;
  }): AttachImageResult => {
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    setLockStateOnExit('maybe-done');
    const afterCount = countDocumentAttachments();
    const afterHeight = measureContainerHeight(
      getActiveContainer(params.initialContainer),
    );
    logAttachDiag({
      method: params.method,
      readyState: params.readyState,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      beforeHeight: params.beforeHeight,
      afterHeight,
      beforeCount: params.beforeCount,
      afterCount,
      firstEvidenceMs: null,
    });
    alog(
      `method="${params.method}" action returned true; no evidence -> maybe-done (watching ${lateConfirmationMs}ms with no new actions)`,
      {
        beforeCount: params.beforeCount,
        afterCount,
        beforeHeight: params.beforeHeight,
        afterHeight,
        actions: actionsExecuted,
      },
    );
    showToast(
      `DrawSearch: image sent to the chat box. If it is missing, press Ctrl+V. (${Math.round(totalMs)} ms, page ready at ${Math.round(readyMs)} ms, actions=${actionsExecuted})`,
      true,
      lateConfirmationMs + 2000,
      getDebugJsonString,
    );
    startLateConfirmationWatcher({
      method: params.method,
      readyState: params.readyState,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      beforeCount: params.beforeCount,
      beforeHeight: params.beforeHeight,
      initialContainer: params.initialContainer,
      actionElapsedMs: params.actionElapsedMs,
    });
    return {
      ok: true,
      maybeAttached: true,
      method: params.method,
      reason: 'maybe attached: action returned true without DOM confirmation',
      composerFoundMs: readyMs,
      attempts: totalMethodAttempts,
      actions: actionsExecuted,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      readyState: params.readyState,
      methodResults,
    };
  };

  const failures: string[] = [];

  /**
   * Readiness gate before the first attach action:
   * waits until composer is found, visible, enabled & focusable; document.readyState is
   * "complete" (or 8s elapsed since injection); and document body had no mutations for 500ms
   * (quiet period), capped at 10s total.
   */
  const waitForReadinessGate = (): Promise<{
    satisfied: boolean;
    fullySatisfied: boolean;
    timedOut: boolean;
    reason: string;
    timeMs: number;
    composerEl: HTMLElement | null;
  }> => {
    const getComposer = (): HTMLElement | null => {
      const bySel = findVisibleComposerBySelector()?.el;
      if (bySel) {
        return bySel;
      }
      if (isEditableElement(document.activeElement)) {
        return document.activeElement;
      }
      return null;
    };

    const bodyRoot = document.body || document.documentElement;
    let lastMutationAtMs = Date.now();

    return new Promise((resolve) => {
      let settled = false;
      let observer: MutationObserver | null = null;
      let pollId: number | null = null;
      let quietTimerId: number | null = null;
      let capTimerId: number | null = null;
      let fallbackTimerId: number | null = null;

      const finish = (result: {
        satisfied: boolean;
        fullySatisfied: boolean;
        timedOut: boolean;
        reason: string;
        composerEl: HTMLElement | null;
        quietMs: number;
      }) => {
        if (settled) {
          return;
        }
        settled = true;
        observer?.disconnect();
        document.removeEventListener('readystatechange', evaluate, true);
        window.removeEventListener('focusin', evaluate, true);
        if (pollId !== null) {
          window.clearInterval(pollId);
        }
        if (quietTimerId !== null) {
          window.clearTimeout(quietTimerId);
        }
        if (capTimerId !== null) {
          window.clearTimeout(capTimerId);
        }
        if (fallbackTimerId !== null) {
          window.clearTimeout(fallbackTimerId);
        }

        const timeMs = sinceInjection();
        gateInfo = {
          satisfied: result.satisfied,
          fullySatisfied: result.fullySatisfied,
          reason: result.reason,
          timeMs,
        };
        latestReadyState = document.readyState;

        console.log('[DrawSearch][attach][diag]', {
          stage: 'readiness-gate',
          gateSatisfied: result.satisfied,
          gateFullySatisfied: result.fullySatisfied,
          gateTimedOut: result.timedOut,
          gateReason: result.reason,
          gateTimeMs: Math.round(timeMs),
          readyState: document.readyState,
          composerFound: Boolean(result.composerEl),
          quietMs: Math.round(result.quietMs),
          hasFocus: document.hasFocus(),
          activeElementTag: document.activeElement?.tagName ?? null,
        });

        resolve({
          satisfied: result.satisfied,
          fullySatisfied: result.fullySatisfied,
          timedOut: result.timedOut,
          reason: result.reason,
          timeMs,
          composerEl: result.composerEl,
        });
      };

      const evaluate = () => {
        if (settled) {
          return;
        }
        const now = Date.now();
        const elapsedInj = sinceInjection();
        const quietMs = now - lastMutationAtMs;
        const composerEl = getComposer();
        const readyComplete = document.readyState === 'complete';
        const readyFallback = elapsedInj >= readinessFallbackMs;
        const quietOk = quietMs >= readinessQuietMs;

        if (composerEl && readyComplete && quietOk) {
          finish({
            satisfied: true,
            fullySatisfied: true,
            timedOut: false,
            reason: 'all-ready',
            composerEl,
            quietMs,
          });
          return;
        }

        if (composerEl && readyFallback && quietOk) {
          finish({
            satisfied: true,
            fullySatisfied: false,
            timedOut: false,
            reason: 'readyState-8s-fallback-and-quiet',
            composerEl,
            quietMs,
          });
          return;
        }

        if (elapsedInj >= readinessCapMs) {
          finish({
            satisfied: true,
            fullySatisfied: false,
            timedOut: true,
            reason: 'cap-10s-timeout',
            composerEl,
            quietMs,
          });
        }
      };

      const scheduleQuietCheck = () => {
        if (quietTimerId !== null) {
          window.clearTimeout(quietTimerId);
        }
        quietTimerId = window.setTimeout(evaluate, readinessQuietMs + 5);
      };

      if (bodyRoot && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver((mutations) => {
          const relevant = mutations.some((m) => {
            const t = m.target;
            return !(
              t instanceof Element && t.id === 'drawsearch-attach-toast-host'
            );
          });
          if (relevant) {
            lastMutationAtMs = Date.now();
            scheduleQuietCheck();
          }
        });
        observer.observe(bodyRoot, {
          childList: true,
          subtree: true,
          attributes: true,
        });
      }

      document.addEventListener('readystatechange', evaluate, true);
      window.addEventListener('focusin', evaluate, true);
      pollId = window.setInterval(evaluate, 100);
      fallbackTimerId = window.setTimeout(evaluate, readinessFallbackMs + 5);
      capTimerId = window.setTimeout(evaluate, readinessCapMs + 5);
      scheduleQuietCheck();
    });
  };

  interface MethodExecutionOutcome {
    returnedOk: boolean;
    mStart: number;
    actionReadyState: DocumentReadyState;
    actionHasFocus: boolean;
    actionActiveTag: string | null;
    beforeCount: number;
    beforeHeight: number | null;
    initialContainer: HTMLElement | null;
    entry: MethodTimingEntry;
  }

  const executeMethodOnce = (
    methodName: AttachMethodId,
    composerEl: HTMLElement | null,
  ): MethodExecutionOutcome | null => {
    let targetEl: Element | null = null;
    let execFn: (() => boolean) | null = null;

    if (methodName === 'file-input') {
      const fileInputEl = findBestImageFileInput(composerEl);
      const dt = fileInputEl ? buildDataTransfer() : null;
      if (fileInputEl && dt) {
        targetEl = fileInputEl;
        execFn = () => {
          fileInputEl.files = dt.files;
          fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
          fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));
          return (fileInputEl.files?.length ?? 0) > 0;
        };
      }
    } else if (methodName === 'focused-paste') {
      const activeOrComposer = isEditableElement(document.activeElement)
        ? document.activeElement
        : composerEl;
      if (activeOrComposer) {
        targetEl = activeOrComposer;
        execFn = () => {
          if (!isEditableElement(document.activeElement) && composerEl) {
            focusAndPlaceCaret(composerEl);
          }
          return document.execCommand('paste');
        };
      }
    } else if (methodName === 'simulated-paste') {
      const dt = composerEl ? buildDataTransfer() : null;
      if (composerEl && dt) {
        targetEl = composerEl;
        execFn = () => {
          focusAndPlaceCaret(composerEl);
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
          composerEl.dispatchEvent(pasteEvent);
          return true;
        };
      }
    } else if (methodName === 'drop') {
      const dt = composerEl ? buildDataTransfer() : null;
      if (composerEl && dt) {
        const dropTarget = composerEl.closest?.('form') || composerEl;
        targetEl = dropTarget;
        execFn = () => {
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
        };
      }
    }

    if (!execFn) {
      return null;
    }

    const beforeCount = countDocumentAttachments();
    const initialContainer = findComposerContainer(
      composerEl || targetEl || document.activeElement,
    );
    const beforeHeight = measureContainerHeight(initialContainer);
    const actionReadyState = document.readyState;
    const actionHasFocus = document.hasFocus();
    const actionActiveTag = document.activeElement?.tagName ?? null;
    totalMethodAttempts += 1;
    const mStart = elapsed();

    tlog(`method start: ${methodName}`, {
      beforeCount,
      beforeHeight,
      readyState: actionReadyState,
      hasFocus: actionHasFocus,
      activeElementTag: actionActiveTag,
    });

    let returnedOk = false;
    try {
      actionsExecuted += 1;
      returnedOk = Boolean(execFn());
      alog(`action method=${methodName} returned=${returnedOk} actions=${actionsExecuted}`);
    } catch (err) {
      const mEnd = elapsed();
      const msg = err instanceof Error ? err.message : String(err);
      const entry: MethodTimingEntry = {
        method: methodName,
        returnedOk: false,
        startMs: mStart,
        endMs: mEnd,
        ok: false,
      };
      methodResults.push(entry);
      logAttachDiag({
        method: methodName,
        readyState: actionReadyState,
        hasFocus: actionHasFocus,
        activeElementTag: actionActiveTag,
        beforeHeight,
        afterHeight: measureContainerHeight(getActiveContainer(initialContainer)),
        beforeCount,
        afterCount: countDocumentAttachments(),
        firstEvidenceMs: null,
      });
      alog(`action method=${methodName} threw=${msg} actions=${actionsExecuted}`);
      failures.push(`${methodName}: ${msg}`);
      return {
        returnedOk: false,
        mStart,
        actionReadyState,
        actionHasFocus,
        actionActiveTag,
        beforeCount,
        beforeHeight,
        initialContainer,
        entry,
      };
    }

    const entry: MethodTimingEntry = {
      method: methodName,
      returnedOk,
      startMs: mStart,
      endMs: elapsed(),
      ok: false,
    };
    methodResults.push(entry);

    if (!returnedOk) {
      logAttachDiag({
        method: methodName,
        readyState: actionReadyState,
        hasFocus: actionHasFocus,
        activeElementTag: actionActiveTag,
        beforeHeight,
        afterHeight: measureContainerHeight(getActiveContainer(initialContainer)),
        beforeCount,
        afterCount: countDocumentAttachments(),
        firstEvidenceMs: null,
      });
      tlog(`method end: ${methodName}`, {
        ok: false,
        returnedOk: false,
        durationMs: entry.endMs - mStart,
      });
      failures.push(`${methodName}: action returned false`);
    }

    return {
      returnedOk,
      mStart,
      actionReadyState,
      actionHasFocus,
      actionActiveTag,
      beforeCount,
      beforeHeight,
      initialContainer,
      entry,
    };
  };

  // 1. Wait for readiness gate (composer + readyState complete or 8s + 500ms quiet, cap 10s)
  const gate = await waitForReadinessGate();
  const resolvedComposer =
    gate.composerEl ||
    findVisibleComposerBySelector()?.el ||
    (isEditableElement(document.activeElement) ? document.activeElement : null) ||
    findLargestVisibleEditableElement();

  if (resolvedComposer) {
    pageReadyMs = elapsed();
  }

  const triedMethods = new Set<AttachMethodId>();
  let primaryOutcome: MethodExecutionOutcome | null = null;
  let primaryMethod: AttachMethodId | null = null;

  // 2. Execute methods in per-site order until an action returns true or 2-action cap reached
  for (const methodName of methodOrder) {
    if (actionsExecuted >= maxActionsPerDoc) {
      break;
    }
    if (triedMethods.has(methodName)) {
      continue;
    }
    const res = executeMethodOnce(methodName, resolvedComposer);
    if (!res) {
      continue;
    }
    triedMethods.add(methodName);
    if (res.returnedOk) {
      primaryOutcome = res;
      primaryMethod = methodName;
      break;
    }
  }

  if (!primaryOutcome || !primaryMethod) {
    return failAndToast(
      failures[0] || 'no composer or attach method succeeded',
    );
  }

  // 3. Watch for evidence after first returning action (6s if backup is potentially eligible, else 2.5s)
  const backupPotentiallyEligible =
    enableBackupAction &&
    actionsExecuted < maxActionsPerDoc &&
    (!gate.fullySatisfied || primaryMethod === 'focused-paste');

  const firstWaitMs = backupPotentiallyEligible ? backupWaitMs : detectLimitMs;
  const firstEvidence = await waitForAttachmentEvidence(
    primaryOutcome.beforeCount,
    primaryOutcome.beforeHeight,
    primaryOutcome.initialContainer,
    firstWaitMs,
  );
  primaryOutcome.entry.endMs = elapsed();
  primaryOutcome.entry.ok = firstEvidence.detected;

  if (firstEvidence.detected) {
    return succeed({
      method: primaryMethod,
      readyState: primaryOutcome.actionReadyState,
      hasFocus: primaryOutcome.actionHasFocus,
      activeElementTag: primaryOutcome.actionActiveTag,
      beforeCount: primaryOutcome.beforeCount,
      beforeHeight: primaryOutcome.beforeHeight,
      initialContainer: primaryOutcome.initialContainer,
      firstEvidenceMs: firstEvidence.firstEvidenceMs,
    });
  }

  // 4. Controlled single backup action if all conditions hold
  if (backupPotentiallyEligible) {
    const activeContainer = getActiveContainer(primaryOutcome.initialContainer);
    const attachmentExistsInComposerNow =
      hasAttachmentInsideContainer(activeContainer);

    if (!attachmentExistsInComposerNow) {
      const nextComposer =
        resolvedComposer && resolvedComposer.isConnected
          ? resolvedComposer
          : findVisibleComposerBySelector()?.el ||
            (isEditableElement(document.activeElement)
              ? document.activeElement
              : null) ||
            findLargestVisibleEditableElement();

      for (const nextMethod of methodOrder) {
        if (actionsExecuted >= maxActionsPerDoc) {
          break;
        }
        if (triedMethods.has(nextMethod)) {
          continue;
        }
        const backupRes = executeMethodOnce(nextMethod, nextComposer);
        if (!backupRes) {
          continue;
        }
        triedMethods.add(nextMethod);
        if (!backupRes.returnedOk) {
          break; // Never attempt a 3rd action
        }

        const backupEvidence = await waitForAttachmentEvidence(
          backupRes.beforeCount,
          backupRes.beforeHeight,
          backupRes.initialContainer,
          detectLimitMs,
        );
        backupRes.entry.endMs = elapsed();
        backupRes.entry.ok = backupEvidence.detected;

        if (backupEvidence.detected) {
          return succeed({
            method: nextMethod,
            readyState: backupRes.actionReadyState,
            hasFocus: backupRes.actionHasFocus,
            activeElementTag: backupRes.actionActiveTag,
            beforeCount: backupRes.beforeCount,
            beforeHeight: backupRes.beforeHeight,
            initialContainer: backupRes.initialContainer,
            firstEvidenceMs: backupEvidence.firstEvidenceMs,
          });
        }

        // Keep watching 8 seconds after the last action with honest toast
        return maybeAttached({
          method: nextMethod,
          readyState: backupRes.actionReadyState,
          hasFocus: backupRes.actionHasFocus,
          activeElementTag: backupRes.actionActiveTag,
          beforeCount: backupRes.beforeCount,
          beforeHeight: backupRes.beforeHeight,
          initialContainer: backupRes.initialContainer,
          actionElapsedMs: backupRes.mStart,
        });
      }
    } else {
      alog('backup skipped: attachment-like element exists inside composer now');
    }
  }

  // No backup ran (or backup returned false); keep watching 8s after last action
  return maybeAttached({
    method: primaryMethod,
    readyState: primaryOutcome.actionReadyState,
    hasFocus: primaryOutcome.actionHasFocus,
    activeElementTag: primaryOutcome.actionActiveTag,
    beforeCount: primaryOutcome.beforeCount,
    beforeHeight: primaryOutcome.beforeHeight,
    initialContainer: primaryOutcome.initialContainer,
    actionElapsedMs: primaryOutcome.mStart,
  });
}
