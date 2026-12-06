import { describe, expect, it } from 'vitest';
import {
  ATTACH_DETECT_TIMEOUT_MS,
  ATTACH_TARGETS,
  ATTACH_WAIT_TIMEOUT_MS,
  buildAttachDebugInfoJson,
  buildAttachFailureReason,
  buildAttachTimeline,
  buildAttachmentCheckSelectors,
  CHATGPT_AUTO_ATTACH_VISIBLE,
  CHATGPT_GATE_QUIET_MS,
  CHATGPT_GATE_STABLE_MS,
  CHATGPT_USE_FILE_INPUT,
  CLAUDE_GATE_QUIET_MS,
  CLAUDE_GATE_STABLE_MS,
  decodeDataUrlToBytes,
  DOM_SNAPSHOT_ARIA_LABEL_MAX_CHARS,
  DOM_SNAPSHOT_MAX_DEPTH,
  DOM_SNAPSHOT_MAX_NODES,
  ENABLE_BACKUP_ACTION,
  ENABLE_RECOVERY_ACTION,
  findBiggestTimelineGap,
  formatAttachFailureToast,
  formatAttachSuccessToast,
  formatAttachTimelineLine,
  formatAttachTimingSummary,
  GENERIC_ATTACHMENT_SELECTORS,
  getAttachTarget,
  getOriginPatternForDestination,
  getPermissionsToRemoveOnDisable,
  getRequestPermissionsPayload,
  getVisibleAutoAttachSiteIds,
  hasNewAttachmentCount,
  isAutoAttachSite,
  ORDERED_ATTACH_SITE_IDS,
  planImageDestinationAction,
  sanitizeDomSnapshot,
} from './attachTargets';

describe('attachTargets: destination to origin mapping & selectors', () => {
  it('maps ChatGPT and Claude only as auto-attach targets', () => {
    expect(ORDERED_ATTACH_SITE_IDS).toEqual(['chatgpt', 'claude']);
    expect(CHATGPT_AUTO_ATTACH_VISIBLE).toBe(true);
    expect(getVisibleAutoAttachSiteIds(true)).toEqual(['chatgpt', 'claude']);
    expect(getVisibleAutoAttachSiteIds(false)).toEqual(['claude']);
    expect(isAutoAttachSite('chatgpt')).toBe(true);
    expect(isAutoAttachSite('claude')).toBe(true);
    expect(isAutoAttachSite('google')).toBe(false);
    expect(getOriginPatternForDestination('chatgpt')).toBe(
      'https://chatgpt.com/*',
    );
    expect(getOriginPatternForDestination('claude')).toBe(
      'https://claude.ai/*',
    );
  });

  it('stores composer and file input selectors cleanly per site entry in ATTACH_TARGETS', () => {
    expect(getAttachTarget('chatgpt').composerSelectors).toEqual([
      '#prompt-textarea',
      'main form .ProseMirror[contenteditable="true"]',
      'form .ProseMirror[contenteditable="true"]',
      'textarea',
    ]);
    expect(ATTACH_TARGETS.claude.composerSelectors).toEqual([
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"]',
    ]);
    expect(ATTACH_TARGETS.claude.fileInputSelectors).toEqual([
      'input[type="file"]',
    ]);
    expect(ENABLE_BACKUP_ACTION).toBe(false);
    expect(ENABLE_RECOVERY_ACTION).toBe(false);
    expect(CHATGPT_USE_FILE_INPUT).toBe(false);
    expect(ATTACH_TARGETS.chatgpt.methodOrder).toEqual(['focused-paste']);
    expect(ATTACH_TARGETS.chatgpt.enableBackupAction).toBe(false);
    expect(ATTACH_TARGETS.chatgpt.enableRecoveryAction).toBe(false);
    expect(ATTACH_TARGETS.claude.methodOrder).toEqual([
      'focused-paste',
      'file-input',
      'simulated-paste',
      'drop',
    ]);
    expect(ATTACH_TARGETS.claude.enableBackupAction).toBe(false);
    expect(ATTACH_TARGETS.claude.enableRecoveryAction).toBe(false);
    expect(CHATGPT_GATE_STABLE_MS).toBe(250);
    expect(CHATGPT_GATE_QUIET_MS).toBe(250);
    expect(CLAUDE_GATE_STABLE_MS).toBe(500);
    expect(CLAUDE_GATE_QUIET_MS).toBe(500);
    expect(ATTACH_TARGETS.chatgpt.gateStableMs).toBe(250);
    expect(ATTACH_TARGETS.chatgpt.gateQuietMs).toBe(250);
    expect(ATTACH_TARGETS.claude.gateStableMs).toBe(500);
    expect(ATTACH_TARGETS.claude.gateQuietMs).toBe(500);
  });

  it('builds combined origin + clipboardRead permission request and selective remove payloads', () => {
    expect(getRequestPermissionsPayload('claude')).toEqual({
      permissions: ['clipboardRead'],
      origins: ['https://claude.ai/*'],
    });

    // When another site stays enabled, keep clipboardRead
    expect(
      getPermissionsToRemoveOnDisable('chatgpt', ['chatgpt', 'claude']),
    ).toEqual({
      origins: ['https://chatgpt.com/*'],
    });

    // When last enabled site is disabled, also revoke clipboardRead
    expect(getPermissionsToRemoveOnDisable('chatgpt', ['chatgpt'])).toEqual({
      permissions: ['clipboardRead'],
      origins: ['https://chatgpt.com/*'],
    });
  });
});

