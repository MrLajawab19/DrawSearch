import { initAutoAttachPermissionsUi } from '../shared/autoAttachUi';
import { type AiDestinationId } from '../shared/destinations';
import {
  detectShortcutsPageUrl,
  isCaptureShortcutAssigned,
  resolveCaptureShortcut,
  UNASSIGNED_SHORTCUT_NOTICE,
} from '../shared/onboarding';
import {
  loadDefaultAiDestination,
  normalizeAiDestination,
  saveDefaultAiDestination,
} from '../shared/settings';

async function loadShortcutDisplay(): Promise<void> {
  const shortcutEl = document.getElementById('current-shortcut');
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
    console.warn('[DrawSearch Options] Failed to read commands:', err);
  }
}

async function initDefaultAiSelector(): Promise<void> {
  const radios = Array.from(
    document.querySelectorAll<HTMLInputElement>('input[name="default-ai"]'),
  );
  const saveStatusEl = document.getElementById('save-status');

  const current = await loadDefaultAiDestination();
  for (const radio of radios) {
    radio.checked = radio.value === current;
    radio.addEventListener('change', () => {
      if (!radio.checked) {
        return;
      }
      const next: AiDestinationId = normalizeAiDestination(radio.value);
      void saveDefaultAiDestination(next)
        .then(() => {
          if (saveStatusEl) {
            saveStatusEl.textContent = `Saved: ${next === 'claude' ? 'Claude' : 'ChatGPT'}`;
          }
        })
        .catch((err) => {
          console.error('[DrawSearch Options] Failed to save setting:', err);
          if (saveStatusEl) {
            saveStatusEl.textContent = 'Could not save setting.';
          }
        });
    });
  }
}

function initShortcutButton(): void {
  const changeBtn = document.getElementById('change-shortcut-btn');
  const fallbackBox = document.getElementById('shortcut-fallback');
  const fallbackUrlEl = document.getElementById('shortcut-fallback-url');
  if (!changeBtn) {
    return;
  }

  changeBtn.addEventListener('click', () => {
    void (async () => {
      const shortcutsUrl = await detectShortcutsPageUrl();
      if (fallbackUrlEl) {
        fallbackUrlEl.textContent = shortcutsUrl;
      }
      try {
        await chrome.tabs.create({ url: shortcutsUrl });
        fallbackBox?.classList.add('hidden');
      } catch (err) {
        console.warn('[DrawSearch Options] Could not open shortcuts tab:', err);
        fallbackBox?.classList.remove('hidden');
      }
    })();
  });
}

void loadShortcutDisplay();
void initDefaultAiSelector();
initShortcutButton();
initAutoAttachPermissionsUi();
