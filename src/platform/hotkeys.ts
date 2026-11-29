import { globalShortcut, Notification } from 'electron';
import { APP_CONFIG, type HotkeyConfig } from '../config';

export interface HotkeyRegistrationOptions {
  config?: HotkeyConfig;
  onTrigger: () => void;
}

export interface HotkeyRegistrationResult {
  success: boolean;
  registeredShortcut: string | null;
}

let activeShortcut: string | null = null;

export function getActiveHotkey(): string | null {
  return activeShortcut;
}

/**
 * Registers the global capture hotkey trying candidates in order.
 *
 * Implements:
 * - FR-ACT-1: Global hotkey registration.
 * - FR-ACT-4: Conflict detection and fallback path through candidate combinations.
 */
export function registerCaptureHotkey(
  options: HotkeyRegistrationOptions,
): HotkeyRegistrationResult {
  const candidates = options.config?.candidates || APP_CONFIG.hotkeys.candidates;

  // Unregister existing shortcut if previously registered
  if (activeShortcut && globalShortcut.isRegistered(activeShortcut)) {
    globalShortcut.unregister(activeShortcut);
    activeShortcut = null;
  }

  const triggerHandler = () => {
    console.log('[DrawSearch] Hotkey pressed');
    options.onTrigger();
  };

  let registeredShortcut: string | null = null;

  for (const combo of candidates) {
    const regResult = globalShortcut.register(combo, triggerHandler);
    const isReg = globalShortcut.isRegistered(combo);

    // Requirement 1: log register() and isRegistered() for every candidate combo
    console.log(
      `[DrawSearch] globalShortcut.register("${combo}"): ${regResult}, isRegistered: ${isReg}`,
    );

    if (regResult && isReg) {
      registeredShortcut = combo;
      activeShortcut = combo;
      break;
    }

    if (isReg) {
      globalShortcut.unregister(combo);
    }
  }

  if (registeredShortcut) {
    console.log(`[DrawSearch] Hotkey registered (${registeredShortcut})`);

    // Requirement 3: Show desktop notification at startup saying which hotkey is active
    if (Notification.isSupported()) {
      try {
        new Notification({
          title: 'DrawSearch Active',
          body: `Capture hotkey active: ${registeredShortcut}`,
        }).show();
      } catch (err) {
        console.error('[DrawSearch] Failed to show startup notification:', err);
      }
    }

    return { success: true, registeredShortcut };
  }

  // Requirement 4: If none register, show notification and keep tray fallback
  const reason = `None of the candidate hotkeys could be registered (${candidates.join(', ')}). Click the system tray icon to capture.`;
  console.warn(`[DrawSearch] ${reason}`);

  if (Notification.isSupported()) {
    try {
      new Notification({
        title: 'DrawSearch: Hotkey Conflict',
        body: 'No hotkey could be registered. Use the system tray icon to capture.',
      }).show();
    } catch (err) {
      console.error('[DrawSearch] Failed to show fallback notification:', err);
    }
  }

  return { success: false, registeredShortcut: null };
}

/**
 * Unregisters all registered global hotkeys.
 */
export function unregisterCaptureHotkeys(): void {
  globalShortcut.unregisterAll();
  activeShortcut = null;
}
