import { describe, expect, it } from 'vitest';
import {
  createTabAttachState,
  decideFocusedPasteNextStep,
  doesUrlMatchOriginPattern,
  handleAttemptSettled,
  isWithinAttachWindow,
  shouldTriggerOnTabUpdate,
} from './attachPlanner';

describe('attachPlanner: early injection timing, retries & per-tab guard', () => {
  it('injects immediately on loading once destination origin url commits, before complete', () => {
    const state = createTabAttachState(42, 'run-1', 1000, 20000);

    // Pre-commit event with no URL does not inject yet
    expect(
      shouldTriggerOnTabUpdate(state, 'loading', undefined, 'https://chatgpt.com/*', 1050),
    ).toEqual({
      action: 'ignore',
      reason: 'no-committed-url-yet',
    });

    // Committed destination URL during loading triggers attempt 1 immediately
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

    // Succeeds -> future complete updates on same tab are ignored forever (per-tab guard)
    expect(handleAttemptSettled(state, true, 1650)).toEqual({
      action: 'done',
    });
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
      reason: 'already-attached',
    });
  });

  it('queues an overlapping complete/redirect update while in flight and retries once settled as false', () => {
    const state = createTabAttachState(7, 'run-2', 0, 20000);

    expect(
      shouldTriggerOnTabUpdate(
        state,
        'loading',
        'https://claude.ai/new',
        'https://claude.ai/*',
        200,
      ),
    ).toEqual({
      action: 'launch',
      attempt: 1,
      triggerReason: 'first-committed-loading',
    });

    // Redirect or complete fires while attempt 1 is running
    expect(
      shouldTriggerOnTabUpdate(
        state,
        'complete',
        'https://claude.ai/chat/123',
        'https://claude.ai/*',
        900,
      ),
    ).toEqual({
      action: 'queue',
      triggerReason: 'url-changed',
    });

    // Attempt 1 fails -> immediate retry
    expect(handleAttemptSettled(state, false, 1200, 'https://claude.ai/chat/123')).toEqual({
      action: 'retry-now',
      attempt: 2,
    });
    expect(handleAttemptSettled(state, true, 1600)).toEqual({
      action: 'done',
    });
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
    expect(
      shouldTriggerOnTabUpdate(
        closedState,
        'complete',
        'https://chatgpt.com/',
        'https://chatgpt.com/*',
        1200,
      ).action,
    ).toBe('launch');
    closedState.closed = true;
    expect(handleAttemptSettled(closedState, false, 1500)).toEqual({
      action: 'give-up',
      reason: 'tab-closed',
    });
  });

  it('plans focused-element paste retries up to 3 times while focused and stops immediately on count increase or lost focus', () => {
    expect(
      decideFocusedPasteNextStep({
        attemptNumber: 1,
        maxRetries: 3,
        countIncreased: true,
        isElementStillFocusedAndEditable: true,
        alreadyAttached: false,
      }),
    ).toEqual({ action: 'attached' });

    expect(
      decideFocusedPasteNextStep({
        attemptNumber: 1,
        maxRetries: 3,
        countIncreased: false,
        isElementStillFocusedAndEditable: true,
        alreadyAttached: false,
      }),
    ).toEqual({ action: 'retry', nextAttempt: 2 });

    expect(
      decideFocusedPasteNextStep({
        attemptNumber: 3,
        maxRetries: 3,
        countIncreased: false,
        isElementStillFocusedAndEditable: true,
        alreadyAttached: false,
      }),
    ).toEqual({ action: 'retry', nextAttempt: 4 });

    // After initial + 3 retries (attempt 4), fall back to other methods
    expect(
      decideFocusedPasteNextStep({
        attemptNumber: 4,
        maxRetries: 3,
        countIncreased: false,
        isElementStillFocusedAndEditable: true,
        alreadyAttached: false,
      }).action,
    ).toBe('fallback');

    // Stops focused retries immediately if element loses focus
    expect(
      decideFocusedPasteNextStep({
        attemptNumber: 1,
        maxRetries: 3,
        countIncreased: false,
        isElementStillFocusedAndEditable: false,
        alreadyAttached: false,
      }),
    ).toEqual({
      action: 'fallback',
      reason: 'active element lost focus before retry',
    });
  });
});
