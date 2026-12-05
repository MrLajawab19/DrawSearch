/**
 * Shared settings normalization and chrome.storage.sync persistence.
 */

import { DEFAULT_AI_DESTINATION, type AiDestinationId } from './destinations';

export const SETTINGS_STORAGE_KEY = 'defaultAiDestination';

export function normalizeAiDestination(value: unknown): AiDestinationId {
  if (value === 'chatgpt' || value === 'claude') {
    return value;
  }
  return DEFAULT_AI_DESTINATION;
}

export async function loadDefaultAiDestination(): Promise<AiDestinationId> {
  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    return DEFAULT_AI_DESTINATION;
  }

  try {
    const stored = await chrome.storage.sync.get(SETTINGS_STORAGE_KEY);
    return normalizeAiDestination(stored?.[SETTINGS_STORAGE_KEY]);
  } catch (err) {
    console.warn('[DrawSearch] Failed to read settings from chrome.storage.sync:', err);
    return DEFAULT_AI_DESTINATION;
  }
}

export async function saveDefaultAiDestination(
  destination: AiDestinationId,
): Promise<void> {
  const normalized = normalizeAiDestination(destination);
  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    return;
  }
  await chrome.storage.sync.set({
    [SETTINGS_STORAGE_KEY]: normalized,
  });
}
