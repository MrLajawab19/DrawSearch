import { initAutoAttachPermissionsUi } from '../shared/autoAttachUi';
import {
  createCustomDestinationId,
  DESTINATION_PRESETS,
  loadDestinationsConfig,
  MAX_DESTINATIONS,
  normalizeList,
  resolveDefaultDestinationId,
  restoreDefaults,
  saveDestinationsConfig,
  validateDestination,
  type Destination,
  type DestinationKind,
} from '../shared/destinationsStore';
import {
  detectShortcutsPageUrl,
  isCaptureShortcutAssigned,
  resolveCaptureShortcut,
  UNASSIGNED_SHORTCUT_NOTICE,
} from '../shared/onboarding';

let currentDestinations: Destination[] = restoreDefaults();
let currentDefaultId: string | null = 'claude';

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

function syncAutoAttachRowsVisibility(destinations: ReadonlyArray<Destination>): void {
  const hasChatgpt = destinations.some((d) => d.builtInKey === 'chatgpt');
  const hasClaude = destinations.some((d) => d.builtInKey === 'claude');
  const chatgptRow = document.getElementById('attach-row-chatgpt');
  const claudeRow = document.getElementById('attach-row-claude');
  const noneNote = document.getElementById('attach-none-note');

  if (chatgptRow) {
    chatgptRow.hidden = !hasChatgpt;
  }
  if (claudeRow) {
    claudeRow.hidden = !hasClaude;
  }
  if (noneNote) {
    noneNote.classList.toggle('hidden', hasChatgpt || hasClaude);
  }
}

function renderDefaultAiSelector(): void {
  const groupEl = document.getElementById('default-ai-group');
  const saveStatusEl = document.getElementById('save-status');
  if (!groupEl) {
    return;
  }
  groupEl.replaceChildren();

  const aiDestinations = currentDestinations.filter((d) => d.kind === 'ai');
  if (aiDestinations.length === 0) {
    const emptyMsg = document.createElement('p');
    emptyMsg.textContent =
      'No AI destinations configured — pressing Enter in the question box will do nothing until you add an AI destination.';
    groupEl.appendChild(emptyMsg);
    return;
  }

  for (const dest of aiDestinations) {
    const label = document.createElement('label');
    label.className = 'radio-option';

    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'default-ai';
    input.value = dest.id;
    input.checked = dest.id === currentDefaultId;
    input.addEventListener('change', () => {
      if (!input.checked) {
        return;
      }
      void persistState(currentDestinations, dest.id, saveStatusEl, `Saved: ${dest.name}`);
    });

    const meta = document.createElement('div');
    const title = document.createElement('div');
    title.className = 'option-title';
    title.textContent = dest.name;
    const desc = document.createElement('div');
    desc.className = 'option-desc';
    desc.textContent = dest.urlTemplate;
    meta.appendChild(title);
    meta.appendChild(desc);

    label.appendChild(input);
    label.appendChild(meta);
    groupEl.appendChild(label);
  }
}

