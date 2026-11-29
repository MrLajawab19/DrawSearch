/**
 * Central application configuration.
 * Keeps hotkeys and preferences in a single place for future user settings (FR-SET-1).
 */

export const HOTKEY_CANDIDATES: readonly string[] = [
  'Ctrl+Alt+S',
  'Ctrl+Shift+X',
  'Ctrl+Alt+D',
  'Ctrl+Shift+Alt+S',
] as const;

export interface HotkeyConfig {
  candidates: readonly string[];
}

export interface AppConfig {
  hotkeys: HotkeyConfig;
}

export const APP_CONFIG: AppConfig = {
  hotkeys: {
    candidates: HOTKEY_CANDIDATES,
  },
};
