import { describe, expect, it } from 'vitest';
import {
  ATTACH_DETECT_TIMEOUT_MS,
  ATTACH_TARGETS,
  ATTACH_WAIT_TIMEOUT_MS,
  buildAttachDebugInfoJson,
  buildAttachFailureReason,
  buildAttachmentCheckSelectors,
  CHATGPT_AUTO_ATTACH_VISIBLE,
  decodeDataUrlToBytes,
  ENABLE_BACKUP_ACTION,
  formatAttachFailureToast,
  formatAttachSuccessToast,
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
    expect(ENABLE_BACKUP_ACTION).toBe(true);
    expect(ATTACH_TARGETS.chatgpt.methodOrder).toEqual([
      'file-input',
      'focused-paste',
      'simulated-paste',
      'drop',
    ]);
    expect(ATTACH_TARGETS.claude.methodOrder).toEqual([
      'focused-paste',
      'file-input',
      'simulated-paste',
      'drop',
    ]);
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
      gate: {
        satisfied: true,
        fullySatisfied: true,
        reason: 'ready-and-quiet',
        timeMs: 642.7,
      },
      methodsTried: [
        {
          method: 'focused-paste',
          returnedOk: true,
          ok: true,
          startMs: 645.2,
          endMs: 1120.8,
        },
      ],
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
      actions: 2,
      totalTimeMs: 4325.9,
      extensionVersion: '0.10.14',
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
      gate: {
        satisfied: true,
        fullySatisfied: true,
        reason: 'ready-and-quiet',
        timeMs: 643,
      },
      methodsTried: [
        {
          method: 'focused-paste',
          returnedOk: true,
          ok: true,
          startMs: 645,
          endMs: 1121,
        },
      ],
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
      actions: 2,
      totalTimeMs: 4326,
      extensionVersion: '0.10.14',
    });
    expect(raw).not.toContain('data:image/');
  });
});
