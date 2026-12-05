import { initAutoAttachPermissionsUi } from '../shared/autoAttachUi';
import { resolveCaptureShortcut } from '../shared/onboarding';

async function initOnboarding(): Promise<void> {
  initAutoAttachPermissionsUi();

  const shortcutEl = document.getElementById('active-shortcut');
  if (!shortcutEl || !chrome?.commands?.getAll) {
    return;
  }

  try {
    const commands = await chrome.commands.getAll();
    shortcutEl.textContent = resolveCaptureShortcut(commands);
  } catch (err) {
    console.warn('[DrawSearch] Failed to query registered commands:', err);
  }
}

void initOnboarding();
