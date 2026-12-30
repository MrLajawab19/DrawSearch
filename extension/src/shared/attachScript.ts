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
  ComposerElementDebugInfo,
  PasteEventDebugEntry,
} from './attachTargets';

export interface MethodTimingEntry {
  method: string;
  executed: boolean;
  touched: boolean;
  returnedOk: boolean;
  reason: string;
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
  firstInjectionMs?: number;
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
  tabCreatedMs?: number,
): Promise<AttachImageResult> {
  const injectionAtMs = Date.now();
  const t0 = typeof clickAtMs === 'number' ? clickAtMs : injectionAtMs;
  const elapsed = () => Date.now() - t0;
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
    __drawsearchPendingDataUrlTimer?: number;
    __drawsearchFirstInjectionMs?: number;
    __drawsearchActionCount?: number;
  };

  const rawInjectionMs = Math.round(injectionAtMs - t0);
  const firstInjectionMs =
    typeof globalWindow.__drawsearchFirstInjectionMs === 'number'
      ? globalWindow.__drawsearchFirstInjectionMs
      : rawInjectionMs;
  if (typeof globalWindow.__drawsearchFirstInjectionMs !== 'number') {
    globalWindow.__drawsearchFirstInjectionMs = firstInjectionMs;
  }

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
      firstInjectionMs,
      actions: 0,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
      readyState: document.readyState,
    };
  }

  globalWindow.__drawsearchAttachState = 'running';
  alog(`in-page state ${priorLockState} -> running`);

  let resolvedDataUrl =
    dataUrl || globalWindow.__drawsearchPendingDataUrl || '';
  let cachedFile: File | null | undefined;
  if (typeof globalWindow.__drawsearchPendingDataUrlTimer === 'number') {
    window.clearTimeout(globalWindow.__drawsearchPendingDataUrlTimer);
    delete globalWindow.__drawsearchPendingDataUrlTimer;
  }
  if (dataUrl) {
    globalWindow.__drawsearchPendingDataUrl = dataUrl;
    globalWindow.__drawsearchPendingDataUrlTimer = window.setTimeout(() => {
      delete globalWindow.__drawsearchPendingDataUrl;
      delete globalWindow.__drawsearchPendingDataUrlTimer;
    }, 20000);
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
    tabCreatedMs: typeof tabCreatedMs === 'number' ? Math.round(tabCreatedMs) : null,
    firstInjectionMs,
    tabCreatedToFirstInjectionMs:
      typeof tabCreatedMs === 'number'
        ? Math.round(firstInjectionMs - tabCreatedMs)
        : null,
  });

  const defaultConfigs: Record<AutoAttachSiteId, AttachTargetConfig> = {
    chatgpt: {
      id: 'chatgpt',
      label: 'ChatGPT',
      originPattern: 'https://chatgpt.com/*',
      methodOrder: ['focused-paste'],
      composerSelectors: [
        '#prompt-textarea',
        'main form .ProseMirror[contenteditable="true"]',
        'form .ProseMirror[contenteditable="true"]',
        'textarea',
      ],
      fileInputSelectors: ['input[type="file"]'],
      attachmentSelectors: [
        'form img',
        '[data-testid*="attachment"]',
        '[data-testid*="file"]',
        'div[role="progressbar"]',
      ],
      gateStableMs: 250,
      gateQuietMs: 250,
      waitTimeoutMs: 4000,
      detectTimeoutMs: 2500,
      enableBackupAction: false,
      enableRecoveryAction: false,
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
      gateStableMs: 500,
      gateQuietMs: 500,
      waitTimeoutMs: 4000,
      detectTimeoutMs: 2500,
      enableBackupAction: false,
      enableRecoveryAction: false,
    },
  };

  const config = siteConfigArg ?? defaultConfigs[destination];
  const methodOrder: AttachMethodId[] = config.methodOrder ?? [
    'focused-paste',
    'file-input',
    'simulated-paste',
    'drop',
  ];
  const enableBackupAction = config.enableBackupAction === true;
  const enableRecoveryAction = config.enableRecoveryAction === true;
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
      resolvedDataUrl = '';
      cachedFile = null;
      delete globalWindow.__drawsearchPendingDataUrl;
      if (typeof globalWindow.__drawsearchPendingDataUrlTimer === 'number') {
        window.clearTimeout(globalWindow.__drawsearchPendingDataUrlTimer);
        delete globalWindow.__drawsearchPendingDataUrlTimer;
      }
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
  const recoveryDelayMs = 4000;
  const lateConfirmationMs = 8000;
  const maxActionsPerDoc = 1;
  const minContainerHeightGrowthPx = 24;
  const readinessStableMs =
    typeof config.gateStableMs === 'number'
      ? config.gateStableMs
      : destination === 'chatgpt'
        ? 250
        : 500;
  const readinessQuietMs =
    typeof config.gateQuietMs === 'number'
      ? config.gateQuietMs
      : destination === 'chatgpt'
        ? 250
        : 500;
  const readinessCapMs = 6000;
  const maxGateFallbackTickMs = 100;

  const methodResults: MethodTimingEntry[] = [];
  const actionLog: Array<{ method: string; reason: string; startMs: number }> = [];
  const pasteEvents: PasteEventDebugEntry[] = [];
  let pasteListenerAttached = false;
  let totalMethodAttempts = 0;
  let pageReadyMs: number | undefined;

  const timelineStageKeys = [
    'tabCreated',
    'firstInjection',
    'anyComposerCandidateSeen',
    'realComposerSeen',
    'candidateStableDone',
    'containerQuietDone',
    'gateDone',
    'actionStart',
    'pasteEventSeen',
    'firstEvidence',
    'confirmedEvidence',
  ] as const;

  const timeline: Record<(typeof timelineStageKeys)[number], number | null> = {
    tabCreated:
      typeof tabCreatedMs === 'number' && Number.isFinite(tabCreatedMs)
        ? Math.round(tabCreatedMs)
        : null,
    firstInjection: firstInjectionMs,
    anyComposerCandidateSeen: null,
    realComposerSeen: null,
    candidateStableDone: null,
    containerQuietDone: null,
    gateDone: null,
    actionStart: null,
    pasteEventSeen: null,
    firstEvidence: null,
    confirmedEvidence: null,
  };

  const computeBiggestGap = () => {
    const points: Array<{
      key: (typeof timelineStageKeys)[number];
      ms: number;
      order: number;
    }> = [];
    for (let i = 0; i < timelineStageKeys.length; i++) {
      const key = timelineStageKeys[i];
      const val = timeline[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        points.push({ key, ms: val, order: i });
      }
    }
    if (points.length < 2) {
      return null;
    }
    points.sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.order - b.order));
    let best: {
      from: (typeof timelineStageKeys)[number];
      to: (typeof timelineStageKeys)[number];
      label: string;
      gapMs: number;
    } | null = null;
    for (let i = 0; i < points.length - 1; i++) {
      const cur = points[i];
      const next = points[i + 1];
      const gapMs = Math.max(0, Math.round(next.ms - cur.ms));
      if (!best || gapMs > best.gapMs) {
        best = {
          from: cur.key,
          to: next.key,
          label: `${cur.key} -> ${next.key}`,
          gapMs,
        };
      }
    }
    return best;
  };

  let printedTimeline = false;
  const printTimelineOnce = () => {
    if (printedTimeline) {
      return;
    }
    printedTimeline = true;
    const gap = computeBiggestGap();
    const stageParts = timelineStageKeys.map(
      (k) => `${k}=${timeline[k] !== null ? `${timeline[k]}ms` : 'null'}`,
    );
    const gapStr = gap ? `${gap.from}->${gap.to}:${gap.gapMs}ms` : 'none';
    console.log(
      `[DrawSearch][attach][t] TIMELINE dest=${destination} ${stageParts.join(' ')} biggestGap=${gapStr}`,
    );
  };

  const onPasteCapture = (event: ClipboardEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const pasteMs = Math.round(elapsed());
    if (timeline.pasteEventSeen === null) {
      timeline.pasteEventSeen = pasteMs;
    }
    pasteEvents.push({
      targetTag: target ? target.tagName : null,
      targetId: target && target.id ? target.id : null,
      isTrusted: Boolean(event.isTrusted),
      filesLength: event.clipboardData?.files?.length ?? 0,
      itemsLength: event.clipboardData?.items?.length ?? 0,
      timeMs: pasteMs,
    });
  };

  const attachPasteListener = (): void => {
    if (!pasteListenerAttached) {
      pasteListenerAttached = true;
      document.addEventListener('paste', onPasteCapture, true);
    }
  };

  const detachPasteListener = (): void => {
    if (pasteListenerAttached) {
      pasteListenerAttached = false;
      document.removeEventListener('paste', onPasteCapture, true);
    }
  };

  const describeComposer = (
    el: Element | null,
  ): ComposerElementDebugInfo | null => {
    if (!el) {
      return null;
    }
    return {
      tag: el.tagName,
      id: el.id ? el.id : null,
      classes: Array.from(el.classList),
      contenteditable: el.getAttribute('contenteditable'),
    };
  };

  let gateInfo = {
    satisfied: false,
    fullySatisfied: false,
    reason: 'not-started',
    timeMs: 0,
  };
  let latestComposerInfo: ComposerElementDebugInfo | null = null;
  let composerReplaced = false;
  let replacedAtMs: number | null = null;
  let recoveryUsed = false;
  let latestReadyState: DocumentReadyState = document.readyState;
  let latestCountBefore = 0;
  let latestCountAfter = 0;
  let latestHeightBefore: number | null = null;
  let latestHeightAfter: number | null = null;
  let latestThumbnailsBefore = 0;
  let latestThumbnailsAfter = 0;
  let latestDuplicateSuspected = false;
  let firstEvidenceAtMs: number | 'never' = 'never';
  let latestInitialContainer: HTMLElement | null = null;

  interface DomSnapshotEntry {
    tagName: string;
    role?: string;
    type?: string;
    'data-testid'?: string;
    'aria-label'?: string;
    children?: DomSnapshotEntry[];
  }

  // Captures structural attributes only (never textContent, values, src URLs, or images)
  const captureComposerDomSnapshot = (
    rootEl: HTMLElement | null,
  ): DomSnapshotEntry | null => {
    if (!rootEl || !rootEl.isConnected) {
      return null;
    }
    const maxNodes = 60;
    const maxDepth = 6;
    const maxAriaLen = 40;
    let count = 0;

    const walk = (el: Element, depth: number): DomSnapshotEntry | null => {
      if (
        count >= maxNodes ||
        depth > maxDepth ||
        el.id === 'drawsearch-attach-toast-host'
      ) {
        return null;
      }
      count += 1;

      const entry: DomSnapshotEntry = {
        tagName: el.tagName.toUpperCase(),
      };
      const roleAttr = el.getAttribute('role');
      if (roleAttr) {
        entry.role = roleAttr;
      }
      const typeAttr = el.getAttribute('type');
      if (typeAttr) {
        entry.type = typeAttr;
      }
      const testIdAttr = el.getAttribute('data-testid');
      if (testIdAttr) {
        entry['data-testid'] = testIdAttr;
      }
      const ariaLabelAttr = el.getAttribute('aria-label');
      if (ariaLabelAttr) {
        entry['aria-label'] = ariaLabelAttr.slice(0, maxAriaLen);
      }

      if (depth < maxDepth && el.children.length > 0) {
        const childEntries: DomSnapshotEntry[] = [];
        for (let i = 0; i < el.children.length; i++) {
          if (count >= maxNodes) {
            break;
          }
          const snapped = walk(el.children[i], depth + 1);
          if (snapped) {
            childEntries.push(snapped);
          }
        }
        if (childEntries.length > 0) {
          entry.children = childEntries;
        }
      }

      return entry;
    };

    return walk(rootEl, 0);
  };

  const getDebugJsonString = (): string => {
    const snapshotContainer =
      latestInitialContainer && latestInitialContainer.isConnected
        ? latestInitialContainer
        : null;
    return JSON.stringify(
      {
        destination,
        readyState: latestReadyState,
        composer: latestComposerInfo,
        composerReplaced,
        replacedAtMs:
          typeof replacedAtMs === 'number' ? Math.round(replacedAtMs) : null,
        recoveryUsed,
        timeline: { ...timeline },
        biggestGap: computeBiggestGap(),
        gate: {
          satisfied: gateInfo.satisfied,
          fullySatisfied: gateInfo.fullySatisfied,
          reason: gateInfo.reason,
          timeMs: Math.round(gateInfo.timeMs),
        },
        methodsTried: methodResults.map((m) => ({
          method: m.method,
          executed: Boolean(m.executed),
          touched: Boolean(m.touched),
          returnedOk: Boolean(m.returnedOk),
          reason: m.reason,
          ok: Boolean(m.ok),
          startMs: Math.round(m.startMs),
          endMs: Math.round(m.endMs),
        })),
        actionLog: actionLog.map((a) => ({
          method: a.method,
          reason: a.reason,
          startMs: Math.round(a.startMs),
        })),
        domSnapshot: captureComposerDomSnapshot(snapshotContainer),
        pasteEvents: pasteEvents.map((p) => ({
          targetTag: p.targetTag,
          targetId: p.targetId,
          isTrusted: Boolean(p.isTrusted),
          filesLength: p.filesLength,
          itemsLength: p.itemsLength,
          timeMs: Math.round(p.timeMs),
        })),
        composerScopedEvidence: {
          thumbnailsBefore: latestThumbnailsBefore,
          thumbnailsAfter: latestThumbnailsAfter,
          heightBeforePx: latestHeightBefore,
          heightAfterPx: latestHeightAfter,
          firstAppearedMs:
            typeof firstEvidenceAtMs === 'number'
              ? Math.round(firstEvidenceAtMs)
              : 'never',
          duplicateSuspected: latestDuplicateSuspected,
        },
        documentEvidence: {
          countBefore: latestCountBefore,
          countAfter: latestCountAfter,
        },
        actions: actionsExecuted,
        totalTimeMs: Math.round(elapsed()),
        extensionVersion,
      },
      null,
      2,
    );
  };

  const failAndToast = (baseReason: string): AttachImageResult => {
    detachPasteListener();
    setLockStateOnExit('idle');
    printTimelineOnce();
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
      firstInjectionMs,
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

  const isRejectedPlaceholder = (el: Element | null): boolean => {
    if (!el) {
      return true;
    }
    if (el.getAttribute('aria-hidden') === 'true') {
      return true;
    }
    if (el instanceof HTMLElement) {
      const style = window.getComputedStyle(el);
      if (style.pointerEvents === 'none') {
        return true;
      }
    }
    let cur: Element | null = el;
    while (cur) {
      if (cur.id && cur.id.toLowerCase().includes('pending')) {
        return true;
      }
      if (cur.getAttribute('aria-hidden') === 'true') {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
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
        if (isVisibleFocusableComposer(match) && !isRejectedPlaceholder(match)) {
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

  const isComposerEvidenceConfirmed = (
    baselineThumbnails: number,
    currentThumbnails: number,
    baselineHeight: number | null,
    currentHeight: number | null,
  ): boolean =>
    currentThumbnails > baselineThumbnails ||
    hasHeightGrownEvidence(baselineHeight, currentHeight);

  const hasPreliminaryComposerEvidence = (
    containerEl: HTMLElement | null,
    baselineThumbnails: number,
    currentThumbnails: number,
    baselineHeight: number | null,
    currentHeight: number | null,
  ): boolean => {
    if (
      isComposerEvidenceConfirmed(
        baselineThumbnails,
        currentThumbnails,
        baselineHeight,
        currentHeight,
      )
    ) {
      return true;
    }
    if (!containerEl || !containerEl.isConnected) {
      return false;
    }
    return containerEl.querySelector('div[role="progressbar"]') !== null;
  };

  const hasAnyComposerCandidate = (): boolean => {
    for (const sel of config.composerSelectors) {
      if (sel === 'body') {
        continue;
      }
      if (document.querySelector(sel)) {
        return true;
      }
    }
    return Boolean(findLargestVisibleEditableElement());
  };

  const isInitializedEditor = (el: Element | null): el is HTMLElement => {
    if (
      !el ||
      isRejectedPlaceholder(el) ||
      !isVisibleFocusableComposer(el) ||
      !(el instanceof HTMLElement)
    ) {
      return false;
    }
    if (el.tagName === 'TEXTAREA') {
      return true;
    }
    const contentEditable =
      el.isContentEditable || el.getAttribute('contenteditable') === 'true';
    return contentEditable && el.classList.contains('ProseMirror');
  };

  const findBestPriorityComposer = (
    requireInitialized: boolean,
  ): HTMLElement | null => {
    for (const sel of config.composerSelectors) {
      if (sel === 'body') {
        continue;
      }
      const matches = document.querySelectorAll(sel);
      for (let i = 0; i < matches.length; i++) {
        const match = matches[i];
        if (isRejectedPlaceholder(match) || !isVisibleFocusableComposer(match)) {
          continue;
        }
        if (!requireInitialized || isInitializedEditor(match)) {
          return match as HTMLElement;
        }
      }
    }
    if (
      document.activeElement &&
      !isRejectedPlaceholder(document.activeElement) &&
      isVisibleFocusableComposer(document.activeElement)
    ) {
      if (!requireInitialized || isInitializedEditor(document.activeElement)) {
        return document.activeElement as HTMLElement;
      }
    }
    if (!requireInitialized) {
      const largest = findLargestVisibleEditableElement();
      if (largest && !isRejectedPlaceholder(largest)) {
        return largest;
      }
    }
    return null;
  };

  const trackComposerIdentity = (
    watchedNode: Element | null,
  ): void => {
    if (composerReplaced || !watchedNode) {
      return;
    }
    const bestNow = findBestPriorityComposer(false);
    const disconnected = !watchedNode.isConnected;
    const swappedToOther = Boolean(bestNow && bestNow !== watchedNode);
    if (disconnected || swappedToOther) {
      composerReplaced = true;
      replacedAtMs = Math.round(elapsed());
      console.log('[DrawSearch][attach][diag]', {
        stage: 'composer-replaced',
        composerReplaced: true,
        replacedAtMs,
        wasDisconnected: disconnected,
        newComposer: describeComposer(bestNow),
      });
    }
  };

  const waitForComposerEvidence = (
    baselineThumbnails: number,
    baselineHeight: number | null,
    initialContainer: HTMLElement | null,
    watchedNode: Element | null,
    timeoutMs: number,
  ): Promise<{ detected: boolean; firstEvidenceMs: number | null }> => {
    const initialContainerNow = getActiveContainer(initialContainer);
    const initialAfterHeight = measureContainerHeight(initialContainerNow);
    const initialAfterThumbs = countComposerThumbnails(initialContainerNow);
    if (
      timeline.firstEvidence === null &&
      hasPreliminaryComposerEvidence(
        initialContainerNow,
        baselineThumbnails,
        initialAfterThumbs,
        baselineHeight,
        initialAfterHeight,
      )
    ) {
      timeline.firstEvidence = Math.round(elapsed());
    }
    if (
      isComposerEvidenceConfirmed(
        baselineThumbnails,
        initialAfterThumbs,
        baselineHeight,
        initialAfterHeight,
      )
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
        trackComposerIdentity(watchedNode);
        const activeContainer = getActiveContainer(initialContainer);
        const afterHeight = measureContainerHeight(activeContainer);
        const afterThumbs = countComposerThumbnails(activeContainer);
        if (
          timeline.firstEvidence === null &&
          hasPreliminaryComposerEvidence(
            activeContainer,
            baselineThumbnails,
            afterThumbs,
            baselineHeight,
            afterHeight,
          )
        ) {
          timeline.firstEvidence = Math.round(elapsed());
        }
        if (
          isComposerEvidenceConfirmed(
            baselineThumbnails,
            afterThumbs,
            baselineHeight,
            afterHeight,
          )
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
      pollId = window.setInterval(check, 100);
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

  const countComposerThumbnails = (
    containerEl: HTMLElement | null,
  ): number => {
    if (!containerEl || !containerEl.isConnected) {
      return 0;
    }

    const uniqueImgSrcs = new Set<string>();
    const countedImgs = new Set<Element>();
    const imgs = containerEl.querySelectorAll('img[src]');
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i] as HTMLImageElement;
      if (img.id === 'drawsearch-attach-toast-host') {
        continue;
      }
      const rawSrc = img.getAttribute('src') || img.currentSrc || img.src || '';
      if (!rawSrc) {
        continue;
      }
      const insideButton = Boolean(img.closest?.('button, [role="button"]'));
      const isMediaBlobOrData =
        rawSrc.startsWith('blob:') || rawSrc.startsWith('data:');
      if (insideButton && !isMediaBlobOrData) {
        continue;
      }
      uniqueImgSrcs.add(rawSrc);
      countedImgs.add(img);
    }

    let extraTestIdCount = 0;
    const testIdNodes = containerEl.querySelectorAll(
      '[data-testid*="attach" i], [data-testid*="file-thumbnail" i]',
    );
    for (let i = 0; i < testIdNodes.length; i++) {
      const node = testIdNodes[i];
      if (node.id === 'drawsearch-attach-toast-host') {
        continue;
      }
      if (
        node.tagName === 'BUTTON' ||
        node.getAttribute('role') === 'button' ||
        node.tagName === 'INPUT'
      ) {
        continue;
      }
      // Avoid double-counting wrappers that already contain a counted <img> thumbnail
      let wrapsCountedImg = false;
      for (const imgEl of countedImgs) {
        if (node === imgEl || node.contains(imgEl)) {
          wrapsCountedImg = true;
          break;
        }
      }
      if (!wrapsCountedImg) {
        extraTestIdCount += 1;
      }
    }

    return uniqueImgSrcs.size + extraTestIdCount;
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
    thumbnailsBefore: number;
    thumbnailsAfter: number;
    duplicateSuspected: boolean;
    firstEvidenceMs: number | null;
  }): void => {
    latestReadyState = params.readyState;
    latestCountBefore = params.beforeCount;
    latestCountAfter = params.afterCount;
    latestHeightBefore = params.beforeHeight;
    latestHeightAfter = params.afterHeight;
    latestThumbnailsBefore = params.thumbnailsBefore;
    latestThumbnailsAfter = params.thumbnailsAfter;
    latestDuplicateSuspected = params.duplicateSuspected;
    firstEvidenceAtMs =
      typeof params.firstEvidenceMs === 'number'
        ? Math.round(params.firstEvidenceMs)
        : 'never';

    console.log('[DrawSearch][attach][diag]', {
      method: params.method,
      readyState: params.readyState,
      composer: latestComposerInfo,
      composerReplaced,
      replacedAtMs,
      recoveryUsed,
      timeline: { ...timeline },
      biggestGap: computeBiggestGap(),
      gate: gateInfo,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      composerHeightBefore: params.beforeHeight,
      composerHeightAfter: params.afterHeight,
      documentCountBefore: params.beforeCount,
      documentCountAfter: params.afterCount,
      thumbnailsBefore: params.thumbnailsBefore,
      thumbnailsAfter: params.thumbnailsAfter,
      duplicateSuspected: params.duplicateSuspected,
      pasteEvents: pasteEvents.slice(),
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
    thumbnailsBefore: number;
    initialContainer: HTMLElement | null;
    watchedNode: Element | null;
    actionElapsedMs: number;
  }): void => {
    const observeRoot = document.documentElement || document.body;
    let settled = false;
    let observer: MutationObserver | null = null;
    let pollId: number | null = null;
    let timerId: number | null = null;

    const cleanup = () => {
      detachPasteListener();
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

    const confirmLate = (
      afterCount: number,
      afterHeight: number | null,
      thumbnailsAfter: number,
    ) => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      const duplicateSuspected =
        actionsExecuted === 1 && thumbnailsAfter - params.thumbnailsBefore >= 2;
      const firstEvidenceMs = elapsed();
      const roundedConfirmed = Math.round(firstEvidenceMs);
      if (timeline.firstEvidence === null) {
        timeline.firstEvidence = roundedConfirmed;
      }
      if (timeline.confirmedEvidence === null) {
        timeline.confirmedEvidence = roundedConfirmed;
      }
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
        thumbnailsBefore: params.thumbnailsBefore,
        thumbnailsAfter,
        duplicateSuspected,
        firstEvidenceMs,
      });
      printTimelineOnce();
      if (duplicateSuspected) {
        showToast(
          'DrawSearch: the page added the image twice. You can remove one with its x button.',
          false,
          7000,
          getDebugJsonString,
        );
      } else {
        showToast(
          `DrawSearch: image attached (took ${tookSeconds} s)`,
          true,
          5000,
          getDebugJsonString,
        );
      }
    };

    const timeoutLate = () => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      trackComposerIdentity(params.watchedNode);
      const activeContainer = getActiveContainer(params.initialContainer);
      const afterCount = countDocumentAttachments();
      const afterHeight = measureContainerHeight(activeContainer);
      const thumbnailsAfter = countComposerThumbnails(activeContainer);
      const duplicateSuspected =
        actionsExecuted === 1 && thumbnailsAfter - params.thumbnailsBefore >= 2;
      logAttachDiag({
        method: params.method,
        readyState: params.readyState,
        hasFocus: params.hasFocus,
        activeElementTag: params.activeElementTag,
        beforeHeight: params.beforeHeight,
        afterHeight,
        beforeCount: params.beforeCount,
        afterCount,
        thumbnailsBefore: params.thumbnailsBefore,
        thumbnailsAfter,
        duplicateSuspected,
        firstEvidenceMs: null,
      });
      printTimelineOnce();
      showToast(
        'Image copied. If it is not in the chat box, click the box and press Ctrl+V.',
        false,
        6000,
        getDebugJsonString,
      );
    };

    const check = () => {
      trackComposerIdentity(params.watchedNode);
      const activeContainer = getActiveContainer(params.initialContainer);
      const afterHeight = measureContainerHeight(activeContainer);
      const thumbnailsAfter = countComposerThumbnails(activeContainer);
      if (
        timeline.firstEvidence === null &&
        hasPreliminaryComposerEvidence(
          activeContainer,
          params.thumbnailsBefore,
          thumbnailsAfter,
          params.beforeHeight,
          afterHeight,
        )
      ) {
        timeline.firstEvidence = Math.round(elapsed());
      }
      if (
        isComposerEvidenceConfirmed(
          params.thumbnailsBefore,
          thumbnailsAfter,
          params.beforeHeight,
          afterHeight,
        )
      ) {
        confirmLate(countDocumentAttachments(), afterHeight, thumbnailsAfter);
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
    thumbnailsBefore: number;
    initialContainer: HTMLElement | null;
    firstEvidenceMs: number | null;
  }): AttachImageResult => {
    detachPasteListener();
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    setLockStateOnExit('done');
    const activeContainer = getActiveContainer(params.initialContainer);
    const afterCount = countDocumentAttachments();
    const afterHeight = measureContainerHeight(activeContainer);
    const thumbnailsAfter = countComposerThumbnails(activeContainer);
    const duplicateSuspected =
      actionsExecuted === 1 && thumbnailsAfter - params.thumbnailsBefore >= 2;
    const confirmedMs = Math.round(params.firstEvidenceMs ?? totalMs);
    if (timeline.firstEvidence === null) {
      timeline.firstEvidence = confirmedMs;
    }
    if (timeline.confirmedEvidence === null) {
      timeline.confirmedEvidence = confirmedMs;
    }
    logAttachDiag({
      method: params.method,
      readyState: params.readyState,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      beforeHeight: params.beforeHeight,
      afterHeight,
      beforeCount: params.beforeCount,
      afterCount,
      thumbnailsBefore: params.thumbnailsBefore,
      thumbnailsAfter,
      duplicateSuspected,
      firstEvidenceMs: params.firstEvidenceMs ?? totalMs,
    });
    printTimelineOnce();
    tlog('success detected', {
      method: params.method,
      totalMs,
      pageReadyMs: readyMs,
      docBeforeCount: params.beforeCount,
      docAfterCount: afterCount,
      beforeHeight: params.beforeHeight,
      afterHeight,
      thumbnailsBefore: params.thumbnailsBefore,
      thumbnailsAfter,
      duplicateSuspected,
      composerReplaced,
      recoveryUsed,
      actions: actionsExecuted,
      hasFocus: params.hasFocus,
      readyState: params.readyState,
    });
    if (duplicateSuspected) {
      showToast(
        'DrawSearch: the page added the image twice. You can remove one with its x button.',
        false,
        7000,
        getDebugJsonString,
      );
    } else {
      showToast(
        `DrawSearch: attached via ${params.method} in ${Math.round(totalMs)} ms (page ready at ${Math.round(readyMs)} ms, actions=${actionsExecuted})`,
        true,
        5000,
        getDebugJsonString,
      );
    }
    return {
      ok: true,
      method: params.method,
      firstInjectionMs,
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
    thumbnailsBefore: number;
    initialContainer: HTMLElement | null;
    watchedNode: Element | null;
    actionElapsedMs: number;
  }): AttachImageResult => {
    const totalMs = elapsed();
    const readyMs = pageReadyMs ?? totalMs;
    setLockStateOnExit('maybe-done');
    const activeContainer = getActiveContainer(params.initialContainer);
    const afterCount = countDocumentAttachments();
    const afterHeight = measureContainerHeight(activeContainer);
    const thumbnailsAfter = countComposerThumbnails(activeContainer);
    const duplicateSuspected =
      actionsExecuted === 1 && thumbnailsAfter - params.thumbnailsBefore >= 2;
    logAttachDiag({
      method: params.method,
      readyState: params.readyState,
      hasFocus: params.hasFocus,
      activeElementTag: params.activeElementTag,
      beforeHeight: params.beforeHeight,
      afterHeight,
      beforeCount: params.beforeCount,
      afterCount,
      thumbnailsBefore: params.thumbnailsBefore,
      thumbnailsAfter,
      duplicateSuspected,
      firstEvidenceMs: null,
    });
    alog(
      `method="${params.method}" action returned true; no composer evidence -> maybe-done (watching ${lateConfirmationMs}ms with no new actions)`,
      {
        docBeforeCount: params.beforeCount,
        docAfterCount: afterCount,
        beforeHeight: params.beforeHeight,
        afterHeight,
        thumbnailsBefore: params.thumbnailsBefore,
        thumbnailsAfter,
        composerReplaced,
        recoveryUsed,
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
      thumbnailsBefore: params.thumbnailsBefore,
      initialContainer: params.initialContainer,
      watchedNode: params.watchedNode,
      actionElapsedMs: params.actionElapsedMs,
    });
    return {
      ok: true,
      maybeAttached: true,
      method: params.method,
      reason: 'maybe attached: action returned true without composer confirmation',
      firstInjectionMs,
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
   * Readiness gate before an attach action:
   * runs non-placeholder initialized-candidate stability (e.g. 250ms on ChatGPT, 500ms on Claude)
   * in parallel with container mutation quietness (total wait = max of both, not sum),
   * re-evaluating immediately on every mutation and focusin with <= 100ms fallback timer.
   */
  const waitForReadinessGate = (isPrimaryGate = true): Promise<{
    satisfied: boolean;
    fullySatisfied: boolean;
    proceedWithAction: boolean;
    timedOut: boolean;
    reason: string;
    timeMs: number;
    composerEl: HTMLElement | null;
  }> => {
    const gateStartMs = Date.now();
    const sinceGateStart = () => Date.now() - gateStartMs;
    const bodyRoot = document.body || document.documentElement;
    let watchedContainer: HTMLElement | null = null;
    let lastContainerMutationAtMs = Date.now();
    let stableCandidateEl: HTMLElement | null = null;
    let stableSinceMs = Date.now();

    return new Promise((resolve) => {
      let settled = false;
      let discoveryObserver: MutationObserver | null = null;
      let containerObserver: MutationObserver | null = null;
      let fallbackTimerId: number | null = null;

      const clearFallbackTimer = () => {
        if (fallbackTimerId !== null) {
          window.clearTimeout(fallbackTimerId);
          fallbackTimerId = null;
        }
      };

      const scheduleNextCheck = (delayMs: number) => {
        clearFallbackTimer();
        if (settled) {
          return;
        }
        const clamped = Math.max(
          1,
          Math.min(maxGateFallbackTickMs, Math.ceil(delayMs)),
        );
        fallbackTimerId = window.setTimeout(() => {
          fallbackTimerId = null;
          evaluate();
        }, clamped);
      };

      const ensureContainerObserver = (composerEl: HTMLElement | null) => {
        const nextContainer = composerEl ? findComposerContainer(composerEl) : null;
        if (nextContainer === watchedContainer) {
          return;
        }
        containerObserver?.disconnect();
        containerObserver = null;
        watchedContainer = nextContainer;
        if (isPrimaryGate) {
          timeline.containerQuietDone = null;
        }
        if (watchedContainer && typeof MutationObserver !== 'undefined') {
          lastContainerMutationAtMs = Date.now();
          containerObserver = new MutationObserver((mutations) => {
            const relevant = mutations.some((m) => {
              const t = m.target;
              return !(
                t instanceof Element && t.id === 'drawsearch-attach-toast-host'
              );
            });
            if (relevant) {
              lastContainerMutationAtMs = Date.now();
              if (isPrimaryGate) {
                timeline.containerQuietDone = null;
              }
              evaluate();
            }
          });
          containerObserver.observe(watchedContainer, {
            childList: true,
            subtree: true,
            attributes: true,
          });
        }
      };

      const finish = (result: {
        satisfied: boolean;
        fullySatisfied: boolean;
        proceedWithAction: boolean;
        timedOut: boolean;
        reason: string;
        composerEl: HTMLElement | null;
        quietMs: number;
        stableMs: number;
      }) => {
        if (settled) {
          return;
        }
        settled = true;
        clearFallbackTimer();
        discoveryObserver?.disconnect();
        containerObserver?.disconnect();
        window.removeEventListener('focusin', evaluate, true);

        const timeMs = sinceGateStart();
        if (isPrimaryGate && timeline.gateDone === null) {
          timeline.gateDone = Math.round(elapsed());
        }
        latestComposerInfo = describeComposer(result.composerEl);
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
          proceedWithAction: result.proceedWithAction,
          gateTimedOut: result.timedOut,
          gateReason: result.reason,
          gateTimeMs: Math.round(timeMs),
          readyState: document.readyState,
          composer: latestComposerInfo,
          quietMs: Math.round(result.quietMs),
          stableMs: Math.round(result.stableMs),
          hasFocus: document.hasFocus(),
          activeElementTag: document.activeElement?.tagName ?? null,
        });

        resolve({
          satisfied: result.satisfied,
          fullySatisfied: result.fullySatisfied,
          proceedWithAction: result.proceedWithAction,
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
        const elapsedGate = sinceGateStart();
        const initializedComposer = findBestPriorityComposer(true);
        const anyRealComposer =
          initializedComposer || findBestPriorityComposer(false);

        if (isPrimaryGate) {
          const seenNowMs = Math.round(elapsed());
          if (
            timeline.anyComposerCandidateSeen === null &&
            (anyRealComposer || hasAnyComposerCandidate())
          ) {
            timeline.anyComposerCandidateSeen = seenNowMs;
          }
          if (timeline.realComposerSeen === null && anyRealComposer) {
            timeline.realComposerSeen = seenNowMs;
            if (timeline.anyComposerCandidateSeen === null) {
              timeline.anyComposerCandidateSeen = seenNowMs;
            }
          }
        }

        if (initializedComposer && initializedComposer.isConnected) {
          if (initializedComposer !== stableCandidateEl) {
            stableCandidateEl = initializedComposer;
            stableSinceMs = now;
            if (isPrimaryGate) {
              timeline.candidateStableDone = null;
            }
          }
        } else {
          stableCandidateEl = null;
          stableSinceMs = now;
          if (isPrimaryGate) {
            timeline.candidateStableDone = null;
          }
        }

        ensureContainerObserver(initializedComposer || anyRealComposer);
        const quietMs = watchedContainer ? now - lastContainerMutationAtMs : 0;
        const stableMs = stableCandidateEl ? now - stableSinceMs : 0;

        if (isPrimaryGate) {
          if (
            initializedComposer &&
            stableMs >= readinessStableMs &&
            timeline.candidateStableDone === null
          ) {
            timeline.candidateStableDone = Math.round(elapsed());
          }
          if (
            watchedContainer &&
            quietMs >= readinessQuietMs &&
            timeline.containerQuietDone === null
          ) {
            timeline.containerQuietDone = Math.round(elapsed());
          }
        }

        if (
          initializedComposer &&
          stableMs >= readinessStableMs &&
          quietMs >= readinessQuietMs
        ) {
          finish({
            satisfied: true,
            fullySatisfied: true,
            proceedWithAction: true,
            timedOut: false,
            reason: 'ready-and-quiet',
            composerEl: initializedComposer,
            quietMs,
            stableMs,
          });
          return;
        }

        if (elapsedGate >= readinessCapMs) {
          if (anyRealComposer) {
            finish({
              satisfied: true,
              fullySatisfied: false,
              proceedWithAction: true,
              timedOut: true,
              reason: 'cap',
              composerEl: anyRealComposer,
              quietMs,
              stableMs,
            });
          } else {
            finish({
              satisfied: false,
              fullySatisfied: false,
              proceedWithAction: false,
              timedOut: true,
              reason: 'cap-no-composer',
              composerEl: null,
              quietMs,
              stableMs,
            });
          }
          return;
        }

        const stableRemaining = stableCandidateEl
          ? Math.max(0, readinessStableMs - stableMs)
          : maxGateFallbackTickMs;
        const quietRemaining = watchedContainer
          ? Math.max(0, readinessQuietMs - quietMs)
          : maxGateFallbackTickMs;
        const neededMs = Math.max(stableRemaining, quietRemaining);
        const capRemaining = Math.max(0, readinessCapMs - elapsedGate);
        scheduleNextCheck(Math.min(neededMs + 1, capRemaining + 1));
      };

      if (bodyRoot && typeof MutationObserver !== 'undefined') {
        discoveryObserver = new MutationObserver(() => {
          evaluate();
        });
        discoveryObserver.observe(bodyRoot, {
          childList: true,
          subtree: true,
        });
      }

      window.addEventListener('focusin', evaluate, true);
      evaluate();
    });
  };

  interface MethodExecutionOutcome {
    executed: boolean;
    touched: boolean;
    returnedOk: boolean;
    reason: string;
    mStart: number;
    actionReadyState: DocumentReadyState;
    actionHasFocus: boolean;
    actionActiveTag: string | null;
    beforeCount: number;
    beforeHeight: number | null;
    thumbnailsBefore: number;
    initialContainer: HTMLElement | null;
    entry: MethodTimingEntry;
  }

  const executeMethodOnce = (
    methodName: AttachMethodId,
    composerEl: HTMLElement | null,
    actionTriggerReason = 'primary-auto-attach',
  ): MethodExecutionOutcome => {
    const mStart = elapsed();
    const initialContainer = findComposerContainer(
      composerEl || document.activeElement,
    );
    if (initialContainer && !latestInitialContainer) {
      latestInitialContainer = initialContainer;
    }
    const beforeCount = countDocumentAttachments();
    const beforeHeight = measureContainerHeight(initialContainer);
    const thumbnailsBefore = countComposerThumbnails(initialContainer);
    const actionReadyState = document.readyState;
    const actionHasFocus = document.hasFocus();
    const actionActiveTag = document.activeElement?.tagName ?? null;

    const currentWindowActions = globalWindow.__drawsearchActionCount ?? 0;
    if (currentWindowActions >= maxActionsPerDoc) {
      const blockedReason = `blocked: window.__drawsearchActionCount already ${currentWindowActions}`;
      const blockedEntry: MethodTimingEntry = {
        method: methodName,
        executed: false,
        touched: false,
        returnedOk: false,
        reason: blockedReason,
        startMs: mStart,
        endMs: mStart,
        ok: false,
      };
      methodResults.push(blockedEntry);
      alog(`refused action method=${methodName} (${blockedReason})`);
      return {
        executed: false,
        touched: false,
        returnedOk: false,
        reason: blockedReason,
        mStart,
        actionReadyState,
        actionHasFocus,
        actionActiveTag,
        beforeCount,
        beforeHeight,
        thumbnailsBefore,
        initialContainer,
        entry: blockedEntry,
      };
    }

    let targetEl: Element | null = null;
    let execFn: (() => { returnedOk: boolean; touched: boolean; reason: string }) | null =
      null;
    let skipReason = `no target for ${methodName}`;

    if (methodName === 'file-input') {
      const fileInputEl = findBestImageFileInput(composerEl);
      const dt = fileInputEl ? buildDataTransfer() : null;
      if (!fileInputEl) {
        skipReason = 'no matching image <input type="file"> found';
        alog(`method="file-input" skipped: ${skipReason}`);
      } else if (!dt) {
        skipReason = 'missing image DataTransfer';
      } else {
        targetEl = fileInputEl;
        execFn = () => {
          fileInputEl.files = dt.files;
          fileInputEl.dispatchEvent(new Event('input', { bubbles: true }));
          fileInputEl.dispatchEvent(new Event('change', { bubbles: true }));
          const hasFilesAfter = (fileInputEl.files?.length ?? 0) > 0;
          return {
            returnedOk: hasFilesAfter,
            touched: true,
            reason: hasFilesAfter
              ? 'file-input-files-set-and-dispatched'
              : 'file-input-set-files-and-dispatched-events-then-files-cleared',
          };
        };
      }
    } else if (methodName === 'focused-paste') {
      const fallbackActive =
        document.activeElement &&
        !isRejectedPlaceholder(document.activeElement) &&
        isEditableElement(document.activeElement)
          ? document.activeElement
          : null;
      const targetComposer = composerEl || fallbackActive;
      if (!targetComposer) {
        skipReason = 'no focusable composer target found';
      } else {
        targetEl = targetComposer;
        execFn = () => {
          if (document.activeElement !== targetComposer) {
            focusAndPlaceCaret(targetComposer);
          }
          const okPaste = document.execCommand('paste');
          return {
            returnedOk: okPaste,
            touched: true,
            reason: okPaste
              ? 'execCommand-paste-returned-true'
              : 'execCommand-paste-returned-false',
          };
        };
      }
    } else if (methodName === 'simulated-paste') {
      const dt = composerEl ? buildDataTransfer() : null;
      if (!composerEl) {
        skipReason = 'no composer element for simulated-paste';
      } else if (!dt) {
        skipReason = 'missing image DataTransfer';
      } else {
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
          return {
            returnedOk: true,
            touched: true,
            reason: 'simulated-paste-dispatched',
          };
        };
      }
    } else if (methodName === 'drop') {
      const dt = composerEl ? buildDataTransfer() : null;
      if (!composerEl) {
        skipReason = 'no composer element for drop';
      } else if (!dt) {
        skipReason = 'missing image DataTransfer';
      } else {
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
          return {
            returnedOk: true,
            touched: true,
            reason: 'drop-events-dispatched',
          };
        };
      }
    }

    if (!execFn) {
      const skippedEntry: MethodTimingEntry = {
        method: methodName,
        executed: false,
        touched: false,
        returnedOk: false,
        reason: skipReason,
        startMs: mStart,
        endMs: mStart,
        ok: false,
      };
      methodResults.push(skippedEntry);
      return {
        executed: false,
        touched: false,
        returnedOk: false,
        reason: skipReason,
        mStart,
        actionReadyState,
        actionHasFocus,
        actionActiveTag,
        beforeCount,
        beforeHeight,
        thumbnailsBefore,
        initialContainer,
        entry: skippedEntry,
      };
    }

    const resolvedContainer =
      findComposerContainer(composerEl || targetEl || document.activeElement) ||
      initialContainer;
    if (resolvedContainer) {
      latestInitialContainer = resolvedContainer;
    }

    totalMethodAttempts += 1;
    if (timeline.actionStart === null) {
      timeline.actionStart = Math.round(mStart);
    }

    tlog(`method start: ${methodName}`, {
      beforeCount,
      beforeHeight,
      thumbnailsBefore,
      readyState: actionReadyState,
      hasFocus: actionHasFocus,
      activeElementTag: actionActiveTag,
    });

    globalWindow.__drawsearchActionCount = currentWindowActions + 1;
    actionsExecuted += 1;
    actionLog.push({
      method: methodName,
      reason: actionTriggerReason,
      startMs: Math.round(mStart),
    });

    let returnedOk = false;
    let touched = true;
    let actionReason = `${methodName}-executed`;
    try {
      const outcome = execFn();
      returnedOk = Boolean(outcome.returnedOk);
      touched = Boolean(outcome.touched);
      actionReason = outcome.reason;
      alog(
        `action method=${methodName} executed=true touched=${touched} returned=${returnedOk} actions=${actionsExecuted} windowActionCount=${globalWindow.__drawsearchActionCount}`,
      );
    } catch (err) {
      const mEnd = elapsed();
      const msg = err instanceof Error ? err.message : String(err);
      actionReason = `${methodName}: threw ${msg}`;
      const entry: MethodTimingEntry = {
        method: methodName,
        executed: true,
        touched: true,
        returnedOk: false,
        reason: actionReason,
        startMs: mStart,
        endMs: mEnd,
        ok: false,
      };
      methodResults.push(entry);
      const activeContainer = getActiveContainer(resolvedContainer);
      logAttachDiag({
        method: methodName,
        readyState: actionReadyState,
        hasFocus: actionHasFocus,
        activeElementTag: actionActiveTag,
        beforeHeight,
        afterHeight: measureContainerHeight(activeContainer),
        beforeCount,
        afterCount: countDocumentAttachments(),
        thumbnailsBefore,
        thumbnailsAfter: countComposerThumbnails(activeContainer),
        duplicateSuspected: false,
        firstEvidenceMs: null,
      });
      alog(`action method=${methodName} threw=${msg} actions=${actionsExecuted}`);
      failures.push(`${methodName}: ${msg}`);
      return {
        executed: true,
        touched: true,
        returnedOk: false,
        reason: actionReason,
        mStart,
        actionReadyState,
        actionHasFocus,
        actionActiveTag,
        beforeCount,
        beforeHeight,
        thumbnailsBefore,
        initialContainer: resolvedContainer,
        entry,
      };
    }

    const entry: MethodTimingEntry = {
      method: methodName,
      executed: true,
      touched,
      returnedOk,
      reason: actionReason,
      startMs: mStart,
      endMs: elapsed(),
      ok: false,
    };
    methodResults.push(entry);

    if (!returnedOk) {
      const activeContainer = getActiveContainer(resolvedContainer);
      logAttachDiag({
        method: methodName,
        readyState: actionReadyState,
        hasFocus: actionHasFocus,
        activeElementTag: actionActiveTag,
        beforeHeight,
        afterHeight: measureContainerHeight(activeContainer),
        beforeCount,
        afterCount: countDocumentAttachments(),
        thumbnailsBefore,
        thumbnailsAfter: countComposerThumbnails(activeContainer),
        duplicateSuspected: false,
        firstEvidenceMs: null,
      });
      tlog(`method end: ${methodName}`, {
        ok: false,
        executed: true,
        touched,
        returnedOk: false,
        reason: actionReason,
        durationMs: entry.endMs - mStart,
      });
      failures.push(`${methodName}: ${actionReason}`);
    }

    return {
      executed: true,
      touched,
      returnedOk,
      reason: actionReason,
      mStart,
      actionReadyState,
      actionHasFocus,
      actionActiveTag,
      beforeCount,
      beforeHeight,
      thumbnailsBefore,
      initialContainer: resolvedContainer,
      entry,
    };
  };

  // 1. Wait for readiness gate (per-site parallel stability + container quiet, cap 6s)
  const gate = await waitForReadinessGate(true);
  if (!gate.proceedWithAction) {
    setLockStateOnExit('idle');
    printTimelineOnce();
    showToast(
      'Image copied. Click the chat box and press Ctrl+V.',
      false,
      6000,
      getDebugJsonString,
    );
    return {
      ok: false,
      method: 'none',
      reason: gate.reason,
      firstInjectionMs,
      attempts: 0,
      actions: 0,
      hasFocus: document.hasFocus(),
      activeElementTag: document.activeElement?.tagName ?? null,
      readyState: document.readyState,
      methodResults,
    };
  }

  const resolvedComposer = gate.composerEl || findBestPriorityComposer(false);
  latestComposerInfo = describeComposer(resolvedComposer);
  if (resolvedComposer) {
    latestInitialContainer = findComposerContainer(resolvedComposer);
  }

  if (resolvedComposer) {
    pageReadyMs = elapsed();
  }

  // Record capture-phase paste events without interfering with page handlers
  attachPasteListener();

  const triedMethods = new Set<AttachMethodId>();
  let primaryOutcome: MethodExecutionOutcome | null = null;
  let primaryMethod: AttachMethodId | null = null;

  // 2. Execute methods in per-site order; stop immediately after ANY method touches the page (touched=true)
  // or when window.__drawsearchActionCount reaches 1 (never run a second action regardless of returnedOk).
  for (const methodName of methodOrder) {
    if (
      actionsExecuted >= maxActionsPerDoc ||
      (globalWindow.__drawsearchActionCount ?? 0) >= maxActionsPerDoc
    ) {
      break;
    }
    if (triedMethods.has(methodName)) {
      continue;
    }
    const res = executeMethodOnce(
      methodName,
      resolvedComposer,
      'primary-auto-attach',
    );
    triedMethods.add(methodName);
    if (res.touched || res.executed) {
      primaryOutcome = res;
      primaryMethod = methodName;
      break;
    }
  }

  if (!primaryOutcome || !primaryMethod) {
    return failAndToast(
      failures[0] || 'no composer or attach method found a target',
    );
  }

  // 3. Watch composer-scoped evidence + node identity after the single action
  const watchedNode: Element | null = resolvedComposer;
  const evidenceWaitMs = enableRecoveryAction ? recoveryDelayMs : detectLimitMs;
  const firstEvidence = await waitForComposerEvidence(
    primaryOutcome.thumbnailsBefore,
    primaryOutcome.beforeHeight,
    primaryOutcome.initialContainer,
    watchedNode,
    evidenceWaitMs,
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
      thumbnailsBefore: primaryOutcome.thumbnailsBefore,
      initialContainer: primaryOutcome.initialContainer,
      firstEvidenceMs: firstEvidence.firstEvidenceMs,
    });
  }

  // Check identity & composer-scoped evidence right at the wait boundary
  trackComposerIdentity(watchedNode);
  const checkContainerNow = getActiveContainer(primaryOutcome.initialContainer);
  if (
    isComposerEvidenceConfirmed(
      primaryOutcome.thumbnailsBefore,
      countComposerThumbnails(checkContainerNow),
      primaryOutcome.beforeHeight,
      measureContainerHeight(checkContainerNow),
    )
  ) {
    primaryOutcome.entry.endMs = elapsed();
    primaryOutcome.entry.ok = true;
    return succeed({
      method: primaryMethod,
      readyState: primaryOutcome.actionReadyState,
      hasFocus: primaryOutcome.actionHasFocus,
      activeElementTag: primaryOutcome.actionActiveTag,
      beforeCount: primaryOutcome.beforeCount,
      beforeHeight: primaryOutcome.beforeHeight,
      thumbnailsBefore: primaryOutcome.thumbnailsBefore,
      initialContainer: primaryOutcome.initialContainer,
      firstEvidenceMs: elapsed(),
    });
  }

  // 4. Second-chance recovery path (gated off by ENABLE_RECOVERY_ACTION=false & ENABLE_BACKUP_ACTION=false)
  const recoveryMethod = methodOrder.find((m) => m !== 'file-input') ?? null;
  if (
    enableRecoveryAction &&
    enableBackupAction &&
    composerReplaced &&
    actionsExecuted < maxActionsPerDoc &&
    (globalWindow.__drawsearchActionCount ?? 0) < maxActionsPerDoc &&
    recoveryMethod
  ) {
    const recoveryGate = await waitForReadinessGate(false);
    const recoveryComposer =
      recoveryGate.composerEl || findBestPriorityComposer(false);
    const recoveryContainer = findComposerContainer(recoveryComposer);

    // Re-check composer-scoped evidence right before acting: never act if already confirmed
    if (
      isComposerEvidenceConfirmed(
        primaryOutcome.thumbnailsBefore,
        countComposerThumbnails(recoveryContainer),
        primaryOutcome.beforeHeight,
        measureContainerHeight(recoveryContainer),
      )
    ) {
      return succeed({
        method: primaryMethod,
        readyState: primaryOutcome.actionReadyState,
        hasFocus: primaryOutcome.actionHasFocus,
        activeElementTag: primaryOutcome.actionActiveTag,
        beforeCount: primaryOutcome.beforeCount,
        beforeHeight: primaryOutcome.beforeHeight,
        thumbnailsBefore: primaryOutcome.thumbnailsBefore,
        initialContainer: recoveryContainer || primaryOutcome.initialContainer,
        firstEvidenceMs: elapsed(),
      });
    }

    if (recoveryGate.proceedWithAction && recoveryComposer) {
      latestComposerInfo = describeComposer(recoveryComposer);
      recoveryUsed = true;
      const recoveryRes = executeMethodOnce(
        recoveryMethod,
        recoveryComposer,
        'recovery-after-replace',
      );
      if (recoveryRes.executed) {
        const recoveryEvidence = await waitForComposerEvidence(
          recoveryRes.thumbnailsBefore,
          recoveryRes.beforeHeight,
          recoveryRes.initialContainer,
          recoveryComposer,
          detectLimitMs,
        );
        recoveryRes.entry.endMs = elapsed();
        recoveryRes.entry.ok = recoveryEvidence.detected;

        if (recoveryEvidence.detected) {
          return succeed({
            method: recoveryMethod,
            readyState: recoveryRes.actionReadyState,
            hasFocus: recoveryRes.actionHasFocus,
            activeElementTag: recoveryRes.actionActiveTag,
            beforeCount: recoveryRes.beforeCount,
            beforeHeight: recoveryRes.beforeHeight,
            thumbnailsBefore: recoveryRes.thumbnailsBefore,
            initialContainer: recoveryRes.initialContainer,
            firstEvidenceMs: recoveryEvidence.firstEvidenceMs,
          });
        }

        // Watch 8 seconds after recovery action with honest toast
        return maybeAttached({
          method: recoveryMethod,
          readyState: recoveryRes.actionReadyState,
          hasFocus: recoveryRes.actionHasFocus,
          activeElementTag: recoveryRes.actionActiveTag,
          beforeCount: recoveryRes.beforeCount,
          beforeHeight: recoveryRes.beforeHeight,
          thumbnailsBefore: recoveryRes.thumbnailsBefore,
          initialContainer: recoveryRes.initialContainer,
          watchedNode: recoveryComposer,
          actionElapsedMs: recoveryRes.mStart,
        });
      }
    }
  }

  // No recovery action ran; keep watching 8s after first action with honest toast
  return maybeAttached({
    method: primaryMethod,
    readyState: primaryOutcome.actionReadyState,
    hasFocus: primaryOutcome.actionHasFocus,
    activeElementTag: primaryOutcome.actionActiveTag,
    beforeCount: primaryOutcome.beforeCount,
    beforeHeight: primaryOutcome.beforeHeight,
    thumbnailsBefore: primaryOutcome.thumbnailsBefore,
    initialContainer: primaryOutcome.initialContainer,
    watchedNode,
    actionElapsedMs: primaryOutcome.mStart,
  });
}
