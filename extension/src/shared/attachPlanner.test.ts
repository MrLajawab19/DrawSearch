import { describe, expect, it } from 'vitest';
import {
  ATTACH_FAILURE_COOLDOWN_MS,
  BACKUP_WAIT_AFTER_FIRST_MS,
  canRunNextAttachMethod,
  classifyEvidence,
  COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX,
  countExecutedAttachActions,
  createLateConfirmationState,
  createTabAttachState,
  decideBackupAction,
  decideRecoveryAction,
  detectAttachmentEvidence,
  doesUrlMatchOriginPattern,
  evaluateParallelGateTiming,
  evaluateReadinessGate,
  GATE_FALLBACK_TIMER_MAX_MS,
  getFailureCooldownRemainingMs,
  handleAttemptSettled,
  hasComposerHeightGrown,
  isDuplicateAttachmentSuspected,
  isInitializedEditorDescriptor,
  isPlaceholderComposerCandidate,
  isWithinAttachWindow,
  LATE_CONFIRMATION_WINDOW_MS,
  MAX_ACTIONS_PER_DOCUMENT,
  mayTryNextAttachMethod,
  READINESS_GATE_CAP_MS,
  READINESS_QUIET_PERIOD_MS,
  READINESS_STABLE_CANDIDATE_MS,
  RECOVERY_CHECK_DELAY_MS,
  shouldTriggerOnTabUpdate,
  stepLateConfirmation,
  stopLateConfirmation,
} from './attachPlanner';

