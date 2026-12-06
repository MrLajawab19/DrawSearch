import { initAutoAttachPermissionsUi } from '../shared/autoAttachUi';
import {
  isCaptureShortcutAssigned,
  resolveCaptureShortcut,
  UNASSIGNED_SHORTCUT_NOTICE,
} from '../shared/onboarding';

async function initOnboarding(): Promise<void> {
  initAutoAttachPermissionsUi();

  const shortcutEl = document.getElementById('active-shortcut');
  const unassignedNoticeEl = document.getElementById(
    'shortcut-unassigned-notice',
  );
  if ((!shortcutEl && !unassignedNoticeEl) || !chrome?.commands?.getAll) {
    return;
  }

  try {
    const commands = await chrome.commands.getAll();
    if (shortcutEl) {
      shortcutEl.textContent = resolveCaptureShortcut(commands);
    }
    if (unassignedNoticeEl) {
      unassignedNoticeEl.textContent = UNASSIGNED_SHORTCUT_NOTICE;
      unassignedNoticeEl.classList.toggle(
        'hidden',
        isCaptureShortcutAssigned(commands),
      );
    }
  } catch (err) {
    console.warn('[DrawSearch] Failed to query registered commands:', err);
  }
}

void initOnboarding();
