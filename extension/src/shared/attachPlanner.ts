/**
 * Pure state machine and decision helpers for serialized, single-attach image automation.
 * Prevents duplicate pastes/uploads from overlapping tabs.onUpdated events or method retries.
 */

export type TabAttachStatus = 'idle' | 'injecting' | 'done' | 'failed';

export const ATTACH_FAILURE_COOLDOWN_MS = 300;
export const IN_PAGE_DETECT_TIMEOUT_MS = 2500;
export const LATE_CONFIRMATION_WINDOW_MS = 8000;
export const COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX = 24;
export const COMPOSER_ANCESTOR_MAX_LEVELS = 4;

export interface TabAttachState {
  tabId: number;
  runId: string;
  status: TabAttachStatus;
  startedAtMs: number;
  windowMs: number;
  attemptCount: number;
  lastFailedAtMs: number | null;
  pendingRetry: boolean;
  closed: boolean;
  lastInjectedUrl: string | null;
  lastTriggerReason: string | null;
}

export function createTabAttachState(
  tabId: number,
  runId: string,
  startedAtMs: number,
  windowMs = 20000,
): TabAttachState {
  return {
    tabId,
    runId,
    status: 'idle',
    startedAtMs,
    windowMs,
    attemptCount: 0,
    lastFailedAtMs: null,
    pendingRetry: false,
    closed: false,
    lastInjectedUrl: null,
    lastTriggerReason: null,
  };
}

export type TabUpdateDecision =
  | { action: 'launch'; attempt: number; triggerReason: string }
  | { action: 'queue'; triggerReason: string }
  | { action: 'wait-cooldown'; remainingMs: number; triggerReason: string }
  | { action: 'ignore'; reason: string };

export function isWithinAttachWindow(
  state: TabAttachState,
  nowMs: number,
): boolean {
  return nowMs - state.startedAtMs < state.windowMs;
}

/**
 * Checks whether a tab URL matches an optional_host_permissions pattern like "https://chatgpt.com/*".
 */
export function doesUrlMatchOriginPattern(
  url: string | undefined,
  originPattern: string,
): boolean {
  if (!url) {
    return false;
  }
  const normalizedPrefix = originPattern.endsWith('*')
    ? originPattern.slice(0, -1)
    : originPattern;
  return url.startsWith(normalizedPrefix);
}

/**
 * Computes remaining failure cooldown (ms) before another injection is permitted.
 */
export function getFailureCooldownRemainingMs(
  state: TabAttachState,
  nowMs: number,
  cooldownMs = ATTACH_FAILURE_COOLDOWN_MS,
): number {
  if (state.status !== 'failed' || state.lastFailedAtMs === null) {
    return 0;
  }
  const elapsedSinceFailure = nowMs - state.lastFailedAtMs;
  return Math.max(0, cooldownMs - elapsedSinceFailure);
}

/**
 * Serializes per-tab injections across tabs.onUpdated events using states:
 * { idle, injecting, done, failed }.
 * Never permits injection while status is 'injecting' or 'done', and enforces >= 300ms cooldown after 'failed'.
 */
