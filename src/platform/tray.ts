import { Menu, nativeImage, Tray, type NativeImage } from 'electron';
import path from 'node:path';

export interface TrayCallbacks {
  onCapture: () => void;
  onQuit: () => void;
}

let tray: Tray | null = null;

/**
 * Creates an in-memory 32x32 crisp tray icon with a search lasso motif.
 */
function getOrCreateTrayIcon(): NativeImage {
  const assetsDir = path.join(__dirname, '../assets');
  const iconPath = path.join(assetsDir, 'icon.png');

  // If icon already exists on disk, use it
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath);
  }

  // Generate 32x32 BGRA bitmap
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

  const icon = nativeImage.createFromBitmap(buffer, {
    width: size,
    height: size,
  });

  return icon;
}

/**
 * Initializes the system tray icon with menu items: Capture, Quit.
 *
 * Implements:
 * - FR-ACT-2: Background execution with tray icon and Capture, Quit menu.
 */
export function createSystemTray(callbacks: TrayCallbacks): Tray {
  if (tray) {
    return tray;
  }

  const icon = getOrCreateTrayIcon();
  tray = new Tray(icon);
  tray.setToolTip('DrawSearch (Ctrl+Shift+Space to Capture)');

  // FR-ACT-2: Menu items: Capture, Quit
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Capture',
      accelerator: 'Ctrl+Shift+Space',
      click: () => {
        callbacks.onCapture();
      },
    },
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

  return tray;
}

export function destroySystemTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}
