import { describe, expect, it } from 'vitest';
import {
  CAPTURE_COMMAND_NAME,
  chooseShortcutsScheme,
  detectShortcutsPageUrl,
  FALLBACK_SHORTCUT_LABEL,
  getShortcutsPageUrl,
  isCaptureShortcutAssigned,
  resolveCaptureShortcut,
  shouldOpenOnboarding,
  UNASSIGNED_SHORTCUT_NOTICE,
} from './onboarding';

describe('Onboarding helpers', () => {
  it('opens onboarding only when install reason is "install"', () => {
    expect(shouldOpenOnboarding('install')).toBe(true);
    expect(shouldOpenOnboarding('update')).toBe(false);
    expect(shouldOpenOnboarding('chrome_update')).toBe(false);
    expect(shouldOpenOnboarding('shared_module_update')).toBe(false);
  });

  it('resolves active shortcut and detects unassigned shortcuts cleanly', () => {
    const commands = [
      { name: '_execute_action', shortcut: '' },
      { name: CAPTURE_COMMAND_NAME, shortcut: 'Alt+Shift+S' },
    ];
    expect(resolveCaptureShortcut(commands)).toBe('Alt+Shift+S');
    expect(isCaptureShortcutAssigned(commands)).toBe(true);

    expect(
      isCaptureShortcutAssigned([{ name: CAPTURE_COMMAND_NAME, shortcut: '' }]),
    ).toBe(false);
    expect(isCaptureShortcutAssigned([])).toBe(false);
    expect(UNASSIGNED_SHORTCUT_NOTICE).toContain('Your browser did not assign a shortcut.');
  });

  it('falls back cleanly when command shortcut is unset or missing', () => {
    expect(resolveCaptureShortcut([{ name: CAPTURE_COMMAND_NAME, shortcut: '' }])).toBe(
      FALLBACK_SHORTCUT_LABEL,
    );
    expect(resolveCaptureShortcut([])).toBe(FALLBACK_SHORTCUT_LABEL);
  });

  it('chooses brave://, edge://, or chrome:// scheme accurately', async () => {
    expect(
      chooseShortcutsScheme({
        isBraveResult: true,
        brands: [{ brand: 'Chromium' }],
        userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
      }),
    ).toBe('brave');

    expect(
      chooseShortcutsScheme({
        isBraveResult: false,
        brands: [{ brand: 'Microsoft Edge' }, { brand: 'Chromium' }],
      }),
    ).toBe('edge');

    expect(
      chooseShortcutsScheme({
        isBraveResult: false,
        userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0',
      }),
    ).toBe('edge');

    expect(
      chooseShortcutsScheme({
        isBraveResult: false,
        brands: [{ brand: 'Google Chrome' }, { brand: 'Chromium' }],
        userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36',
      }),
    ).toBe('chrome');

    expect(getShortcutsPageUrl('brave')).toBe('brave://extensions/shortcuts');
    expect(getShortcutsPageUrl('edge')).toBe('edge://extensions/shortcuts');
    expect(getShortcutsPageUrl('chrome')).toBe('chrome://extensions/shortcuts');

    const braveNav = {
      brave: { isBrave: async () => true },
      userAgent: 'Chrome/130.0',
    } as unknown as Navigator;
    expect(await detectShortcutsPageUrl(braveNav)).toBe(
      'brave://extensions/shortcuts',
    );
  });
});