export function shouldTriggerOnTabUpdate(
  state: TabAttachState,
  status: string | undefined,
  committedUrl: string | undefined,
  expectedOriginPattern: string,
  nowMs: number,
  cooldownMs = ATTACH_FAILURE_COOLDOWN_MS,
): TabUpdateDecision {
  if (state.status === 'done') {
    return { action: 'ignore', reason: 'blocked duplicate: state is done' };
  }
  if (state.closed) {
    return { action: 'ignore', reason: 'tab-closed' };
  }
  if (!isWithinAttachWindow(state, nowMs)) {
    return { action: 'ignore', reason: 'window-expired' };
  }

  const matchesExpectedOrigin = doesUrlMatchOriginPattern(
    committedUrl,
    expectedOriginPattern,
  );
  const isComplete = status === 'complete';
  const hasCommittedTargetUrl =
    Boolean(committedUrl) && matchesExpectedOrigin;

  let triggerReason: string | null = null;
  if (hasCommittedTargetUrl && state.attemptCount === 0) {
    triggerReason = status ? `first-committed-${status}` : 'first-committed-url';
  } else if (
    hasCommittedTargetUrl &&
    committedUrl &&
    state.lastInjectedUrl !== committedUrl
  ) {
    triggerReason = 'url-changed';
  } else if (isComplete) {
    triggerReason = 'status-complete';
  }

  if (!triggerReason) {
    return {
      action: 'ignore',
      reason: committedUrl
        ? 'waiting-for-navigation-or-complete'
        : 'no-committed-url-yet',
    };
  }

  if (state.status === 'injecting') {
    state.pendingRetry = true;
    state.lastTriggerReason = triggerReason;
    return { action: 'queue', triggerReason };
  }

  if (state.status === 'failed') {
    const remaining = getFailureCooldownRemainingMs(state, nowMs, cooldownMs);
    if (remaining > 0) {
      state.pendingRetry = true;
      state.lastTriggerReason = triggerReason;
      return { action: 'wait-cooldown', remainingMs: remaining, triggerReason };
    }
  }

  state.status = 'injecting';
  state.pendingRetry = false;
  state.attemptCount += 1;
  state.lastTriggerReason = triggerReason;
  if (committedUrl) {
    state.lastInjectedUrl = committedUrl;
  }
  return { action: 'launch', attempt: state.attemptCount, triggerReason };
}

export type AttemptCompletionDecision =
  | { action: 'done' }
  | { action: 'schedule-retry'; delayMs: number; reason: string }
  | { action: 'wait-for-next-update' }
  | { action: 'give-up'; reason: string };

/**
 * Transitions state from 'injecting' -> 'done' (when ok) or 'failed' (when !ok),
 * respecting the >= 300ms cooldown before any queued retry.
 */
export function handleAttemptSettled(
  state: TabAttachState,
  ok: boolean,
  nowMs: number,
  latestUrl?: string,
  cooldownMs = ATTACH_FAILURE_COOLDOWN_MS,
): AttemptCompletionDecision {
  if (ok || state.status === 'done') {
    state.status = 'done';
    state.pendingRetry = false;
    return { action: 'done' };
  }

  state.status = 'failed';
  state.lastFailedAtMs = nowMs;

  if (latestUrl) {
    state.lastInjectedUrl = latestUrl;
  }

  if (state.closed) {
    state.pendingRetry = false;
    return { action: 'give-up', reason: 'tab-closed' };
  }

  if (!isWithinAttachWindow(state, nowMs)) {
    state.pendingRetry = false;
    return { action: 'give-up', reason: 'window-expired' };
  }

  if (state.pendingRetry) {
    state.pendingRetry = false;
    return {
      action: 'schedule-retry',
      delayMs: cooldownMs,
      reason: state.lastTriggerReason || 'queued-update',
    };
  }

  return { action: 'wait-for-next-update' };
}

/**
 * Decides whether a follow-up fallback attach method may run after an action.
 * Never tries another method if the previous action returned true (even if DOM count didn't change yet).
 */
export function mayTryNextAttachMethod(
  actionOutcome: 'returned-true' | 'returned-false' | 'threw',
): boolean {
  return actionOutcome !== 'returned-true';
}

export function didAttachmentCountIncrease(
  beforeCount: number,
  afterCount: number,
): boolean {
  return afterCount > beforeCount;
}

/**
 * Selector-free visual evidence check: returns true when the composer container's
 * bounding height increased by at least 24 px compared to before the attach action.
 */
