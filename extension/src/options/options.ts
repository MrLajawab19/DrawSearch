import { initAutoAttachPermissionsUi } from '../shared/autoAttachUi';
import { type AiDestinationId } from '../shared/destinations';
import { resolveCaptureShortcut } from '../shared/onboarding';
import {
  loadDefaultAiDestination,
  normalizeAiDestination,
  saveDefaultAiDestination,
} from '../shared/settings';

const SHORTCUTS_PAGE_URL = 'chrome://extensions/shortcuts';

async function loadShortcutDisplay(): Promise<void> {
  const shortcutEl = document.getElementById('current-shortcut');
  if (!shortcutEl || !chrome?.commands?.getAll) {
    return;
  }

  try {
    const commands = await chrome.commands.getAll();
    shortcutEl.textContent = resolveCaptureShortcut(commands);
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
  if (!changeBtn) {
    return;
  }

  changeBtn.addEventListener('click', () => {
    void (async () => {
      try {
        await chrome.tabs.create({ url: SHORTCUTS_PAGE_URL });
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
