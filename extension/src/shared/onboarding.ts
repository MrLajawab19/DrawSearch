/**
 * Pure helpers for onboarding install trigger and keyboard shortcut display.
 */

export const CAPTURE_COMMAND_NAME = 'trigger-capture';
export const FALLBACK_SHORTCUT_LABEL = 'Alt+Shift+S (not set)';

export interface CommandInfo {
  name?: string;
  shortcut?: string;
}

/**
 * Returns true only on initial extension install (never on update or browser_update).
 */
export function shouldOpenOnboarding(reason: string): boolean {
  return reason === 'install';
}

/**
 * Resolves the active keyboard shortcut from chrome.commands.getAll() output.
 */
export function resolveCaptureShortcut(commands: CommandInfo[]): string {
  const match = commands.find((cmd) => cmd.name === CAPTURE_COMMAND_NAME);
  const shortcut = match?.shortcut?.trim();
  return shortcut && shortcut.length > 0 ? shortcut : FALLBACK_SHORTCUT_LABEL;
}
