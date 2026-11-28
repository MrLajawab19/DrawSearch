import { app } from 'electron';
import started from 'electron-squirrel-startup';
import { registerCaptureHotkey, unregisterCaptureHotkeys } from './platform/hotkeys';
import { createSystemTray, destroySystemTray } from './platform/tray';
import {
  closeOverlay,
  setupOverlayIpc,
  toggleOverlay,
} from './overlay/overlayManager';

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
}

// Ensure single running instance
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

// FR-ACT-2: Run silently in background without showing any main window
app.whenReady().then(() => {
  // Initialize IPC communication for overlay
  setupOverlayIpc();

  // FR-ACT-2: System tray icon with Capture and Quit menu
  createSystemTray({
    onCapture: () => {
      void toggleOverlay();
    },
    onQuit: () => {
      closeOverlay();
      app.quit();
    },
  });

  // FR-ACT-1, FR-ACT-4: Register global hotkey (default Ctrl+Shift+Space)
  registerCaptureHotkey({
    shortcut: 'Ctrl+Shift+Space',
    onTrigger: () => {
      // FR-ACT-6: Pressing hotkey again closes overlay; otherwise triggers capture
      void toggleOverlay();
    },
  });

  console.log('[DrawSearch] Walking skeleton initialized and running in background.');
});

// FR-ACT-2: Do not quit when overlay closes. App lives in system tray.
app.on('window-all-closed', () => {
  // Keep app alive in background; only quit from tray
});

app.on('will-quit', () => {
  unregisterCaptureHotkeys();
  destroySystemTray();
});
