/**
 * Pure state machine for per-tab auto-attach retries and single-attach guard.
 */

export interface TabAttachState {
  tabId: number;
  runId: string;
  startedAtMs: number;
  windowMs: number;
  attemptCount: number;
  inFlight: boolean;
  pendingComplete: boolean;
  attached: boolean;
  closed: boolean;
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
    pendingComplete: false,
    attached: false,
    closed: false,
  };
}

export type TabCompleteDecision =
  | { action: 'launch'; attempt: number }
  | { action: 'queue' }
  | { action: 'ignore'; reason: string };

export function isWithinAttachWindow(
  state: TabAttachState,
  nowMs: number,
): boolean {
  return nowMs - state.startedAtMs < state.windowMs;
}

export function handleTabCompleteEvent(
  state: TabAttachState,
  nowMs: number,
): TabCompleteDecision {
  if (state.attached) {
    return { action: 'ignore', reason: 'already-attached' };
  }
  if (state.closed) {
    return { action: 'ignore', reason: 'tab-closed' };
  }
  if (!isWithinAttachWindow(state, nowMs)) {
    return { action: 'ignore', reason: 'window-expired' };
  }
  if (state.inFlight) {
    state.pendingComplete = true;
    return { action: 'queue' };
  }

  state.inFlight = true;
  state.pendingComplete = false;
  state.attemptCount += 1;
  return { action: 'launch', attempt: state.attemptCount };
}

export type AttemptCompletionDecision =
  | { action: 'done' }
  | { action: 'retry-now'; attempt: number }
  | { action: 'wait-for-next-complete' }
  | { action: 'give-up'; reason: string };

export function handleAttemptSettled(
  state: TabAttachState,
  ok: boolean,
  nowMs: number,
): AttemptCompletionDecision {
  state.inFlight = false;

  if (ok || state.attached) {
    state.attached = true;
    state.pendingComplete = false;
    return { action: 'done' };
  }

  if (state.closed) {
    state.pendingComplete = false;
    return { action: 'give-up', reason: 'tab-closed' };
  }

  if (!isWithinAttachWindow(state, nowMs)) {
    state.pendingComplete = false;
    return { action: 'give-up', reason: 'window-expired' };
  }

  if (state.pendingComplete) {
    state.pendingComplete = false;
    state.inFlight = true;
    state.attemptCount += 1;
    return { action: 'retry-now', attempt: state.attemptCount };
  }

  return { action: 'wait-for-next-complete' };
}