describe('attachTargets: decodeDataUrlToBytes', () => {
  it('decodes base64 PNG data URL to exact MIME type and byte array via atob', () => {
    const sampleBytes = [137, 80, 78, 71, 13, 10, 26, 10];
    const base64 = Buffer.from(sampleBytes).toString('base64');
    const decoded = decodeDataUrlToBytes(`data:image/png;base64,${base64}`);

    expect(decoded.mimeType).toBe('image/png');
    expect(Array.from(decoded.bytes)).toEqual(sampleBytes);
  });

  it('decodes a small 1x1 PNG data URL cleanly to image/png bytes', () => {
    const tinyPngDataUrl =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const decoded = decodeDataUrlToBytes(tinyPngDataUrl);
    expect(decoded.mimeType).toBe('image/png');
    expect(Array.from(decoded.bytes.slice(0, 8))).toEqual([
      137, 80, 78, 71, 13, 10, 26, 10,
    ]);
    expect(decoded.bytes.length).toBeGreaterThan(20);
  });

  it('throws on malformed or non-base64 data URLs', () => {
    expect(() => decodeDataUrlToBytes('https://example.com/a.png')).toThrow();
    expect(() => decodeDataUrlToBytes('data:text/plain,hello')).toThrow();
  });
});

describe('attachTargets: permission decision logic', () => {
  it('enables auto-attach only when BOTH site origin and clipboardRead are granted', () => {
    expect(planImageDestinationAction('claude', true, true)).toEqual({
      openTab: true,
      runAutoAttach: true,
      openExtensionUploadPage: false,
      showEnableAutoAttachLink: false,
      originPattern: 'https://claude.ai/*',
    });
    expect(planImageDestinationAction('claude', true, false)).toEqual({
      openTab: true,
      runAutoAttach: false,
      openExtensionUploadPage: false,
      showEnableAutoAttachLink: true,
      originPattern: 'https://claude.ai/*',
    });
  });

  it('falls back to clipboard + Turn on auto-attach link when ChatGPT/Claude permission is absent', () => {
    expect(planImageDestinationAction('chatgpt', false, false)).toEqual({
      openTab: true,
      runAutoAttach: false,
      openExtensionUploadPage: false,
      showEnableAutoAttachLink: true,
      originPattern: 'https://chatgpt.com/*',
    });
  });

  it('routes Google to the extension upload page with no script injection and no badge', () => {
    expect(planImageDestinationAction('google', true, true)).toEqual({
      openTab: true,
      runAutoAttach: false,
      openExtensionUploadPage: true,
      showEnableAutoAttachLink: false,
      originPattern: null,
    });
    expect(planImageDestinationAction('google', false, false)).toEqual({
      openTab: true,
      runAutoAttach: false,
      openExtensionUploadPage: true,
      showEnableAutoAttachLink: false,
      originPattern: null,
    });
  });
});

