import { describe, expect, it } from 'vitest';
import {
  CAPTURE_COMMAND_NAME,
  FALLBACK_SHORTCUT_LABEL,
  resolveCaptureShortcut,
  shouldOpenOnboarding,
} from './onboarding';

describe('Onboarding helpers', () => {
  it('opens onboarding only when install reason is "install"', () => {
    expect(shouldOpenOnboarding('install')).toBe(true);
    expect(shouldOpenOnboarding('update')).toBe(false);
    expect(shouldOpenOnboarding('chrome_update')).toBe(false);
    expect(shouldOpenOnboarding('shared_module_update')).toBe(false);
  });

  it('resolves active shortcut from chrome.commands.getAll()', () => {
    const commands = [
      { name: '_execute_action', shortcut: '' },
      { name: CAPTURE_COMMAND_NAME, shortcut: 'Alt+Shift+S' },
    ];
    expect(resolveCaptureShortcut(commands)).toBe('Alt+Shift+S');
  });

  it('falls back cleanly when command shortcut is unset or missing', () => {
    expect(resolveCaptureShortcut([{ name: CAPTURE_COMMAND_NAME, shortcut: '' }])).toBe(
      FALLBACK_SHORTCUT_LABEL,
    );
    expect(resolveCaptureShortcut([])).toBe(FALLBACK_SHORTCUT_LABEL);
  });
});
