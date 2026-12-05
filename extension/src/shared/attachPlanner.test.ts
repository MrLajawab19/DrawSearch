import { describe, expect, it } from 'vitest';
import {
  createTabAttachState,
  handleAttemptSettled,
  handleTabCompleteEvent,
  isWithinAttachWindow,
} from './attachPlanner';

describe('attachPlanner: retry planning & per-tab guard', () => {
  it('launches on complete updates until ok=true, then blocks any further attach', () => {
    const state = createTabAttachState(42, 'run-1', 1000, 20000);

    // 1st complete -> attempt 1
    expect(handleTabCompleteEvent(state, 1500)).toEqual({
      action: 'launch',
      attempt: 1,
    });
    expect(handleAttemptSettled(state, false, 2200)).toEqual({
      action: 'wait-for-next-complete',
    });

    // 2nd complete (after redirect / SPA hydration) -> attempt 2 succeeds
    expect(handleTabCompleteEvent(state, 3000)).toEqual({
      action: 'launch',
      attempt: 2,
    });
    expect(handleAttemptSettled(state, true, 3500)).toEqual({
      action: 'done',
    });

    // Subsequent complete events on same tab must be ignored (per-tab guard)
    expect(handleTabCompleteEvent(state, 4000)).toEqual({
      action: 'ignore',
      reason: 'already-attached',
    });
    expect(state.attemptCount).toBe(2);
  });

  it('queues an overlapping complete event during redirect and retries once current fails', () => {
    const state = createTabAttachState(7, 'run-2', 0, 20000);

    expect(handleTabCompleteEvent(state, 500)).toEqual({
      action: 'launch',
      attempt: 1,
    });
    // Redirect triggers complete while attempt 1 is still in flight
    expect(handleTabCompleteEvent(state, 1000)).toEqual({
      action: 'queue',
    });
    // Attempt 1 fails -> queued complete launches attempt 2 immediately
    expect(handleAttemptSettled(state, false, 1500)).toEqual({
      action: 'retry-now',
      attempt: 2,
    });
    expect(handleAttemptSettled(state, true, 2000)).toEqual({
      action: 'done',
    });
  });

  it('stops retrying once the 20s window expires or tab closes', () => {
    const state = createTabAttachState(9, 'run-3', 1000, 20000);

    expect(isWithinAttachWindow(state, 20999)).toBe(true);
    expect(isWithinAttachWindow(state, 21000)).toBe(false);

    expect(handleTabCompleteEvent(state, 21000)).toEqual({
      action: 'ignore',
      reason: 'window-expired',
    });

    const closedState = createTabAttachState(10, 'run-4', 1000, 20000);
    expect(handleTabCompleteEvent(closedState, 1200)).toEqual({
      action: 'launch',
      attempt: 1,
    });
    closedState.closed = true;
    expect(handleAttemptSettled(closedState, false, 1500)).toEqual({
      action: 'give-up',
      reason: 'tab-closed',
    });
  });
});
