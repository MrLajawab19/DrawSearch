import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export interface TrayCallbacks {
  shortcut?: string;
  onCapture: () => void;
  onQuit: () => void;
}

let tray: Tray | null = null;

/**
 * Creates an in-memory 32x32 crisp tray icon with a search lasso motif.
 */
function createProgrammaticIcon(): NativeImage {
  const size = 32;
  const buffer = Buffer.alloc(size * size * 4);
  const cx = 13;
  const cy = 13;
  const r = 8;
  const strokeWidth = 2.5;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dist = Math.hypot(x - cx, y - cy);

      // Circle ring
      const inRing = Math.abs(dist - r) <= strokeWidth / 2;

      // Search handle line extending towards bottom right
      const dx = x - 18;
      const dy = y - 18;
      const handleDist = Math.abs(dx - dy);
      const inHandle =
        handleDist <= 1.2 && dx >= 0 && dx <= 8 && dy >= 0 && dy <= 8;

      if (inRing || inHandle) {
        // Vibrant cyan-blue (#00A3FF)
        buffer[idx] = 255; // Blue
        buffer[idx + 1] = 163; // Green
        buffer[idx + 2] = 0; // Red
        buffer[idx + 3] = 255; // Alpha
      } else if (
        Math.abs(dist - r) <= strokeWidth / 2 + 1 ||
        (handleDist <= 2.2 && dx >= -1 && dx <= 9 && dy >= -1 && dy <= 9)
      ) {
        // Anti-aliased border
        buffer[idx] = 200;
        buffer[idx + 1] = 120;
        buffer[idx + 2] = 0;
        buffer[idx + 3] = 140;
      }
    }
  }

  return nativeImage.createFromBitmap(buffer, {
    width: size,
    height: size,
  });
}

/**
 * Creates a plain 16x16 fallback nativeImage icon if custom rendering fails.
 */
function createFallbackPlainIcon(): NativeImage {
  const size = 16;
  const buffer = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    buffer[i * 4] = 255; // Blue
    buffer[i * 4 + 1] = 160; // Green
    buffer[i * 4 + 2] = 0; // Red
    buffer[i * 4 + 3] = 255; // Alpha
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size });
}

/**
 * Retrieves icon from disk if present, otherwise returns programmatic in-memory icon.
 */
function getOrCreateTrayIcon(): NativeImage {
  const possiblePaths = [
    path.join(__dirname, '../assets/icon.png'),
    path.join(__dirname, '../../src/assets/icon.png'),
    path.join(process.cwd(), 'src/assets/icon.png'),
  ];

  for (const iconPath of possiblePaths) {
    try {
      if (fs.existsSync(iconPath)) {
        const img = nativeImage.createFromPath(iconPath);
        if (!img.isEmpty()) {
          return img;
        }
      }
    } catch {
      // Continue to next path or programmatic generator
    }
  }

  return createProgrammaticIcon();
}

/**
 * Initializes the system tray icon with menu items: Capture, Quit.
 *
 * Implements:
 * - FR-ACT-2: Background execution with tray icon and Capture, Quit menu.
 * - Resilient fallback to a plain nativeImage if icon creation fails.
 */
export function createSystemTray(callbacks: TrayCallbacks): Tray | null {
  if (tray) {
    return tray;
  }

  try {
    let icon: NativeImage;
    try {
      icon = getOrCreateTrayIcon();
    } catch (iconError) {
      console.warn(
        '[DrawSearch] Failed to create custom tray icon, falling back to plain icon:',
        iconError,
      );
      icon = createFallbackPlainIcon();
    }

    try {
      tray = new Tray(icon);
    } catch (trayErr) {
      console.warn(
        '[DrawSearch] Tray creation with custom icon failed, falling back to plain icon:',
        trayErr,
      );
      const fallbackIcon = createFallbackPlainIcon();
      tray = new Tray(fallbackIcon);
    }

    const shortcut = callbacks.shortcut;
    if (shortcut) {
      tray.setToolTip(`DrawSearch (${shortcut} to Capture)`);
    } else {
      tray.setToolTip('DrawSearch (Click to Capture)');
    }

    // FR-ACT-2: Menu items: Capture, Quit
    const captureMenuItem: Electron.MenuItemConstructorOptions = {
      label: 'Capture',
      click: () => {
        callbacks.onCapture();
      },
    };
    if (shortcut) {
      captureMenuItem.accelerator = shortcut;
    }

    const contextMenu = Menu.buildFromTemplate([
      captureMenuItem,
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          callbacks.onQuit();
        },
      },
    ]);

    tray.setContextMenu(contextMenu);

    // Left click on tray icon toggles capture
    tray.on('click', () => {
      callbacks.onCapture();
    });

    console.log('[DrawSearch] Tray created');
    return tray;
  } catch (error) {
    console.error('[DrawSearch] System tray creation failed entirely:', error);
    return null;
  }
}

export function destroySystemTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}
