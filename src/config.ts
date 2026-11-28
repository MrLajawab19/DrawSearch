/**
 * Central application configuration.
 * Keeps hotkeys and preferences in a single place for future user settings (FR-SET-1).
 */

export interface HotkeyConfig {
  primary: string;
  fallback: string;
}

export interface AppConfig {
  hotkeys: HotkeyConfig;
}

export const APP_CONFIG: AppConfig = {
  // FR-ACT-1: Default global hotkey avoiding Space or plain browser letters
  hotkeys: {
    primary: 'Ctrl+Alt+S',
    fallback: 'Ctrl+Shift+X',
  },
};
