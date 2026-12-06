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
export const READINESS_QUIET_PERIOD_MS = 500;
export const READINESS_STABLE_CANDIDATE_MS = 500;
export const READINESS_GATE_CAP_MS = 6000;
export const GATE_FALLBACK_TIMER_MAX_MS = 100;
export const RECOVERY_CHECK_DELAY_MS = 4000;
export const BACKUP_WAIT_AFTER_FIRST_MS = 6000;
export const MAX_ACTIONS_PER_DOCUMENT = 2;
export const MAX_DOCUMENT_TOUCHING_ACTIONS = 1;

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

export interface MethodAttemptOutcome {
  executed: boolean;
  touched: boolean;
  returnedOk: boolean;
  reason: string;
}

/**
 * Absolute single-action guard: once window.__drawsearchActionCount >= 1 OR any prior
 * method had touched=true, NO further method may run in this document regardless of returnedOk.
 * Only a method with touched=false (e.g. target element missing) may advance to the next method.
 */
export function canRunNextAttachMethod(
  previousOutcome: Pick<MethodAttemptOutcome, 'touched' | 'returnedOk'> | null,
  windowActionCount: number,
): { allowed: boolean; reason: string } {
  if (windowActionCount >= MAX_DOCUMENT_TOUCHING_ACTIONS) {
    return {
      allowed: false,
      reason: 'blocked: window.__drawsearchActionCount already reached 1',
    };
  }
  if (previousOutcome && previousOutcome.touched) {
    return {
      allowed: false,
      reason: 'blocked: previous method already touched page state',
    };
  }
  return {
    allowed: true,
    reason: previousOutcome
      ? 'previous-method-did-not-touch-page'
      : 'no-action-executed-yet',
  };
}

