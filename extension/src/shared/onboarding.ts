/**
 * Pure helpers for onboarding install trigger, keyboard shortcut display,
 * and browser-specific shortcuts URL scheme selection.
 */

export const CAPTURE_COMMAND_NAME = 'trigger-capture';
export const FALLBACK_SHORTCUT_LABEL = 'Alt+Shift+S (not set)';
export const UNASSIGNED_SHORTCUT_NOTICE =
  'Your browser did not assign a shortcut. Open chrome://extensions/shortcuts (or edge://extensions/shortcuts, brave://extensions/shortcuts), find DrawSearch, click the box and press the keys you want. The toolbar icon always works.';

export type BrowserScheme = 'brave' | 'edge' | 'chrome';

export interface CommandInfo {
  name?: string;
  shortcut?: string;
}

export interface BrowserDetectionEnv {
  isBraveResult?: boolean;
  brands?: ReadonlyArray<{ brand: string }>;
  userAgent?: string;
}

/**
 * Returns true only on initial extension install (never on update or browser_update).
 */
export function shouldOpenOnboarding(reason: string): boolean {
  return reason === 'install';
}

/**
 * Returns true when the capture command has a non-empty assigned keyboard shortcut.
 */
export function isCaptureShortcutAssigned(commands: CommandInfo[]): boolean {
  const match = commands.find((cmd) => cmd.name === CAPTURE_COMMAND_NAME);
  const shortcut = match?.shortcut?.trim();
  return Boolean(shortcut && shortcut.length > 0);
}

/**
 * Resolves the active keyboard shortcut from chrome.commands.getAll() output.
 */
export function resolveCaptureShortcut(commands: CommandInfo[]): string {
  const match = commands.find((cmd) => cmd.name === CAPTURE_COMMAND_NAME);
  const shortcut = match?.shortcut?.trim();
  return shortcut && shortcut.length > 0 ? shortcut : FALLBACK_SHORTCUT_LABEL;
}

/**
 * Chooses the browser internal scheme for the extensions shortcuts page:
 * Brave (`navigator.brave?.isBrave()`) -> Edge (`userAgentData.brands` / UA) -> Chrome.
 */
export function chooseShortcutsScheme(env: BrowserDetectionEnv): BrowserScheme {
  if (env.isBraveResult === true) {
    return 'brave';
  }
  const hasEdgeBrand =
    env.brands?.some((b) => /microsoft edge|\bedg\b/i.test(b.brand)) ?? false;
  if (hasEdgeBrand || /\bEdg\//i.test(env.userAgent ?? '')) {
    return 'edge';
  }
  return 'chrome';
}

export function getShortcutsPageUrl(scheme: BrowserScheme): string {
  return `${scheme}://extensions/shortcuts`;
}

interface NavigatorWithBrowserHints extends Navigator {
  brave?: {
    isBrave?: () => Promise<boolean>;
  };
  userAgentData?: {
    brands?: ReadonlyArray<{ brand: string }>;
  };
}

export async function detectShortcutsPageUrl(
  nav: Navigator | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): Promise<string> {
  const hinted = nav as NavigatorWithBrowserHints | undefined;
  let isBraveResult = false;
  if (typeof hinted?.brave?.isBrave === 'function') {
    try {
      isBraveResult = Boolean(await hinted.brave.isBrave());
    } catch {
      isBraveResult = false;
    }
  }

  const scheme = chooseShortcutsScheme({
    isBraveResult,
    brands: hinted?.userAgentData?.brands,
    userAgent: hinted?.userAgent,
  });
  return getShortcutsPageUrl(scheme);
}
