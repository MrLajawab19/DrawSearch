/**
 * Pure state machine for per-tab early-injection auto-attach retries and single-attach guard.
 */

export interface TabAttachState {
  tabId: number;
  runId: string;
  startedAtMs: number;
  windowMs: number;
  attemptCount: number;
  inFlight: boolean;
  pendingRetry: boolean;
  attached: boolean;
  closed: boolean;
  lastInjectedUrl: string | null;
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
    startedAtMs,
    windowMs,
    attemptCount: 0,
    inFlight: false,
    pendingRetry: false,
    attached: false,
    closed: false,
    lastInjectedUrl: null,
  };
}

export type TabUpdateDecision =
  | { action: 'launch'; attempt: number; triggerReason: string }
  | { action: 'queue'; triggerReason: string }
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
 * Decides whether a tabs.onUpdated event should inject immediately (e.g. on loading
 * once URL commits on the destination origin, first update with URL, or on complete).
 */
export function shouldTriggerOnTabUpdate(
  state: TabAttachState,
  status: string | undefined,
  committedUrl: string | undefined,
  expectedOriginPattern: string,
  nowMs: number,
): TabUpdateDecision {
  if (state.attached) {
    return { action: 'ignore', reason: 'already-attached' };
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

  // Inject early when a committed URL on the destination origin appears (even during "loading"),
  // or when the tab reaches "complete".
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

  if (state.inFlight) {
    // Only queue another attempt if this looks like a new navigation / complete reload
    // while inFlight; same-DOM complete while attempt 1 is still observing stays queued only
    // in case attempt 1 fails cleanly or aborts.
    state.pendingRetry = true;
    return { action: 'queue', triggerReason };
  }

  state.inFlight = true;
  state.pendingRetry = false;
  state.attemptCount += 1;
  if (committedUrl) {
    state.lastInjectedUrl = committedUrl;
  }
  return { action: 'launch', attempt: state.attemptCount, triggerReason };
}

export type AttemptCompletionDecision =
  | { action: 'done' }
  | { action: 'retry-now'; attempt: number }
  | { action: 'wait-for-next-update' }
  | { action: 'give-up'; reason: string };

export function handleAttemptSettled(
  state: TabAttachState,
  ok: boolean,
  nowMs: number,
  latestUrl?: string,
): AttemptCompletionDecision {
  state.inFlight = false;

  if (ok || state.attached) {
    state.attached = true;
    state.pendingRetry = false;
    return { action: 'done' };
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
    state.inFlight = true;
    state.attemptCount += 1;
    if (latestUrl) {
      state.lastInjectedUrl = latestUrl;
    }
    return { action: 'retry-now', attempt: state.attemptCount };
  }

  return { action: 'wait-for-next-update' };
}

export interface FocusedPasteRetryInput {
  attemptNumber: number;
  maxRetries: number;
  countIncreased: boolean;
  isElementStillFocusedAndEditable: boolean;
  alreadyAttached: boolean;
}

export type FocusedPasteRetryDecision =
  | { action: 'attached' }
  | { action: 'retry'; nextAttempt: number }
  | { action: 'fallback'; reason: string };

/**
 * Pure retry planner for the focused-element paste method:
 * re-checks attachment counts first, retries up to maxRetries (3) while the
 * element stays focused & editable, and falls back to selector-based methods otherwise.
 */
export function decideFocusedPasteNextStep(
  input: FocusedPasteRetryInput,
): FocusedPasteRetryDecision {
  if (input.alreadyAttached || input.countIncreased) {
    return { action: 'attached' };
  }

  // attemptNumber 1 = initial try; retries remaining if attemptNumber <= maxRetries
  if (input.attemptNumber <= input.maxRetries) {
    if (!input.isElementStillFocusedAndEditable) {
      return {
        action: 'fallback',
        reason: 'active element lost focus before retry',
      };
    }
    return {
      action: 'retry',
      nextAttempt: input.attemptNumber + 1,
    };
  }

  return {
    action: 'fallback',
    reason: `no attachment after ${input.attemptNumber} focused-paste tries`,
  };
}
