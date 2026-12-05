import { describe, expect, it } from 'vitest';
import {
  ATTACH_DETECT_TIMEOUT_MS,
  ATTACH_TARGETS,
  ATTACH_WAIT_TIMEOUT_MS,
  buildAttachFailureReason,
  buildAttachmentCheckSelectors,
  decodeDataUrlToBytes,
  FOCUSED_PASTE_DETECT_TIMEOUT_MS,
  formatAttachFailureToast,
  formatAttachSuccessToast,
  formatAttachTimingSummary,
  GENERIC_ATTACHMENT_SELECTORS,
  getAttachTarget,
  getOriginPatternForDestination,
  getPermissionsToRemoveOnDisable,
  getRequestPermissionsPayload,
  hasNewAttachmentCount,
  MAX_FOCUSED_PASTE_RETRIES,
  planImageDestinationAction,
} from './attachTargets';

describe('attachTargets: destination to origin mapping & selectors', () => {
  it('maps each image destination to the exact optional host permission origin pattern', () => {
    expect(getOriginPatternForDestination('chatgpt')).toBe(
      'https://chatgpt.com/*',
    );
    expect(getOriginPatternForDestination('claude')).toBe(
      'https://claude.ai/*',
    );
    expect(getOriginPatternForDestination('google')).toBe(
      'https://lens.google.com/*',
    );
  });

  it('stores composer and file input selectors cleanly per site entry in ATTACH_TARGETS', () => {
    expect(getAttachTarget('chatgpt').composerSelectors).toEqual([
      '#prompt-textarea',
      'form div[contenteditable="true"]',
    ]);
    expect(ATTACH_TARGETS.claude.composerSelectors).toEqual([
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"]',
    ]);
    expect(ATTACH_TARGETS.claude.fileInputSelectors).toEqual([
      'input[type="file"]',
    ]);
    expect(ATTACH_TARGETS.google.fileInputSelectors).toEqual([
      'input[type="file"]',
    ]);
    expect(ATTACH_TARGETS.google.composerSelectors).toContain('body');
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
      showEnableAutoAttachLink: false,
      originPattern: 'https://claude.ai/*',
    });
    expect(planImageDestinationAction('claude', true, false)).toEqual({
      openTab: true,
      runAutoAttach: false,
      showEnableAutoAttachLink: true,
      originPattern: 'https://claude.ai/*',
    });
  });

  it('falls back to clipboard + Turn on auto-attach link when permission is absent', () => {
    expect(planImageDestinationAction('chatgpt', false, false)).toEqual({
      openTab: true,
      runAutoAttach: false,
      showEnableAutoAttachLink: true,
      originPattern: 'https://chatgpt.com/*',
    });
    expect(planImageDestinationAction('google', false, true)).toEqual({
      openTab: true,
      runAutoAttach: false,
      showEnableAutoAttachLink: true,
      originPattern: 'https://lens.google.com/*',
    });
  });
});

describe('attachTargets: fast count-based detection & timing summary formatting', () => {
  it('uses a 1200ms hard detection limit and detects increases cleanly across re-checks', () => {
    expect(ATTACH_DETECT_TIMEOUT_MS).toBe(1200);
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
  });

  it('caps composer wait at 4000ms, focused-paste detection at 900ms, and builds exact page toasts', () => {
    expect(ATTACH_WAIT_TIMEOUT_MS).toBe(4000);
    expect(FOCUSED_PASTE_DETECT_TIMEOUT_MS).toBe(900);
    expect(MAX_FOCUSED_PASTE_RETRIES).toBe(3);

    expect(
      formatAttachSuccessToast({
        method: 'focused-paste',
        totalMs: 620.4,
        pageReadyMs: 410.2,
      }),
    ).toBe(
      'DrawSearch: attached via focused-paste in 620 ms (page ready at 410 ms)',
    );

    expect(
      formatAttachFailureToast({
        reason: 'no attachment confirmed',
        composerMs: 1200,
        attempts: 4,
        hasFocus: true,
      }),
    ).toBe(
      'Auto-attach failed: no attachment confirmed. Image copied. Press Ctrl+V. [composer 1200 ms, attempts 4, hasFocus true]',
    );

    expect(buildAttachFailureReason('missed', false)).toContain(
      'hasFocus=false',
    );
    expect(
      formatAttachFailureToast({
        reason: 'no composer found',
        composerMs: null,
        attempts: 1,
        hasFocus: false,
      }),
    ).toBe(
      'Auto-attach failed: document did not have focus (hasFocus=false); no composer found. Image copied. Press Ctrl+V. [composer none, attempts 1, hasFocus false]',
    );
  });
});