describe('attachPlanner: serialized per-tab state machine {idle, injecting, done, failed}', () => {
  it('launches on committed URL, blocks overlapping injections while injecting/done, and transitions to done', () => {
    const state = createTabAttachState(42, 'run-1', 1000, 20000);
    expect(state.status).toBe('idle');

    // Pre-commit event with no URL does not inject yet
    expect(
      shouldTriggerOnTabUpdate(state, 'loading', undefined, 'https://chatgpt.com/*', 1050),
    ).toEqual({
      action: 'ignore',
      reason: 'no-committed-url-yet',
    });
    expect(state.status).toBe('idle');

    // Committed destination URL transitions idle -> injecting
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'loading',
        'https://chatgpt.com/?q=hello',
        'https://chatgpt.com/*',
        1100,
      ),
    ).toEqual({
      action: 'launch',
      attempt: 1,
      triggerReason: 'first-committed-loading',
    });
    expect(state.status).toBe('injecting');

    // Overlapping complete event while injecting is refused/queued (never concurrent executeScript)
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'complete',
        'https://chatgpt.com/?q=hello',
        'https://chatgpt.com/*',
        1250,
      ),
    ).toEqual({
      action: 'queue',
      triggerReason: 'status-complete',
    });
    expect(state.attemptCount).toBe(1);

    // Succeeds -> state transitions injecting -> done and future updates are blocked forever
    expect(handleAttemptSettled(state, true, 1650)).toEqual({
      action: 'done',
    });
    expect(state.status).toBe('done');
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'complete',
        'https://chatgpt.com/?q=hello',
        'https://chatgpt.com/*',
        2500,
      ),
    ).toEqual({
      action: 'ignore',
      reason: 'blocked duplicate: state is done',
    });
  });

  it('transitions to failed on non-ok and enforces 300ms cooldown before next injection', () => {
    const state = createTabAttachState(7, 'run-2', 0, 20000);

    expect(
      shouldTriggerOnTabUpdate(
        state,
        'loading',
        'https://claude.ai/new',
        'https://claude.ai/*',
        200,
      ).action,
    ).toBe('launch');

    // Fails at 500ms without queued retry -> status becomes 'failed'
    expect(handleAttemptSettled(state, false, 500, 'https://claude.ai/new')).toEqual({
      action: 'wait-for-next-update',
    });
    expect(state.status).toBe('failed');
    expect(getFailureCooldownRemainingMs(state, 650)).toBe(150);

    // Update at 650ms (150ms after failure < 300ms cooldown) is refused with wait-cooldown
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'complete',
        'https://claude.ai/new',
        'https://claude.ai/*',
        650,
      ),
    ).toEqual({
      action: 'wait-cooldown',
      remainingMs: 150,
      triggerReason: 'status-complete',
    });
    expect(state.attemptCount).toBe(1);

    // After 300ms cooldown (>= 800ms), retry is permitted and transitions failed -> injecting
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'complete',
        'https://claude.ai/new',
        'https://claude.ai/*',
        500 + ATTACH_FAILURE_COOLDOWN_MS,
      ),
    ).toEqual({
      action: 'launch',
      attempt: 2,
      triggerReason: 'status-complete',
    });
    expect(state.status).toBe('injecting');
  });

  it('schedules retry with 300ms cooldown when an update queued while injecting', () => {
    const state = createTabAttachState(8, 'run-2b', 0, 20000);
    shouldTriggerOnTabUpdate(state, 'loading', 'https://claude.ai/new', 'https://claude.ai/*', 100);
    shouldTriggerOnTabUpdate(state, 'complete', 'https://claude.ai/chat/123', 'https://claude.ai/*', 300);

    expect(handleAttemptSettled(state, false, 900, 'https://claude.ai/chat/123')).toEqual({
      action: 'schedule-retry',
      delayMs: ATTACH_FAILURE_COOLDOWN_MS,
      reason: 'url-changed',
    });
    expect(state.status).toBe('failed');
  });

  it('validates origin matching and stops once 20s window expires or tab closes', () => {
    expect(
      doesUrlMatchOriginPattern('https://chatgpt.com/c/123', 'https://chatgpt.com/*'),
    ).toBe(true);
    expect(
      doesUrlMatchOriginPattern('https://www.google.com/', 'https://chatgpt.com/*'),
    ).toBe(false);

    const state = createTabAttachState(9, 'run-3', 1000, 20000);
    expect(isWithinAttachWindow(state, 20999)).toBe(true);
    expect(isWithinAttachWindow(state, 21000)).toBe(false);
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'complete',
        'https://chatgpt.com/',
        'https://chatgpt.com/*',
        21000,
      ),
    ).toEqual({
      action: 'ignore',
      reason: 'window-expired',
    });

    const closedState = createTabAttachState(10, 'run-4', 1000, 20000);
    shouldTriggerOnTabUpdate(closedState, 'complete', 'https://chatgpt.com/', 'https://chatgpt.com/*', 1200);
    closedState.closed = true;
    expect(handleAttemptSettled(closedState, false, 1500)).toEqual({
      action: 'give-up',
      reason: 'tab-closed',
    });
  });
});

