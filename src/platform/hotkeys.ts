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
    console.error(`[DrawSearch] Failed to register global hotkey: ${shortcut}`);

    if (Notification.isSupported()) {
      const notification = new Notification({
        title: 'DrawSearch: Hotkey Conflict',
        body: `Could not register hotkey (${shortcut}). It is likely in use by another application.`,
      });
      notification.show();
    }

    return false;
  }

  console.log(`[DrawSearch] Global hotkey registered successfully: ${shortcut}`);
  return true;
}

/**
 * Unregisters all registered global hotkeys.
 */
export function unregisterCaptureHotkeys(): void {
  globalShortcut.unregisterAll();
}