export function countExecutedAttachActions(
  outcomes: ReadonlyArray<Pick<MethodAttemptOutcome, 'executed'>>,
): number {
  let count = 0;
  for (const outcome of outcomes) {
    if (outcome.executed) {
      count += 1;
    }
  }
  return count;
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

export interface EvidenceClassificationInput {
  thumbBefore: number;
  thumbAfter: number;
  heightBefore: number | null | undefined;
  heightAfter: number | null | undefined;
  docBefore: number;
  docAfter: number;
}

export type EvidenceClassification = 'confirmed' | 'none';

/**
 * Composer-scoped success classification: confirms ONLY when thumbnail count inside
 * the composer container grew OR container height grew by >= 24 px.
 * Document-wide counts (docBefore/docAfter) are diagnostic only and never confirm success.
 */
export function classifyEvidence(
  input: EvidenceClassificationInput,
  minGrowthPx = COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX,
): EvidenceClassification {
  const thumbIncreased = input.thumbAfter > input.thumbBefore;
  const heightGrown = hasComposerHeightGrown(
    input.heightBefore,
    input.heightAfter,
    minGrowthPx,
  );
  return thumbIncreased || heightGrown ? 'confirmed' : 'none';
}

export function detectAttachmentEvidence(
  beforeThumbnails: number,
  afterThumbnails: number,
  beforeHeightPx: number | null | undefined,
  afterHeightPx: number | null | undefined,
  minGrowthPx = COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX,
): AttachmentEvidenceKind | null {
  const thumbGrown = afterThumbnails > beforeThumbnails;
  const heightGrown = hasComposerHeightGrown(
    beforeHeightPx,
    afterHeightPx,
    minGrowthPx,
  );
  if (thumbGrown && heightGrown) {
    return 'both';
  }
  if (thumbGrown) {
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

export interface ComposerCandidateDescriptor {
  id?: string | null;
  ancestorIds?: ReadonlyArray<string | null | undefined>;
  ariaHidden?: string | boolean | null;
  ancestorAriaHidden?: ReadonlyArray<string | boolean | null | undefined>;
  pointerEvents?: string | null;
}

/**
 * Returns true when a composer candidate is a placeholder or non-interactive element:
 * id or ancestor id contains "pending", element or ancestor is aria-hidden="true",
 * or computed pointer-events is "none".
 */
export function isPlaceholderComposerCandidate(
  candidate: ComposerCandidateDescriptor,
): boolean {
  const id = (candidate.id ?? '').toLowerCase();
  if (id.includes('pending')) {
    return true;
  }
  if (
    candidate.ancestorIds?.some((aid) =>
      (aid ?? '').toLowerCase().includes('pending'),
    )
  ) {
    return true;
  }
  if (
    candidate.ariaHidden === true ||
    String(candidate.ariaHidden ?? '').toLowerCase() === 'true'
  ) {
    return true;
  }
  if (
    candidate.ancestorAriaHidden?.some(
      (ah) => ah === true || String(ah ?? '').toLowerCase() === 'true',
    )
  ) {
    return true;
  }
  if ((candidate.pointerEvents ?? '').toLowerCase() === 'none') {
    return true;
  }
  return false;
}

export interface ReadinessGateInput {
  composerFound: boolean;
  composerInitialized: boolean;
  composerIsPlaceholder?: boolean;
  hasNonPlaceholderCandidate?: boolean;
  sameNodeStableMs?: number;
  sinceInjectionMs: number;
  quietMs: number;
  requiredStableMs?: number;
  requiredQuietMs?: number;
  capMs?: number;
}

export type ReadinessGateReason =
  | 'ready-and-quiet'
  | 'cap'
  | 'cap-no-composer'
  | 'waiting';

export interface ReadinessGateDecision {
  satisfied: boolean;
  fullySatisfied: boolean;
  proceedWithAction: boolean;
  timedOut: boolean;
  reason: ReadinessGateReason;
  details: {
    composerFound: boolean;
    composerInitialized: boolean;
    composerNotPlaceholder: boolean;
    stableSatisfied: boolean;
    quietSatisfied: boolean;
  };
}

export interface EditorDescriptor {
  tagName: string;
  isContentEditable: boolean;
  contentEditableAttr?: string | null;
  classList: ReadonlyArray<string>;
}

/**
 * Returns true when an editor element has finished initializing:
 * either a <textarea>, or contenteditable="true" with class "ProseMirror".
 */
export function isInitializedEditorDescriptor(
  editor: EditorDescriptor,
): boolean {
  if (editor.tagName.toUpperCase() === 'TEXTAREA') {
    return true;
  }
  const editable =
    editor.isContentEditable || editor.contentEditableAttr === 'true';
  return editable && editor.classList.includes('ProseMirror');
}

/**
 * Pure readiness gate before the first attach action:
 * Requires non-placeholder initialized composer stable as best candidate for 500ms,
 * plus 500ms container mutation quiet period, capped at 6 seconds from injection.
 * At the cap, proceeds only if a non-placeholder candidate exists (else "cap-no-composer").
 */
export function evaluateReadinessGate(
  input: ReadinessGateInput,
): ReadinessGateDecision {
  const requiredStableMs =
    input.requiredStableMs ?? READINESS_STABLE_CANDIDATE_MS;
  const requiredQuietMs = input.requiredQuietMs ?? READINESS_QUIET_PERIOD_MS;
  const capMs = input.capMs ?? READINESS_GATE_CAP_MS;

  const composerFound = Boolean(input.composerFound);
  const composerInitialized = Boolean(input.composerInitialized);
  const composerNotPlaceholder = !input.composerIsPlaceholder;
  const stableSatisfied =
    (input.sameNodeStableMs ?? requiredStableMs) >= requiredStableMs;
  const quietSatisfied = input.quietMs >= requiredQuietMs;

  const details = {
    composerFound,
    composerInitialized,
    composerNotPlaceholder,
    stableSatisfied,
    quietSatisfied,
  };

  if (
    composerFound &&
    composerInitialized &&
    composerNotPlaceholder &&
    stableSatisfied &&
    quietSatisfied
  ) {
    return {
      satisfied: true,
      fullySatisfied: true,
      proceedWithAction: true,
      timedOut: false,
      reason: 'ready-and-quiet',
      details,
    };
  }

  if (input.sinceInjectionMs >= capMs) {
    const hasRealComposer =
      input.hasNonPlaceholderCandidate ??
      (composerFound && composerNotPlaceholder);
    if (hasRealComposer) {
      return {
        satisfied: true,
        fullySatisfied: false,
        proceedWithAction: true,
        timedOut: true,
        reason: 'cap',
        details,
      };
    }
    return {
      satisfied: false,
      fullySatisfied: false,
      proceedWithAction: false,
      timedOut: true,
      reason: 'cap-no-composer',
      details,
    };
  }

  return {
    satisfied: false,
    fullySatisfied: false,
    proceedWithAction: false,
    timedOut: false,
    reason: 'waiting',
    details,
  };
}

export interface ParallelGateTimingInput {
  candidateReadyAtMs: number | null;
  lastContainerMutationAtMs: number | null;
  requiredStableMs: number;
  requiredQuietMs: number;
  nowMs: number;
  capRemainingMs?: number;
}

export interface ParallelGateTimingResult {
  candidateStableDoneAtMs: number | null;
  containerQuietDoneAtMs: number | null;
  gateReadyAtMs: number | null;
  stableSatisfied: boolean;
  quietSatisfied: boolean;
  bothReady: boolean;
  nextCheckDelayMs: number;
}

/**
 * Computes parallel completion time for stability + container quiet waits:
 * ready at max(candidateReadyAtMs + requiredStableMs, lastContainerMutationAtMs + requiredQuietMs),
 * and clamps the fallback timer delay to <= 100 ms.
 */
export function evaluateParallelGateTiming(
  input: ParallelGateTimingInput,
): ParallelGateTimingResult {
  const candidateStableDoneAtMs =
    input.candidateReadyAtMs !== null
      ? input.candidateReadyAtMs + input.requiredStableMs
      : null;
  const containerQuietDoneAtMs =
    input.lastContainerMutationAtMs !== null
      ? input.lastContainerMutationAtMs + input.requiredQuietMs
      : null;

  const stableRemaining =
    candidateStableDoneAtMs !== null
      ? Math.max(0, candidateStableDoneAtMs - input.nowMs)
      : GATE_FALLBACK_TIMER_MAX_MS;
  const quietRemaining =
    containerQuietDoneAtMs !== null
      ? Math.max(0, containerQuietDoneAtMs - input.nowMs)
      : GATE_FALLBACK_TIMER_MAX_MS;

  const stableSatisfied =
    candidateStableDoneAtMs !== null && input.nowMs >= candidateStableDoneAtMs;
  const quietSatisfied =
    containerQuietDoneAtMs !== null && input.nowMs >= containerQuietDoneAtMs;
  const gateReadyAtMs =
    candidateStableDoneAtMs !== null && containerQuietDoneAtMs !== null
      ? Math.max(candidateStableDoneAtMs, containerQuietDoneAtMs)
      : null;

  const neededMs = Math.max(stableRemaining, quietRemaining);
  const capBound =
    typeof input.capRemainingMs === 'number'
      ? Math.max(0, input.capRemainingMs) + 1
      : GATE_FALLBACK_TIMER_MAX_MS;
  const nextCheckDelayMs = Math.max(
    1,
    Math.min(GATE_FALLBACK_TIMER_MAX_MS, neededMs + 1, capBound),
  );

  return {
    candidateStableDoneAtMs,
    containerQuietDoneAtMs,
    gateReadyAtMs,
    stableSatisfied,
    quietSatisfied,
    bothReady: stableSatisfied && quietSatisfied,
    nextCheckDelayMs,
  };
}

export function isDuplicateAttachmentSuspected(
  thumbnailsBefore: number,
  thumbnailsAfter: number,
  actionsExecuted: number,
): boolean {
  return actionsExecuted === 1 && thumbnailsAfter - thumbnailsBefore >= 2;
}

export interface RecoveryActionCheckInput {
  enableRecoveryAction?: boolean;
  evidenceStatus: EvidenceClassification;
  composerReplaced: boolean;
  elapsedSinceFirstActionMs: number;
  actionsExecuted: number;
  maxActions?: number;
  gateProceedWithAction: boolean;
  methodOrder: ReadonlyArray<string>;
}

export type RecoveryActionDecision =
  | { run: true; method: string }
  | { run: false; reason: string };

/**
 * Pure recovery decision: gated behind enableRecoveryAction; runs ONE extra action
 * 4s after the first action ONLY when enabled, composer-scoped evidence is not confirmed,
 * composerReplaced is true, actions < maxActions, and readiness gate on the new composer succeeded.
 */
export function decideRecoveryAction(
  input: RecoveryActionCheckInput,
): RecoveryActionDecision {
  if (input.enableRecoveryAction === false) {
    return { run: false, reason: 'recovery-disabled' };
  }
  const maxActions = input.maxActions ?? MAX_ACTIONS_PER_DOCUMENT;
  if (input.evidenceStatus === 'confirmed') {
    return { run: false, reason: 'evidence-already-confirmed' };
  }
  if (!input.composerReplaced) {
    return { run: false, reason: 'composer-not-replaced' };
  }
  if (input.elapsedSinceFirstActionMs < RECOVERY_CHECK_DELAY_MS) {
    return { run: false, reason: 'before-4s-window' };
  }
  if (input.actionsExecuted >= maxActions) {
    return { run: false, reason: 'action-cap-reached' };
  }
  if (!input.gateProceedWithAction) {
    return { run: false, reason: 'no-real-composer-after-gate' };
  }

  const method = input.methodOrder.find((m) => m !== 'file-input');
  if (!method) {
    return { run: false, reason: 'no-non-file-input-method' };
  }
  return { run: true, method };
}

export interface BackupActionCheckInput {
  enableBackupAction: boolean;
  actionsExecuted: number;
  maxActions?: number;
  evidenceAppearedIn6s: boolean;
  attachmentExistsInComposerNow: boolean;
  gateFullySatisfied: boolean;
  firstMethod: string;
  triedMethods: ReadonlyArray<string>;
  methodOrder: ReadonlyArray<string>;
}

export type BackupActionDecision =
  | { run: true; nextMethod: string }
  | { run: false; reason: string };

/**
 * Pure controlled-backup decision: allows at most one extra action (next untried method
 * in site order, total actions capped at 2) only when 6s passed without evidence,
 * no attachment element exists in the composer now, and either the gate was not fully
 * satisfied or the first method was focused-paste.
 */
export function decideBackupAction(
  input: BackupActionCheckInput,
): BackupActionDecision {
  if (!input.enableBackupAction) {
    return { run: false, reason: 'backup-disabled' };
  }
  const maxActions = input.maxActions ?? MAX_ACTIONS_PER_DOCUMENT;
  if (input.actionsExecuted >= maxActions) {
    return { run: false, reason: 'action-cap-reached' };
  }
  if (input.evidenceAppearedIn6s) {
    return { run: false, reason: 'evidence-appeared' };
  }
  if (input.attachmentExistsInComposerNow) {
    return { run: false, reason: 'attachment-in-composer' };
  }
  if (input.gateFullySatisfied && input.firstMethod !== 'focused-paste') {
    return { run: false, reason: 'gate-satisfied-and-not-focused-paste' };
  }

  const nextMethod = input.methodOrder.find(
    (method) => !input.triedMethods.includes(method),
  );
  if (!nextMethod) {
    return { run: false, reason: 'no-untried-method' };
  }

  return { run: true, nextMethod };
}
