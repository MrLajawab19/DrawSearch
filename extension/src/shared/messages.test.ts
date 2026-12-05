import { describe, expect, it } from 'vitest';
import { getUnsupportedCaptureReason } from './messages';

describe('URL capture restriction detection', () => {
  it('flags chrome:// and internal browser URLs', () => {
    expect(getUnsupportedCaptureReason('chrome://extensions')).toContain(
      'browser internal pages',
    );
    expect(getUnsupportedCaptureReason('about:blank')).toContain(
      'browser internal pages',
    );
    expect(getUnsupportedCaptureReason('devtools://devtools/bundled/inspector.html')).toContain(
      'browser internal pages',
    );
  });

  it('flags Chrome Web Store URLs', () => {
    expect(
      getUnsupportedCaptureReason('https://chromewebstore.google.com/detail/foo'),
    ).toContain('Chrome Web Store');
    expect(
      getUnsupportedCaptureReason('https://chrome.google.com/webstore/category/extensions'),
    ).toContain('Chrome Web Store');
  });

  it('flags missing URL and chrome-extension URLs', () => {
    expect(getUnsupportedCaptureReason(undefined)).toContain('Cannot determine');
    expect(
      getUnsupportedCaptureReason('chrome-extension://abcdef/popup.html'),
    ).toContain('extension pages');
  });

  it('allows normal http/https pages', () => {
    expect(getUnsupportedCaptureReason('https://example.com/article')).toBeNull();
    expect(getUnsupportedCaptureReason('http://localhost:3000')).toBeNull();
  });
});
