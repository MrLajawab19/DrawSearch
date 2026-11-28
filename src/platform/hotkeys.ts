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
 * Registers the global capture hotkey with primary and fallback support.
 *
 * Implements:
 * - FR-ACT-1: Global hotkey registration (default Ctrl+Alt+S, fallback Ctrl+Shift+X).
 * - FR-ACT-4: Conflict detection and fallback path.
 */
export function registerCaptureHotkey(
  options: HotkeyRegistrationOptions,
): HotkeyRegistrationResult {
  const config = options.config || APP_CONFIG.hotkeys;

  // Unregister existing shortcut if previously registered
  if (activeShortcut && globalShortcut.isRegistered(activeShortcut)) {
    globalShortcut.unregister(activeShortcut);
    activeShortcut = null;
  }

  const triggerHandler = () => {
    console.log('[DrawSearch] Hotkey pressed');
    options.onTrigger();
  };

  // 1. Try primary shortcut (default Ctrl+Alt+S)
  let registered = false;
  let targetShortcut = config.primary;

  if (globalShortcut.register(targetShortcut, triggerHandler)) {
    registered = true;
    activeShortcut = targetShortcut;
  } else {
    console.warn(
      `[DrawSearch] Failed to register primary hotkey (${config.primary}). Trying fallback (${config.fallback})...`,
    );

    // 2. Try fallback shortcut (Ctrl+Shift+X)
    targetShortcut = config.fallback;
    if (globalShortcut.register(targetShortcut, triggerHandler)) {
      registered = true;
      activeShortcut = targetShortcut;
    }
  }

  if (registered && activeShortcut) {
    console.log(`[DrawSearch] Hotkey registered (${activeShortcut})`);
    return { success: true, registeredShortcut: activeShortcut };
  }

  // Both shortcuts failed
  const reason = `Both primary (${config.primary}) and fallback (${config.fallback}) hotkeys failed to register. They may conflict with other applications.`;
  console.error(`[DrawSearch] Failed to register global hotkey: ${reason}`);

  if (Notification.isSupported()) {
    try {
      new Notification({
        title: 'DrawSearch: Hotkey Conflict',
        body: reason,
      }).show();
    } catch (err) {
      console.error('[DrawSearch] Failed to show notification:', err);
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
