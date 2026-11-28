import { BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { captureScreenUnderCursor } from '../platform/screenCapture';
import type { CapturePayload, ScreenCaptureResult } from '../platform/types';

let overlayWindow: BrowserWindow | null = null;
let currentCapture: ScreenCaptureResult | null = null;
let isCapturing = false;

/**
 * Checks if the overlay window is currently open and visible.
 */
export function isOverlayOpen(): boolean {
  return overlayWindow !== null && !overlayWindow.isDestroyed();
}

/**
 * FR-ACT-6, FR-CAP-4, UI-1: Closes the overlay and releases the screen capture from RAM.
 * Returns focus to the previously active window naturally through OS z-order.
 */
export function closeOverlay(): void {
  const wasOpen = isOverlayOpen();

  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try {
      overlayWindow.webContents.send('clear-capture');
    } catch {
      // Window might already be closing
    }

    // Return focus to previously active window without synthetic clicks/keystrokes:
    // Dropping alwaysOnTop and hiding gives the OS window manager immediate signal
    // to restore focus to the previous active window in z-order.
    try {
      overlayWindow.setAlwaysOnTop(false);
      overlayWindow.hide();
    } catch {
      // Window may already be closing
    }

    overlayWindow.close();
    overlayWindow = null;
  }

  // FR-CAP-4: Discard capture bitmap from memory immediately
  currentCapture = null;

  if (wasOpen) {
    console.log('[DrawSearch] Overlay closed');
  }
}

/**
 * FR-CAP-1, FR-CAP-2, FR-CAP-3, UI-1: Captures screen under cursor and shows frozen overlay.
 */
export async function openOverlay(): Promise<void> {
  if (isCapturing) {
    return;
  }

  isCapturing = true;

  try {
    // FR-CAP-1, FR-CAP-3: Capture screen matching physical pixels under mouse
    const capture = await captureScreenUnderCursor();
    currentCapture = capture;

    const { bounds } = capture.display;

    // FR-CAP-2, UI-1: Frameless, transparent, always-on-top fullscreen window
    // focusable: true ensures keystrokes are received by the overlay, not background apps
    overlayWindow = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      fullscreenable: false,
      hasShadow: false,
      focusable: true,
      backgroundColor: '#00000000',
      show: false, // Show once ready
      enableLargerThanScreen: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    // Explicitly call setBounds() after creation to prevent Windows DPI handling from shifting/shrinking it
    overlayWindow.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });

    // Forward renderer debug logs to main terminal
    overlayWindow.webContents.on('console-message', (_event, _level, message) => {
      if (message.startsWith('[DrawSearch Debug]')) {
        console.log(message);
      }
    });

    // Ensure overlay stays above taskbars and fullscreen windows
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.setVisibleOnAllWorkspaces(true);

    // FR-ACT-6: Escape key closes the overlay.
    // Call event.preventDefault() on all key events so keystrokes never leak to background apps.
    overlayWindow.webContents.on('before-input-event', (event, input) => {
      if (input.key === 'Escape' && input.type === 'keyDown') {
        event.preventDefault();
        closeOverlay();
        return;
      }
      // Prevent unhandled keys from propagating
      event.preventDefault();
    });

    overlayWindow.on('closed', () => {
      overlayWindow = null;
      currentCapture = null;
    });

    // Load overlay renderer
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      await overlayWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
    } else {
      await overlayWindow.loadFile(
        path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
      );
    }

    const payload: CapturePayload = {
      dataUrl: capture.dataUrl,
      display: capture.display,
    };

    overlayWindow.webContents.send('display-capture', payload);

    overlayWindow.show();

    // Re-assert setBounds after showing to counteract any OS repositioning
    overlayWindow.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });

    // Focus overlay window immediately so input is captured
    overlayWindow.focus();
    console.log('[DrawSearch] Overlay focused');

    // Debug logging for window bounds
    console.log('[DrawSearch Debug] window bounds:', overlayWindow.getBounds());
    console.log('[DrawSearch] Overlay shown');
  } catch (error) {
    console.error('[DrawSearch] Error displaying overlay:', error);
    closeOverlay();
  } finally {
    isCapturing = false;
  }
}

/**
 * Toggles capture overlay: captures if closed, closes if open.
 */
export async function toggleOverlay(): Promise<void> {
  if (isOverlayOpen()) {
    closeOverlay();
  } else {
    await openOverlay();
  }
}

/**
 * Sets up IPC listeners for renderer-initiated requests.
 */
export function setupOverlayIpc(): void {
  // Return current capture on demand if renderer requests it
  ipcMain.handle('get-current-capture', () => {
    if (!currentCapture) {
      return null;
    }
    const payload: CapturePayload = {
      dataUrl: currentCapture.dataUrl,
      display: currentCapture.display,
    };
    return payload;
  });

  // Renderer asks to close overlay (e.g. Esc pressed)
  ipcMain.on('close-overlay', () => {
    closeOverlay();
  });
}
