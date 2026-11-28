import { globalShortcut, Notification } from 'electron';

export interface HotkeyOptions {
  shortcut?: string;
  onTrigger: () => void;
}

const DEFAULT_HOTKEY = 'Ctrl+Shift+Space';

/**
 * Registers the global capture hotkey.
 *
 * Implements:
 * - FR-ACT-1: Global hotkey registration (default Ctrl+Shift+Space).
 * - FR-ACT-4: Conflict detection with a descriptive notification.
 */
export function registerCaptureHotkey(options: HotkeyOptions): boolean {
  const shortcut = options.shortcut || DEFAULT_HOTKEY;

  // Unregister existing shortcut if previously registered
  if (globalShortcut.isRegistered(shortcut)) {
    globalShortcut.unregister(shortcut);
  }

  // FR-ACT-1: Register global hotkey
  const success = globalShortcut.register(shortcut, () => {
    options.onTrigger();
  });

  // FR-ACT-4: If registration fails, show a notification explaining why
  if (!success) {
    const reason = `Shortcut '${shortcut}' could not be registered (may be in use by another application)`;
    console.error(`[DrawSearch] Failed to register global hotkey: ${reason}`);

    if (Notification.isSupported()) {
      try {
        const notification = new Notification({
          title: 'DrawSearch: Hotkey Conflict',
          body: reason,
        });
        notification.show();
      } catch (err) {
        console.error('[DrawSearch] Failed to show notification:', err);
      }
    }

    return false;
  }

  console.log(`[DrawSearch] Hotkey registered (${shortcut})`);
  return true;
}

/**
 * Unregisters all registered global hotkeys.
 */
export function unregisterCaptureHotkeys(): void {
  globalShortcut.unregisterAll();
}