describe('attachTargets: fast count-based detection & timing summary formatting', () => {
  it('uses a 2500ms document detection limit and detects increases cleanly across re-checks', () => {
    expect(ATTACH_DETECT_TIMEOUT_MS).toBe(2500);
    expect(hasNewAttachmentCount(2, 2)).toBe(false);
    expect(hasNewAttachmentCount(2, 3)).toBe(true);

    const selectors = buildAttachmentCheckSelectors(ATTACH_TARGETS.chatgpt);
    for (const generic of GENERIC_ATTACHMENT_SELECTORS) {
      expect(selectors).toContain(generic);
    }
    expect(selectors).toContain('form img');
  });

  it('formats a single copyable [DrawSearch][attach][t] SUMMARY line with all stage timings', () => {
    const line = formatAttachTimingSummary({
      destination: 'chatgpt',
      ok: true,
      method: 'execCommand-paste',
      clipboardMs: 14,
      tabCreatedMs: 32,
      firstUpdateMs: 95,
      firstUpdateStatus: 'loading',
      firstCompleteMs: 1420,
      executeStartMs: 102,
      composerFoundMs: 640,
      methodResults: [
        { method: 'execCommand-paste', startMs: 642, endMs: 790, ok: true },
      ],
      successDetectedMs: 790,
      executeEndMs: 795,
      readyState: 'interactive',
      totalMs: 795,
    });

    expect(line).toContain('[DrawSearch][attach][t] SUMMARY');
    expect(line).toContain('dest=chatgpt');
    expect(line).toContain('ok=true');
    expect(line).toContain('total=795ms');
    expect(line).toContain('clipboard=14ms');
    expect(line).toContain('tabCreated=32ms');
    expect(line).toContain('firstUpdate=95ms(loading)');
    expect(line).toContain('injectStart=102ms');
    expect(line).toContain('composerFound=640ms');
    expect(line).toContain('methods=[execCommand-paste:642->790ms(ok)]');
    expect(line).toContain('attachedAt=790ms');
    expect(line).toContain('readyState=interactive');
  });

  it('caps composer wait at 4000ms and builds exact page toasts with actions count', () => {
    expect(ATTACH_WAIT_TIMEOUT_MS).toBe(4000);

    expect(
      formatAttachSuccessToast({
        method: 'focused-paste',
        totalMs: 620.4,
        pageReadyMs: 410.2,
        actions: 1,
      }),
    ).toBe(
      'DrawSearch: attached via focused-paste in 620 ms (page ready at 410 ms, actions=1)',
    );

    expect(
      formatAttachFailureToast({
        reason: 'no attachment confirmed',
        composerMs: 1200,
        attempts: 1,
        actions: 2,
        hasFocus: true,
      }),
    ).toBe(
      'Auto-attach failed: no attachment confirmed. Image copied. Press Ctrl+V. [composer 1200 ms, attempts 1, actions=2, hasFocus true]',
    );

    expect(buildAttachFailureReason('missed', false)).toContain(
      'hasFocus=false',
    );
    expect(
      formatAttachFailureToast({
        reason: 'no composer found',
        composerMs: null,
        attempts: 1,
        actions: 0,
        hasFocus: false,
      }),
    ).toBe(
      'Auto-attach failed: document did not have focus (hasFocus=false); no composer found. Image copied. Press Ctrl+V. [composer none, attempts 1, actions=0, hasFocus false]',
    );
  });

  it('builds structured privacy-safe debug info JSON with composerReplaced, recoveryUsed, and split evidence', () => {
    const raw = buildAttachDebugInfoJson({
      destination: 'chatgpt',
      readyState: 'interactive',
      composer: {
        tag: 'DIV',
        id: 'prompt-textarea',
        classes: ['ProseMirror'],
        contenteditable: 'true',
      },
      composerReplaced: true,
      replacedAtMs: 2450.3,
      recoveryUsed: true,
      timeline: {
        tabCreated: 40,
        firstInjection: 290,
        anyComposerCandidateSeen: 310,
        realComposerSeen: 900,
        candidateStableDone: 1150,
        containerQuietDone: 1150,
        gateDone: 1150,
        actionStart: 1155,
        pasteEventSeen: null,
        firstEvidence: 1620,
        confirmedEvidence: 1620,
      },
      gate: {
        satisfied: true,
        fullySatisfied: true,
        reason: 'ready-and-quiet',
        timeMs: 642.7,
      },
      methodsTried: [
        {
          method: 'file-input',
          executed: false,
          touched: false,
          returnedOk: false,
          reason: 'no matching image <input type="file"> found',
          ok: false,
          startMs: 644,
          endMs: 644,
        },
        {
          method: 'focused-paste',
          executed: true,
          touched: true,
          returnedOk: true,
          reason: 'execCommand-paste-returned-true',
          ok: true,
          startMs: 645.2,
          endMs: 1120.8,
        },
      ],
      actionLog: [
        {
          method: 'focused-paste',
          reason: 'primary-auto-attach',
          startMs: 645.2,
        },
      ],
      domSnapshot: {
        tagName: 'form',
        role: 'presentation',
        'data-testid': 'composer-form',
        'aria-label': 'A very long aria label exceeding forty characters in total length',
        children: [
          {
            tagName: 'img',
            type: 'button',
          },
        ],
      },
      pasteEvents: [
        {
          targetTag: 'DIV',
          targetId: 'prompt-textarea',
          isTrusted: true,
          filesLength: 1,
          itemsLength: 1,
          timeMs: 647.4,
        },
      ],
      composerScopedEvidence: {
        thumbnailsBefore: 0,
        thumbnailsAfter: 1,
        heightBeforePx: 54,
        heightAfterPx: 112,
        firstAppearedMs: 4320.4,
        duplicateSuspected: false,
      },
      documentEvidence: {
        countBefore: 2,
        countAfter: 5,
      },
      actions: 1,
      totalTimeMs: 4325.9,
      extensionVersion: '1.0.0',
    });

    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed).toEqual({
      destination: 'chatgpt',
      readyState: 'interactive',
      composer: {
        tag: 'DIV',
        id: 'prompt-textarea',
        classes: ['ProseMirror'],
        contenteditable: 'true',
      },
      composerReplaced: true,
      replacedAtMs: 2450,
      recoveryUsed: true,
      timeline: {
        tabCreated: 40,
        firstInjection: 290,
        anyComposerCandidateSeen: 310,
        realComposerSeen: 900,
        candidateStableDone: 1150,
        containerQuietDone: 1150,
        gateDone: 1150,
        actionStart: 1155,
        pasteEventSeen: null,
        firstEvidence: 1620,
        confirmedEvidence: 1620,
      },
      biggestGap: {
        from: 'anyComposerCandidateSeen',
        to: 'realComposerSeen',
        label: 'anyComposerCandidateSeen -> realComposerSeen',
        gapMs: 590,
      },
      gate: {
        satisfied: true,
        fullySatisfied: true,
        reason: 'ready-and-quiet',
        timeMs: 643,
      },
      methodsTried: [
        {
          method: 'file-input',
          executed: false,
          touched: false,
          returnedOk: false,
          reason: 'no matching image <input type="file"> found',
          ok: false,
          startMs: 644,
          endMs: 644,
        },
        {
          method: 'focused-paste',
          executed: true,
          touched: true,
          returnedOk: true,
          reason: 'execCommand-paste-returned-true',
          ok: true,
          startMs: 645,
          endMs: 1121,
        },
      ],
      actionLog: [
        {
          method: 'focused-paste',
          reason: 'primary-auto-attach',
          startMs: 645,
        },
      ],
      domSnapshot: {
        tagName: 'FORM',
        role: 'presentation',
        'data-testid': 'composer-form',
        'aria-label': 'A very long aria label exceeding forty c',
        children: [
          {
            tagName: 'IMG',
            type: 'button',
          },
        ],
      },
      pasteEvents: [
        {
          targetTag: 'DIV',
          targetId: 'prompt-textarea',
          isTrusted: true,
          filesLength: 1,
          itemsLength: 1,
          timeMs: 647,
        },
      ],
      composerScopedEvidence: {
        thumbnailsBefore: 0,
        thumbnailsAfter: 1,
        heightBeforePx: 54,
        heightAfterPx: 112,
        firstAppearedMs: 4320,
        duplicateSuspected: false,
      },
      documentEvidence: {
        countBefore: 2,
        countAfter: 5,
      },
      actions: 1,
      totalTimeMs: 4326,
      extensionVersion: '1.0.0',
    });
    expect(raw).not.toContain('data:image/');
  });

  it('caps domSnapshot at 60 nodes, depth 6, and strips non-structural attributes', () => {
    expect(DOM_SNAPSHOT_MAX_NODES).toBe(60);
    expect(DOM_SNAPSHOT_MAX_DEPTH).toBe(6);
    expect(DOM_SNAPSHOT_ARIA_LABEL_MAX_CHARS).toBe(40);

    // Depth limit: 8 nested levels -> trimmed at depth 6 (root=0 .. leaf=6)
    let deepNode: Record<string, unknown> = { tagName: 'span', 'data-testid': 'depth-7' };
    for (let d = 6; d >= 0; d--) {
      deepNode = {
        tagName: 'div',
        'data-testid': `depth-${d}`,
        textContent: 'secret text',
        value: 'secret value',
        src: 'blob:secret',
        children: [deepNode],
      };
    }
    const sanitizedDeep = sanitizeDomSnapshot(
      deepNode as unknown as Parameters<typeof sanitizeDomSnapshot>[0],
    );
    const serializedDeep = JSON.stringify(sanitizedDeep);
    expect(serializedDeep).toContain('depth-6');
    expect(serializedDeep).not.toContain('depth-7');
    expect(serializedDeep).not.toContain('secret text');
    expect(serializedDeep).not.toContain('secret value');
    expect(serializedDeep).not.toContain('blob:secret');

    // Node count cap: 80 children under root -> max 60 nodes total (1 root + 59 children)
    const wideTree = {
      tagName: 'form',
      children: Array.from({ length: 80 }, (_, idx) => ({
        tagName: 'div',
        'data-testid': `child-${idx}`,
      })),
    };
    const sanitizedWide = sanitizeDomSnapshot(wideTree);
    expect(sanitizedWide?.children?.length).toBe(59);
  });

  it('builds 11-point timeline, finds biggestGap skipping nulls and respecting chronological order, and formats TIMELINE line', () => {
    const partial = buildAttachTimeline({
      tabCreated: 42.4,
      firstInjection: 410.6,
      anyComposerCandidateSeen: 420,
      realComposerSeen: 1120,
      candidateStableDone: 1370,
      containerQuietDone: 1340,
      gateDone: 1370,
      actionStart: 1375,
      pasteEventSeen: null,
      firstEvidence: 1580,
      confirmedEvidence: 1890,
    });

    expect(partial).toEqual({
      tabCreated: 42,
      firstInjection: 411,
      anyComposerCandidateSeen: 420,
      realComposerSeen: 1120,
      candidateStableDone: 1370,
      containerQuietDone: 1340,
      gateDone: 1370,
      actionStart: 1375,
      pasteEventSeen: null,
      firstEvidence: 1580,
      confirmedEvidence: 1890,
    });

    const gap = findBiggestTimelineGap(partial);
    expect(gap).toEqual({
      from: 'anyComposerCandidateSeen',
      to: 'realComposerSeen',
      label: 'anyComposerCandidateSeen -> realComposerSeen',
      gapMs: 700,
    });

    // When pasteEventSeen is null, gap skips cleanly from actionStart to firstEvidence
    const actionGap = findBiggestTimelineGap(
      buildAttachTimeline({
        tabCreated: 20,
        firstInjection: 120,
        gateDone: 370,
        actionStart: 380,
        pasteEventSeen: null,
        firstEvidence: 1280,
        confirmedEvidence: 1280,
      }),
    );
    expect(actionGap).toEqual({
      from: 'actionStart',
      to: 'firstEvidence',
      label: 'actionStart -> firstEvidence',
      gapMs: 900,
    });

    // Fewer than 2 recorded points -> null
    expect(findBiggestTimelineGap(buildAttachTimeline({ tabCreated: 50 }))).toBeNull();

    const line = formatAttachTimelineLine('chatgpt', partial, gap);
    expect(line).toContain('[DrawSearch][attach][t] TIMELINE dest=chatgpt');
    expect(line).toContain('tabCreated=42ms');
    expect(line).toContain('pasteEventSeen=null');
    expect(line).toContain('biggestGap=anyComposerCandidateSeen->realComposerSeen:700ms');
  });
});
