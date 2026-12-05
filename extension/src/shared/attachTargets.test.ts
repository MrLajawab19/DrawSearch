import { describe, expect, it } from 'vitest';
import {
  ATTACH_TARGETS,
  decodeDataUrlToBytes,
  getAttachTarget,
  getOriginPatternForDestination,
  getPermissionsToRemoveOnDisable,
  getRequestPermissionsPayload,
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
