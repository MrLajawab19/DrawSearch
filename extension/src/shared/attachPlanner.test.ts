import { describe, expect, it } from 'vitest';
import {
  ATTACH_FAILURE_COOLDOWN_MS,
  createTabAttachState,
  didAttachmentCountIncrease,
  doesUrlMatchOriginPattern,
  getFailureCooldownRemainingMs,
  handleAttemptSettled,
  isWithinAttachWindow,
  mayTryNextAttachMethod,
  shouldTriggerOnTabUpdate,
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
      doesUrlMatchOriginPattern('https://lens.google.com/', 'https://lens.google.com/*'),
    ).toBe(true);
    expect(
      doesUrlMatchOriginPattern('https://www.google.com/', 'https://lens.google.com/*'),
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
  it('never runs another attach method when the previous action returned true', () => {
    expect(mayTryNextAttachMethod('returned-true')).toBe(false);
    expect(mayTryNextAttachMethod('returned-false')).toBe(true);
    expect(mayTryNextAttachMethod('threw')).toBe(true);
  });

  it('detects document-wide attachment count increases accurately', () => {
    expect(didAttachmentCountIncrease(0, 0)).toBe(false);
    expect(didAttachmentCountIncrease(3, 3)).toBe(false);
    expect(didAttachmentCountIncrease(3, 4)).toBe(true);
    expect(didAttachmentCountIncrease(4, 2)).toBe(false);
  });
});