function renderDestinationsList(): void {
  const listEl = document.getElementById('destinations-list');
  if (!listEl) {
    return;
  }
  listEl.replaceChildren();

  if (currentDestinations.length === 0) {
    const emptyMsg = document.createElement('p');
    emptyMsg.textContent =
      'No destinations configured. Add a destination below or click Restore defaults.';
    listEl.appendChild(emptyMsg);
    return;
  }

  currentDestinations.forEach((dest, idx) => {
    const row = document.createElement('div');
    row.className = 'dest-row';

    const info = document.createElement('div');
    info.className = 'dest-info';

    const titleRow = document.createElement('div');
    titleRow.className = 'dest-title-row';

    const nameEl = document.createElement('span');
    nameEl.textContent = dest.name;
    titleRow.appendChild(nameEl);

    const kindBadge = document.createElement('span');
    kindBadge.className = 'dest-badge';
    kindBadge.textContent = dest.kind === 'ai' ? 'AI' : 'Search';
    titleRow.appendChild(kindBadge);

    if (dest.builtInKey !== null) {
      const builtInBadge = document.createElement('span');
      builtInBadge.className = 'dest-badge builtin';
      builtInBadge.textContent = 'Built-in';
      titleRow.appendChild(builtInBadge);
    }

    const urlEl = document.createElement('div');
    urlEl.className = 'dest-url';
    urlEl.textContent = dest.urlTemplate;

    info.appendChild(titleRow);
    info.appendChild(urlEl);

    const actions = document.createElement('div');
    actions.className = 'dest-actions';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'btn-secondary btn-small';
    upBtn.textContent = 'Up';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => {
      if (idx <= 0) {
        return;
      }
      const next = currentDestinations.slice();
      [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
      void persistState(
        next,
        currentDefaultId,
        document.getElementById('dest-list-status'),
        'Order saved.',
      );
    });

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'btn-secondary btn-small';
    downBtn.textContent = 'Down';
    downBtn.disabled = idx === currentDestinations.length - 1;
    downBtn.addEventListener('click', () => {
      if (idx >= currentDestinations.length - 1) {
        return;
      }
      const next = currentDestinations.slice();
      [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
      void persistState(
        next,
        currentDefaultId,
        document.getElementById('dest-list-status'),
        'Order saved.',
      );
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn-secondary btn-small btn-danger';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => {
      const next = currentDestinations.filter((_, i) => i !== idx);
      const nextDefault = resolveDefaultDestinationId(next, currentDefaultId);
      void persistState(
        next,
        nextDefault,
        document.getElementById('dest-list-status'),
        `Removed ${dest.name}.`,
      );
    });

    actions.appendChild(upBtn);
    actions.appendChild(downBtn);
    actions.appendChild(removeBtn);

    row.appendChild(info);
    row.appendChild(actions);
    listEl.appendChild(row);
  });
}

function renderAllDestinationUi(): void {
  renderDestinationsList();
  renderDefaultAiSelector();
  syncAutoAttachRowsVisibility(currentDestinations);
}

async function persistState(
  nextList: Destination[],
  nextDefaultId: string | null,
  statusEl: HTMLElement | null,
  successText: string,
): Promise<void> {
  try {
    const saved = await saveDestinationsConfig(nextList, nextDefaultId);
    currentDestinations = saved.destinations;
    currentDefaultId = saved.defaultDestinationId;
    renderAllDestinationUi();
    if (statusEl) {
      statusEl.textContent = successText;
    }
  } catch (err) {
    console.error('[DrawSearch Options] Failed to save destinations:', err);
    if (statusEl) {
      statusEl.textContent = 'Could not save settings.';
    }
  }
}

function initDestinationsManager(): void {
  const presetsContainer = document.getElementById('preset-chips');
  const form = document.getElementById(
    'add-destination-form',
  ) as HTMLFormElement | null;
  const nameInput = document.getElementById(
    'dest-name-input',
  ) as HTMLInputElement | null;
  const kindSelect = document.getElementById(
    'dest-kind-select',
  ) as HTMLSelectElement | null;
  const urlInput = document.getElementById(
    'dest-url-input',
  ) as HTMLInputElement | null;
  const errorEl = document.getElementById('add-dest-error');
  const restoreBtn = document.getElementById('restore-defaults-btn');
  const listStatusEl = document.getElementById('dest-list-status');

  const clearFormError = () => {
    if (errorEl) {
      errorEl.textContent = '';
      errorEl.classList.add('hidden');
    }
  };

  const showFormError = (msg: string) => {
    if (errorEl) {
      errorEl.textContent = msg;
      errorEl.classList.remove('hidden');
    }
  };

  if (presetsContainer) {
    for (const preset of DESTINATION_PRESETS) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'preset-chip';
      chip.textContent = preset.name;
      chip.addEventListener('click', () => {
        clearFormError();
        if (nameInput) {
          nameInput.value = preset.name;
        }
        if (urlInput) {
          urlInput.value = preset.urlTemplate;
        }
        if (kindSelect) {
          kindSelect.value = preset.kind;
        }
      });
      presetsContainer.appendChild(chip);
    }
  }

  restoreBtn?.addEventListener('click', () => {
    clearFormError();
    const defaults = restoreDefaults();
    void persistState(defaults, 'claude', listStatusEl, 'Defaults restored.');
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    clearFormError();

    if (currentDestinations.length >= MAX_DESTINATIONS) {
      showFormError(`Maximum of ${MAX_DESTINATIONS} destinations reached. Remove one first.`);
      return;
    }

    const name = (nameInput?.value ?? '').trim();
    const urlTemplate = (urlInput?.value ?? '').trim();
    const kind: DestinationKind =
      kindSelect?.value === 'search' ? 'search' : 'ai';

    const newId = createCustomDestinationId(
      name,
      currentDestinations.map((d) => d.id),
    );
    const check = validateDestination({
      id: newId,
      name,
      kind,
      urlTemplate,
      builtInKey: null,
    });
    if (!check.ok) {
      showFormError(check.error);
      return;
    }

    if (
      currentDestinations.some(
        (d) => d.name.toLowerCase() === check.destination.name.toLowerCase(),
      )
    ) {
      showFormError(`A destination named "${check.destination.name}" already exists.`);
      return;
    }

    const next = normalizeList([...currentDestinations, check.destination]);
    const nextDefault = resolveDefaultDestinationId(next, currentDefaultId);
    void persistState(next, nextDefault, listStatusEl, `Added ${check.destination.name}.`).then(
      () => {
        if (nameInput) {
          nameInput.value = '';
        }
        if (urlInput) {
          urlInput.value = '';
        }
      },
    );
  });
}

async function initOptions(): Promise<void> {
  void loadShortcutDisplay();
  initShortcutButton();
  initAutoAttachPermissionsUi();
  initDestinationsManager();

  const config = await loadDestinationsConfig();
  currentDestinations = config.destinations;
  currentDefaultId = config.defaultDestinationId;
  renderAllDestinationUi();
}

void initOptions();
