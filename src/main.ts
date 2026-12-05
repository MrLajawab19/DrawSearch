import { app, Notification } from 'electron';
import started from 'electron-squirrel-startup';
import { registerCaptureHotkey, unregisterCaptureHotkeys } from './platform/hotkeys';
import { createSystemTray, destroySystemTray } from './platform/tray';
import {
  closeOverlay,
  setupOverlayIpc,
  toggleOverlay,
} from './overlay/overlayManager';
import { initOcrWorker, terminateOcrWorker } from './ocr/ocrService';

function showAlreadyRunningNotification(): void {
  if (!Notification.isSupported()) {
    return;
  }
  try {
    new Notification({
      title: 'DrawSearch',
      body: 'DrawSearch is already running',
    }).show();
  } catch (err) {
    console.error('[DrawSearch] Failed to show notification:', err);
  }
}

// Handle creating/removing shortcuts on Windows when installing/uninstalling.
if (started) {
  app.quit();
} else {
  // Ensure single running instance
  const gotTheLock = app.requestSingleInstanceLock();

  if (!gotTheLock) {
    console.log(
      `[DrawSearch] Another instance is already running (quitting PID: ${process.pid})`,
    );
    app
      .whenReady()
      .then(() => {
        showAlreadyRunningNotification();
        app.quit();
      })
      .catch(() => {
        app.quit();
      });
  } else {
    app.on('second-instance', () => {
      console.log(
        `[DrawSearch] Second instance attempted launch (active PID: ${process.pid})`,
      );
      showAlreadyRunningNotification();
    });

    // FR-ACT-2: Run silently in background without showing any main window
    app
      .whenReady()
      .then(() => {
        try {
          console.log(`[DrawSearch] App ready (PID: ${process.pid})`);

          // 1. Initialize IPC communication for overlay
          try {
            setupOverlayIpc();
          } catch (ipcError) {
            console.error('[DrawSearch] Failed to setup overlay IPC:', ipcError);
          }

          // 2. FR-ACT-1, FR-ACT-4: Register global hotkey from candidate list
          let registeredShortcut: string | null = null;
          try {
            const result = registerCaptureHotkey({
              onTrigger: () => {
                console.log(
                  `[DrawSearch] Hotkey pressed (PID: ${process.pid})`,
                );
                // FR-ACT-6: Pressing hotkey again closes overlay; otherwise triggers capture
                void toggleOverlay();
              },
            });
            registeredShortcut = result.registeredShortcut;
          } catch (hotkeyError) {
            console.error(
              '[DrawSearch] Hotkey initialization failed:',
              hotkeyError,
            );
          }

          // 3. FR-ACT-2: System tray icon with Capture and Quit menu
          try {
            createSystemTray({
              shortcut: registeredShortcut || undefined,
              onCapture: () => {
                void toggleOverlay();
              },
              onQuit: () => {
                closeOverlay();
                app.quit();
              },
            });
          } catch (trayError) {
            console.error('[DrawSearch] Tray initialization failed:', trayError);
          }

          // 4. FR-OCR-1: Initialize offline OCR worker in background
          void initOcrWorker();

          console.log(
            `[DrawSearch] Walking skeleton initialized and running in background (PID: ${process.pid}).`,
          );
        } catch (startupError) {
          console.error(
            '[DrawSearch] Unexpected error during startup:',
            startupError,
          );
        }
      })
      .catch((readyError) => {
        console.error('[DrawSearch] app.whenReady failed:', readyError);
      });

    // FR-ACT-2: Do not quit when overlay closes. App lives in system tray.
    app.on('window-all-closed', () => {
      // Keep app alive in background; only quit from tray
    });

    app.on('will-quit', () => {
      try {
        unregisterCaptureHotkeys();
        destroySystemTray();
        void terminateOcrWorker();
      } catch (err) {
        console.error('[DrawSearch] Error during cleanup on quit:', err);
      }
    });
  }
}