describe('attachPlanner: method chaining & count comparison', () => {
  it('enforces absolute single-action and touched guards (no second action after touched=true)', () => {
    // (a) file-input touched page even though returnedOk=false -> focused-paste MUST NOT run
    expect(
      canRunNextAttachMethod({ touched: true, returnedOk: false }, 0),
    ).toEqual({
      allowed: false,
      reason: 'blocked: previous method already touched page state',
    });

    // (b) file-input found no element (touched=false) and guard=0 -> focused-paste may run once
    expect(
      canRunNextAttachMethod({ touched: false, returnedOk: false }, 0),
    ).toEqual({
      allowed: true,
      reason: 'previous-method-did-not-touch-page',
    });

    // (c) absolute window.__drawsearchActionCount guard blocks ANY second action when already >= 1
    expect(
      canRunNextAttachMethod({ touched: false, returnedOk: false }, 1),
    ).toEqual({
      allowed: false,
      reason: 'blocked: window.__drawsearchActionCount already reached 1',
    });
    expect(canRunNextAttachMethod(null, 1)).toEqual({
      allowed: false,
      reason: 'blocked: window.__drawsearchActionCount already reached 1',
    });

    // (d) actions counts executed methods only (skipped methods with executed=false do not increment)
    expect(
      countExecutedAttachActions([
        { executed: false },
        { executed: true },
      ]),
    ).toBe(1);
    expect(countExecutedAttachActions([{ executed: false }])).toBe(0);

    // Disabled recovery flag blocks second-chance action
    expect(
      decideRecoveryAction({
        enableRecoveryAction: false,
        evidenceStatus: 'none',
        composerReplaced: true,
        elapsedSinceFirstActionMs: 4200,
        actionsExecuted: 1,
        gateProceedWithAction: true,
        methodOrder: ['focused-paste'],
      }),
    ).toEqual({ run: false, reason: 'recovery-disabled' });
  });

  it('never runs another attach method when the previous action returned true', () => {
    expect(mayTryNextAttachMethod('returned-true')).toBe(false);
    expect(mayTryNextAttachMethod('returned-false')).toBe(true);
    expect(mayTryNextAttachMethod('threw')).toBe(true);
  });

  it('classifies evidence using composer thumbnails and >=24px height only, ignoring document counts', () => {
    // Real ChatGPT false-positive case: thumbs 0->0, height 36->52 (+16 < 24), doc 2->5
    expect(
      classifyEvidence({
        thumbBefore: 0,
        thumbAfter: 0,
        heightBefore: 36,
        heightAfter: 52,
        docBefore: 2,
        docAfter: 5,
      }),
    ).toBe('none');

    // Confirmed by thumbnail growth
    expect(
      classifyEvidence({
        thumbBefore: 0,
        thumbAfter: 1,
        heightBefore: 36,
        heightAfter: 36,
        docBefore: 2,
        docAfter: 2,
      }),
    ).toBe('confirmed');

    // Confirmed by >=24px composer container height growth
    expect(
      classifyEvidence({
        thumbBefore: 0,
        thumbAfter: 0,
        heightBefore: 36,
        heightAfter: 60,
        docBefore: 2,
        docAfter: 2,
      }),
    ).toBe('confirmed');
  });

  it('rejects placeholder candidates with pending ids, aria-hidden, or pointer-events none', () => {
    expect(
      isPlaceholderComposerCandidate({ id: 'pending-home-input' }),
    ).toBe(true);
    expect(
      isPlaceholderComposerCandidate({
        id: 'composer',
        ancestorIds: ['wrapper-pending-container'],
      }),
    ).toBe(true);
    expect(
      isPlaceholderComposerCandidate({
        id: 'prompt-textarea',
        ariaHidden: 'true',
      }),
    ).toBe(true);
    expect(
      isPlaceholderComposerCandidate({
        id: 'prompt-textarea',
        ancestorAriaHidden: ['true'],
      }),
    ).toBe(true);
    expect(
      isPlaceholderComposerCandidate({
        id: 'prompt-textarea',
        pointerEvents: 'none',
      }),
    ).toBe(true);
    expect(
      isPlaceholderComposerCandidate({
        id: 'prompt-textarea',
        ancestorIds: ['main-form'],
        ariaHidden: null,
        ancestorAriaHidden: ['false'],
        pointerEvents: 'auto',
      }),
    ).toBe(false);
  });

  it('detects composer height growth of at least 24 px cleanly', () => {
    expect(COMPOSER_HEIGHT_GROWTH_THRESHOLD_PX).toBe(24);
    expect(hasComposerHeightGrown(48, 48)).toBe(false);
    expect(hasComposerHeightGrown(48, 71)).toBe(false);
    expect(hasComposerHeightGrown(48, 72)).toBe(true);
    expect(hasComposerHeightGrown(48, 120)).toBe(true);
    expect(hasComposerHeightGrown(null, 120)).toBe(false);
    expect(hasComposerHeightGrown(48, null)).toBe(false);
    expect(hasComposerHeightGrown(0, 60)).toBe(false);

    expect(detectAttachmentEvidence(2, 2, 50, 70)).toBeNull();
    expect(detectAttachmentEvidence(2, 3, 50, 50)).toBe('count');
    expect(detectAttachmentEvidence(2, 2, 50, 74)).toBe('height');
    expect(detectAttachmentEvidence(2, 3, 50, 80)).toBe('both');
  });

  it('tracks late confirmation for early evidence, late evidence, and 8s timeout (never)', () => {
    expect(LATE_CONFIRMATION_WINDOW_MS).toBe(8000);

    // 1. Evidence early (right after entering late-confirmation window)
    const earlyState = createLateConfirmationState({
      startedAtMs: 2500,
      actionStartedAtMs: 1000,
      beforeCount: 1,
      beforeHeightPx: 52,
    });
    expect(
      stepLateConfirmation(earlyState, {
        afterCount: 2,
        afterHeightPx: 52,
        nowMs: 2800,
      }),
    ).toEqual({
      action: 'confirm',
      elapsedTotalMs: 1800,
      tookSeconds: 2,
      evidenceKind: 'count',
    });
    expect(earlyState.status).toBe('confirmed');
    expect(earlyState.firstEvidenceAtMs).toBe(2800);
    expect(
      stepLateConfirmation(earlyState, {
        afterCount: 2,
        afterHeightPx: 100,
        nowMs: 11000,
      }),
    ).toEqual({ action: 'noop' });

    // 2. Evidence late (via height growth at +7500ms within 8s window)
    const lateState = createLateConfirmationState({
      startedAtMs: 3000,
      actionStartedAtMs: 500,
      beforeCount: 0,
      beforeHeightPx: 44,
    });
    expect(
      stepLateConfirmation(lateState, {
        afterCount: 0,
        afterHeightPx: 60,
        nowMs: 7000,
      }),
    ).toEqual({ action: 'continue' });
    expect(
      stepLateConfirmation(lateState, {
        afterCount: 0,
        afterHeightPx: 72,
        nowMs: 10500,
      }),
    ).toEqual({
      action: 'confirm',
      elapsedTotalMs: 10000,
      tookSeconds: 10,
      evidenceKind: 'height',
    });
    expect(lateState.status).toBe('confirmed');

    // 3. Never (times out at +8000ms and stops observing)
    const neverState = createLateConfirmationState({
      startedAtMs: 2500,
      actionStartedAtMs: 0,
      beforeCount: 3,
      beforeHeightPx: 60,
    });
    expect(
      stepLateConfirmation(neverState, {
        afterCount: 3,
        afterHeightPx: 60,
        nowMs: 10499,
      }),
    ).toEqual({ action: 'continue' });
    expect(
      stepLateConfirmation(neverState, {
        afterCount: 3,
        afterHeightPx: 60,
        nowMs: 10500,
      }),
    ).toEqual({
      action: 'timeout',
      elapsedWindowMs: 8000,
    });
    expect(neverState.status).toBe('timed-out');
    expect(neverState.firstEvidenceAtMs).toBeNull();
    expect(
      stepLateConfirmation(neverState, {
        afterCount: 4,
        afterHeightPx: 120,
        nowMs: 11000,
      }),
    ).toEqual({ action: 'noop' });

    // 4. Stopped explicitly
    const stoppedState = createLateConfirmationState({
      startedAtMs: 0,
      actionStartedAtMs: 0,
      beforeCount: 0,
      beforeHeightPx: 40,
    });
    stopLateConfirmation(stoppedState);
    expect(stoppedState.status).toBe('stopped');
    expect(
      stepLateConfirmation(stoppedState, {
        afterCount: 1,
        afterHeightPx: 80,
        nowMs: 500,
      }),
    ).toEqual({ action: 'noop' });
  });

  it('evaluates readiness gate without readyState (waiting, ready-and-quiet, 6s cap, and cap-no-composer)', () => {
    expect(READINESS_QUIET_PERIOD_MS).toBe(500);
    expect(READINESS_STABLE_CANDIDATE_MS).toBe(500);
    expect(READINESS_GATE_CAP_MS).toBe(6000);

    expect(
      isInitializedEditorDescriptor({
        tagName: 'TEXTAREA',
        isContentEditable: false,
        classList: [],
      }),
    ).toBe(true);
    expect(
      isInitializedEditorDescriptor({
        tagName: 'DIV',
        isContentEditable: true,
        contentEditableAttr: 'true',
        classList: ['ProseMirror'],
      }),
    ).toBe(true);
    expect(
      isInitializedEditorDescriptor({
        tagName: 'DIV',
        isContentEditable: true,
        contentEditableAttr: 'true',
        classList: ['placeholder'],
      }),
    ).toBe(false);

    // Not ready: composer missing or placeholder
    expect(
      evaluateReadinessGate({
        composerFound: false,
        composerInitialized: false,
        sinceInjectionMs: 1200,
        quietMs: 800,
      }),
    ).toMatchObject({
      satisfied: false,
      proceedWithAction: false,
      reason: 'waiting',
    });

    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: true,
        composerIsPlaceholder: true,
        sameNodeStableMs: 700,
        sinceInjectionMs: 1200,
        quietMs: 800,
      }),
    ).toMatchObject({
      satisfied: false,
      proceedWithAction: false,
      reason: 'waiting',
    });

    // Not ready: node switched recently (< 500ms stability) or quiet < 500ms
    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: true,
        composerIsPlaceholder: false,
        sameNodeStableMs: 400,
        sinceInjectionMs: 800,
        quietMs: 600,
      }),
    ).toMatchObject({
      satisfied: false,
      proceedWithAction: false,
      reason: 'waiting',
    });

    // Ready + stable + quiet
    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: true,
        composerIsPlaceholder: false,
        sameNodeStableMs: 500,
        sinceInjectionMs: 950,
        quietMs: 500,
      }),
    ).toMatchObject({
      satisfied: true,
      fullySatisfied: true,
      proceedWithAction: true,
      timedOut: false,
      reason: 'ready-and-quiet',
    });

    // 6s cap with a non-placeholder candidate -> proceeds with 'cap'
    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: false,
        composerIsPlaceholder: false,
        hasNonPlaceholderCandidate: true,
        sameNodeStableMs: 200,
        sinceInjectionMs: 6000,
        quietMs: 100,
      }),
    ).toMatchObject({
      satisfied: true,
      fullySatisfied: false,
      proceedWithAction: true,
      timedOut: true,
      reason: 'cap',
    });

    // 6s cap with only placeholder or no composer -> skips action with 'cap-no-composer'
    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: true,
        composerIsPlaceholder: true,
        hasNonPlaceholderCandidate: false,
        sinceInjectionMs: 6000,
        quietMs: 900,
      }),
    ).toMatchObject({
      satisfied: false,
      fullySatisfied: false,
      proceedWithAction: false,
      timedOut: true,
      reason: 'cap-no-composer',
    });
  });

  it('runs candidate stability and container quietness in parallel (ready at max of both, fallback <= 100ms)', () => {
    expect(GATE_FALLBACK_TIMER_MAX_MS).toBe(100);

    // Candidate stabilizes at 1000+250=1250, container mutates at 1120 -> quiet at 1120+250=1370 -> max is 1370ms (not 1500ms)
    const beforeStable = evaluateParallelGateTiming({
      candidateReadyAtMs: 1000,
      lastContainerMutationAtMs: 1120,
      requiredStableMs: 250,
      requiredQuietMs: 250,
      nowMs: 1200,
      capRemainingMs: 5000,
    });
    expect(beforeStable.candidateStableDoneAtMs).toBe(1250);
    expect(beforeStable.containerQuietDoneAtMs).toBe(1370);
    expect(beforeStable.gateReadyAtMs).toBe(1370);
    expect(beforeStable.bothReady).toBe(false);
    expect(beforeStable.nextCheckDelayMs).toBeLessThanOrEqual(100);

    const stableButNotQuiet = evaluateParallelGateTiming({
      candidateReadyAtMs: 1000,
      lastContainerMutationAtMs: 1120,
      requiredStableMs: 250,
      requiredQuietMs: 250,
      nowMs: 1300,
      capRemainingMs: 4900,
    });
    expect(stableButNotQuiet.stableSatisfied).toBe(true);
    expect(stableButNotQuiet.quietSatisfied).toBe(false);
    expect(stableButNotQuiet.bothReady).toBe(false);
    expect(stableButNotQuiet.nextCheckDelayMs).toBe(71);

    const readyAtMax = evaluateParallelGateTiming({
      candidateReadyAtMs: 1000,
      lastContainerMutationAtMs: 1120,
      requiredStableMs: 250,
      requiredQuietMs: 250,
      nowMs: 1370,
      capRemainingMs: 4830,
    });
    expect(readyAtMax.stableSatisfied).toBe(true);
    expect(readyAtMax.quietSatisfied).toBe(true);
    expect(readyAtMax.bothReady).toBe(true);

    // Opposite order: container quiet earlier (1000+250=1250), candidate swapped at 1180 -> stable at 1430 -> max is 1430ms
    const quietFirst = evaluateParallelGateTiming({
      candidateReadyAtMs: 1180,
      lastContainerMutationAtMs: 1000,
      requiredStableMs: 250,
      requiredQuietMs: 250,
      nowMs: 1260,
    });
    expect(quietFirst.quietSatisfied).toBe(true);
    expect(quietFirst.stableSatisfied).toBe(false);
    expect(quietFirst.bothReady).toBe(false);
    expect(quietFirst.gateReadyAtMs).toBe(1430);
    expect(quietFirst.nextCheckDelayMs).toBe(100);

    // Per-site threshold override: ChatGPT 250/250 passes at 250ms while Claude 500/500 is still waiting at 250ms
    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: true,
        composerIsPlaceholder: false,
        sameNodeStableMs: 250,
        quietMs: 250,
        sinceInjectionMs: 250,
        requiredStableMs: 250,
        requiredQuietMs: 250,
      }).reason,
    ).toBe('ready-and-quiet');

    expect(
      evaluateReadinessGate({
        composerFound: true,
        composerInitialized: true,
        composerIsPlaceholder: false,
        sameNodeStableMs: 250,
        quietMs: 250,
        sinceInjectionMs: 250,
        requiredStableMs: 500,
        requiredQuietMs: 500,
      }).reason,
    ).toBe('waiting');
  });

  it('enforces all conditions for the 4s single recovery action', () => {
    expect(RECOVERY_CHECK_DELAY_MS).toBe(4000);
    const chatgptOrder = ['file-input', 'focused-paste', 'simulated-paste', 'drop'];

    expect(
      decideRecoveryAction({
        evidenceStatus: 'confirmed',
        composerReplaced: true,
        elapsedSinceFirstActionMs: 4100,
        actionsExecuted: 1,
        gateProceedWithAction: true,
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'evidence-already-confirmed' });

    expect(
      decideRecoveryAction({
        evidenceStatus: 'none',
        composerReplaced: false,
        elapsedSinceFirstActionMs: 4100,
        actionsExecuted: 1,
        gateProceedWithAction: true,
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'composer-not-replaced' });

    expect(
      decideRecoveryAction({
        evidenceStatus: 'none',
        composerReplaced: true,
        elapsedSinceFirstActionMs: 3900,
        actionsExecuted: 1,
        gateProceedWithAction: true,
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'before-4s-window' });

    expect(
      decideRecoveryAction({
        evidenceStatus: 'none',
        composerReplaced: true,
        elapsedSinceFirstActionMs: 4200,
        actionsExecuted: 2,
        gateProceedWithAction: true,
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'action-cap-reached' });

    expect(
      decideRecoveryAction({
        evidenceStatus: 'none',
        composerReplaced: true,
        elapsedSinceFirstActionMs: 4200,
        actionsExecuted: 1,
        gateProceedWithAction: false,
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'no-real-composer-after-gate' });

    // Eligible: picks first configured method that is NOT file-input ('focused-paste')
    expect(
      decideRecoveryAction({
        evidenceStatus: 'none',
        composerReplaced: true,
        elapsedSinceFirstActionMs: 4000,
        actionsExecuted: 1,
        gateProceedWithAction: true,
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: true, method: 'focused-paste' });
  });

  it('detects duplicate thumbnail suspicion only when a single action adds 2 or more thumbnails', () => {
    expect(isDuplicateAttachmentSuspected(0, 0, 1)).toBe(false);
    expect(isDuplicateAttachmentSuspected(0, 1, 1)).toBe(false);
    expect(isDuplicateAttachmentSuspected(0, 2, 1)).toBe(true);
    expect(isDuplicateAttachmentSuspected(1, 3, 1)).toBe(true);
    expect(isDuplicateAttachmentSuspected(0, 2, 2)).toBe(false);
  });

  it('enforces all conditions for the single controlled backup action', () => {
    expect(BACKUP_WAIT_AFTER_FIRST_MS).toBe(6000);
    expect(MAX_ACTIONS_PER_DOCUMENT).toBe(2);

    const chatgptOrder = ['file-input', 'focused-paste', 'simulated-paste', 'drop'];

    // Disabled by flag
    expect(
      decideBackupAction({
        enableBackupAction: false,
        actionsExecuted: 1,
        evidenceAppearedIn6s: false,
        attachmentExistsInComposerNow: false,
        gateFullySatisfied: false,
        firstMethod: 'file-input',
        triedMethods: ['file-input'],
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'backup-disabled' });

    // Blocked when cap of 2 reached
    expect(
      decideBackupAction({
        enableBackupAction: true,
        actionsExecuted: 2,
        evidenceAppearedIn6s: false,
        attachmentExistsInComposerNow: false,
        gateFullySatisfied: false,
        firstMethod: 'file-input',
        triedMethods: ['file-input', 'focused-paste'],
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'action-cap-reached' });

    // Blocked if evidence already appeared
    expect(
      decideBackupAction({
        enableBackupAction: true,
        actionsExecuted: 1,
        evidenceAppearedIn6s: true,
        attachmentExistsInComposerNow: false,
        gateFullySatisfied: false,
        firstMethod: 'file-input',
        triedMethods: ['file-input'],
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'evidence-appeared' });

    // Blocked if attachment element exists inside composer now
    expect(
      decideBackupAction({
        enableBackupAction: true,
        actionsExecuted: 1,
        evidenceAppearedIn6s: false,
        attachmentExistsInComposerNow: true,
        gateFullySatisfied: false,
        firstMethod: 'file-input',
        triedMethods: ['file-input'],
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'attachment-in-composer' });

    // Blocked if gate WAS fully satisfied and first method was NOT focused-paste
    expect(
      decideBackupAction({
        enableBackupAction: true,
        actionsExecuted: 1,
        evidenceAppearedIn6s: false,
        attachmentExistsInComposerNow: false,
        gateFullySatisfied: true,
        firstMethod: 'file-input',
        triedMethods: ['file-input'],
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: false, reason: 'gate-satisfied-and-not-focused-paste' });

    // Allowed when gate was NOT fully satisfied -> uses next untried method in order
    expect(
      decideBackupAction({
        enableBackupAction: true,
        actionsExecuted: 1,
        evidenceAppearedIn6s: false,
        attachmentExistsInComposerNow: false,
        gateFullySatisfied: false,
        firstMethod: 'file-input',
        triedMethods: ['file-input'],
        methodOrder: chatgptOrder,
      }),
    ).toEqual({ run: true, nextMethod: 'focused-paste' });

    // Allowed even when gate WAS fully satisfied if first method was focused-paste
    expect(
      decideBackupAction({
        enableBackupAction: true,
        actionsExecuted: 1,
        evidenceAppearedIn6s: false,
        attachmentExistsInComposerNow: false,
        gateFullySatisfied: true,
        firstMethod: 'focused-paste',
        triedMethods: ['focused-paste'],
        methodOrder: ['focused-paste', 'file-input', 'simulated-paste', 'drop'],
      }),
    ).toEqual({ run: true, nextMethod: 'file-input' });
  });
});