export function hasComposerHeightGrown(
  beforeHeightPx: number | null | undefined,
  afterHeightPx: number | null | undefined,
  minGrowthPx = COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX,
): boolean {
  if (
    typeof beforeHeightPx !== 'number' ||
    typeof afterHeightPx !== 'number' ||
    !Number.isFinite(beforeHeightPx) ||
    !Number.isFinite(afterHeightPx) ||
    beforeHeightPx <= 0 ||
    afterHeightPx <= 0
  ) {
    return false;
  }
  return afterHeightPx - beforeHeightPx >= minGrowthPx;
}

export type AttachmentEvidenceKind = 'count' | 'height' | 'both';

export function detectAttachmentEvidence(
  beforeCount: number,
  afterCount: number,
  beforeHeightPx: number | null | undefined,
  afterHeightPx: number | null | undefined,
  minGrowthPx = COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX,
): AttachmentEvidenceKind | null {
  const countGrown = didAttachmentCountIncrease(beforeCount, afterCount);
  const heightGrown = hasComposerHeightGrown(
    beforeHeightPx,
    afterHeightPx,
    minGrowthPx,
  );
  if (countGrown && heightGrown) {
    return 'both';
  }
  if (countGrown) {
    return 'count';
  }
  if (heightGrown) {
    return 'height';
  }
  return null;
}

export type LateConfirmationStatus = 'watching' | 'confirmed' | 'timed-out' | 'stopped';

export interface LateConfirmationState {
  status: LateConfirmationStatus;
  startedAtMs: number;
  actionStartedAtMs: number;
  windowMs: number;
  beforeCount: number;
  beforeHeightPx: number | null;
  firstEvidenceAtMs: number | null;
  evidenceKind: AttachmentEvidenceKind | null;
}

export type LateConfirmationDecision =
  | { action: 'continue' }
  | {
      action: 'confirm';
      elapsedTotalMs: number;
      tookSeconds: number;
      evidenceKind: AttachmentEvidenceKind;
    }
  | { action: 'timeout'; elapsedWindowMs: number }
  | { action: 'noop' };

export function createLateConfirmationState(params: {
  startedAtMs: number;
  actionStartedAtMs: number;
  windowMs?: number;
  beforeCount: number;
  beforeHeightPx: number | null;
}): LateConfirmationState {
  return {
    status: 'watching',
    startedAtMs: params.startedAtMs,
    actionStartedAtMs: params.actionStartedAtMs,
    windowMs: params.windowMs ?? LATE_CONFIRMATION_WINDOW_MS,
    beforeCount: params.beforeCount,
    beforeHeightPx: params.beforeHeightPx,
    firstEvidenceAtMs: null,
    evidenceKind: null,
  };
}

export function stepLateConfirmation(
  state: LateConfirmationState,
  check: {
    afterCount: number;
    afterHeightPx: number | null;
    nowMs: number;
    minGrowthPx?: number;
  },
): LateConfirmationDecision {
  if (state.status !== 'watching') {
    return { action: 'noop' };
  }

  const evidenceKind = detectAttachmentEvidence(
    state.beforeCount,
    check.afterCount,
    state.beforeHeightPx,
    check.afterHeightPx,
    check.minGrowthPx ?? COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX,
  );

  if (evidenceKind !== null) {
    state.status = 'confirmed';
    state.firstEvidenceAtMs = check.nowMs;
    state.evidenceKind = evidenceKind;
    const elapsedTotalMs = Math.max(0, check.nowMs - state.actionStartedAtMs);
    const tookSeconds = Math.max(1, Math.round(elapsedTotalMs / 1000));
    return {
      action: 'confirm',
      elapsedTotalMs,
      tookSeconds,
      evidenceKind,
    };
  }

  const elapsedWindowMs = check.nowMs - state.startedAtMs;
  if (elapsedWindowMs >= state.windowMs) {
    state.status = 'timed-out';
    return {
      action: 'timeout',
      elapsedWindowMs,
    };
  }

  return { action: 'continue' };
}

export function stopLateConfirmation(state: LateConfirmationState): void {
  if (state.status === 'watching') {
    state.status = 'stopped';
  }
}
