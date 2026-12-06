/**
 * Customizable action destinations store, validation, URL template builder,
 * defaults, presets, and chrome.storage.sync migration/persistence.
 */

export type BuiltInDestinationKey = 'chatgpt' | 'claude' | 'google';
export type DestinationKind = 'ai' | 'search';

export interface Destination {
  id: string;
  name: string;
  kind: DestinationKind;
  urlTemplate: string;
  builtInKey: BuiltInDestinationKey | null;
}

export interface DestinationPreset {
  name: string;
  urlTemplate: string;
  kind: DestinationKind;
}

export const DESTINATIONS_STORAGE_KEY = 'destinations';
export const DEFAULT_DESTINATION_ID_STORAGE_KEY = 'defaultDestinationId';
export const LEGACY_DEFAULT_AI_STORAGE_KEY = 'defaultAiDestination';

export const MAX_DESTINATIONS = 8;
export const MAX_INLINE_DESTINATION_BUTTONS = 4;
export const MAX_DESTINATION_NAME_LENGTH = 24;
export const MAX_URL_TEMPLATE_LENGTH = 500;
export const MAX_ENCODED_TEXT_LENGTH = 1800;

export const CUSTOM_IMAGE_COPIED_NOTICE_MS = 3000;
export const CUSTOM_TEXT_COPIED_NOTICE_MS = 3000;

export const DEFAULT_DESTINATIONS: ReadonlyArray<Destination> = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    kind: 'ai',
    urlTemplate: 'https://chatgpt.com/?q={text}',
    builtInKey: 'chatgpt',
  },
  {
    id: 'claude',
    name: 'Claude',
    kind: 'ai',
    urlTemplate: 'https://claude.ai/new?q={text}',
    builtInKey: 'claude',
  },
  {
    id: 'google',
    name: 'Google',
    kind: 'search',
    urlTemplate: 'https://www.google.com/search?q={text}',
    builtInKey: 'google',
  },
];

export const DESTINATION_PRESETS: ReadonlyArray<DestinationPreset> = [
  {
    name: 'Gemini',
    urlTemplate: 'https://gemini.google.com/app',
    kind: 'ai',
  },
  {
    name: 'DeepSeek',
    urlTemplate: 'https://chat.deepseek.com/',
    kind: 'ai',
  },
  {
    name: 'Perplexity',
    urlTemplate: 'https://www.perplexity.ai/',
    kind: 'search',
  },
  {
    name: 'Microsoft Copilot',
    urlTemplate: 'https://copilot.microsoft.com/',
    kind: 'ai',
  },
  {
    name: 'Grok',
    urlTemplate: 'https://grok.com/',
    kind: 'ai',
  },
];

export function restoreDefaults(): Destination[] {
  return DEFAULT_DESTINATIONS.map((dest) => ({ ...dest }));
}

export type UrlTemplateValidationResult =
  | { ok: true; urlTemplate: string }
  | { ok: false; error: string };

/**
 * Strictly validates an HTTPS URL template:
 * rejects empty, whitespace, >500 chars, non-https schemes (http, javascript:, data:, chrome-extension:, etc.),
 * embedded credentials, missing host, or more than one {text} placeholder.
 */
export function validateUrlTemplate(
  rawTemplate: unknown,
): UrlTemplateValidationResult {
  if (typeof rawTemplate !== 'string' || rawTemplate.length === 0) {
    return { ok: false, error: 'Destination address is required.' };
  }
  if (/\s/.test(rawTemplate)) {
    return {
      ok: false,
      error: 'Destination address must not contain spaces or whitespace.',
    };
  }
  if (rawTemplate.length > MAX_URL_TEMPLATE_LENGTH) {
    return {
      ok: false,
      error: `Destination address must be ${MAX_URL_TEMPLATE_LENGTH} characters or fewer.`,
    };
  }

  const placeholderMatches = rawTemplate.match(/\{text\}/g);
  if (placeholderMatches && placeholderMatches.length > 1) {
    return {
      ok: false,
      error: 'Address may contain at most one {text} placeholder.',
    };
  }

  if (!rawTemplate.toLowerCase().startsWith('https://')) {
    return {
      ok: false,
      error: 'Only https:// addresses are allowed.',
    };
  }

  // Reject any credentials or `@` inside the authority section (even `{text}@host`)
  const afterScheme = rawTemplate.slice('https://'.length);
  const authority = afterScheme.split(/[/?#]/)[0] ?? '';
  if (authority.includes('@')) {
    return {
      ok: false,
      error: 'Username or password credentials are not allowed in the address.',
    };
  }

  const probeUrl = rawTemplate.replace('{text}', 'test');
  let parsed: URL;
  try {
    parsed = new URL(probeUrl);
  } catch {
    return { ok: false, error: 'Invalid https:// URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only https:// addresses are allowed.' };
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      error: 'Username or password credentials are not allowed in the address.',
    };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Address must include a valid domain host.' };
  }

  return { ok: true, urlTemplate: rawTemplate };
}

export type DestinationValidationResult =
  | { ok: true; destination: Destination }
  | { ok: false; error: string };

export function validateDestination(
  raw: unknown,
): DestinationValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Invalid destination object.' };
  }

  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) {
    return { ok: false, error: 'Destination ID is required.' };
  }

  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (name.length < 1 || name.length > MAX_DESTINATION_NAME_LENGTH) {
    return {
      ok: false,
      error: `Name must be 1 to ${MAX_DESTINATION_NAME_LENGTH} characters.`,
    };
  }

  if (obj.kind !== 'ai' && obj.kind !== 'search') {
    return { ok: false, error: 'Kind must be "ai" or "search".' };
  }

  const urlCheck = validateUrlTemplate(obj.urlTemplate);
  if (!urlCheck.ok) {
    return urlCheck;
  }

  const builtInKey = obj.builtInKey ?? null;
  if (
    builtInKey !== null &&
    builtInKey !== 'chatgpt' &&
    builtInKey !== 'claude' &&
    builtInKey !== 'google'
  ) {
    return { ok: false, error: 'Invalid built-in destination key.' };
  }

  return {
    ok: true,
    destination: {
      id,
      name,
      kind: obj.kind,
      urlTemplate: urlCheck.urlTemplate,
      builtInKey,
    },
  };
}

/**
 * Strips `{text}` (and its query parameter when it was the parameter value)
 * to produce the plain fallback URL.
 */
export function getPlainUrlFromTemplate(urlTemplate: string): string {
  if (!urlTemplate.includes('{text}')) {
    return urlTemplate;
  }

  if (urlTemplate === 'https://chatgpt.com/?q={text}') {
    return 'https://chatgpt.com/';
  }
  if (urlTemplate === 'https://claude.ai/new?q={text}') {
    return 'https://claude.ai/new';
  }

  try {
    const parsed = new URL(urlTemplate);
    for (const [key, value] of Array.from(parsed.searchParams.entries())) {
      if (value.includes('{text}')) {
        parsed.searchParams.delete(key);
      }
    }
    if (parsed.pathname.includes('{text}')) {
      parsed.pathname = parsed.pathname.replace('{text}', '');
    }
    if (parsed.hash.includes('{text}')) {
      parsed.hash = parsed.hash.replace('{text}', '');
    }
    return parsed.toString();
  } catch {
    return urlTemplate.replace('{text}', '');
  }
}

export interface BuildUrlResult {
  url: string;
  usedPrefill: boolean;
  needsClipboardCopy: boolean;
  reason: 'prefill' | 'no-placeholder' | 'exceeds-limit' | 'empty-text';
}

/**
 * Expands a URL template with `encodeURIComponent(text)` if it contains `{text}`
 * and the encoded payload is under `maxEncodedLength` (1800 chars); otherwise falls back
 * to the plain URL and marks clipboard copy needed.
 */
export function buildUrl(
  template: string,
  text: string,
  maxEncodedLength = MAX_ENCODED_TEXT_LENGTH,
): BuildUrlResult {
  const cleanText = text.trim();

  if (!template.includes('{text}')) {
    return {
      url: template,
      usedPrefill: false,
      needsClipboardCopy: cleanText.length > 0,
      reason: 'no-placeholder',
    };
  }

  if (!cleanText) {
    return {
      url: getPlainUrlFromTemplate(template),
      usedPrefill: false,
      needsClipboardCopy: false,
      reason: 'empty-text',
    };
  }

  const encoded = encodeURIComponent(cleanText);
  if (encoded.length < maxEncodedLength) {
    return {
      url: template.replace('{text}', encoded),
      usedPrefill: true,
      needsClipboardCopy: false,
      reason: 'prefill',
    };
  }

  return {
    url: getPlainUrlFromTemplate(template),
    usedPrefill: false,
    needsClipboardCopy: true,
    reason: 'exceeds-limit',
  };
}

/**
 * Validates, deduplicates (unique IDs and case-insensitive unique names),
 * and caps the destination list at 8 entries.
 * Returns defaults if `rawList` is not an array; preserves `[]` when explicitly empty.
 */
export function normalizeList(
  rawList: unknown,
  maxItems = MAX_DESTINATIONS,
): Destination[] {
  if (!Array.isArray(rawList)) {
    return restoreDefaults();
  }

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const result: Destination[] = [];

  for (const item of rawList) {
    if (result.length >= maxItems) {
      break;
    }
    const checked = validateDestination(item);
    if (!checked.ok) {
      continue;
    }
    const idKey = checked.destination.id;
    const nameKey = checked.destination.name.toLowerCase();
    if (seenIds.has(idKey) || seenNames.has(nameKey)) {
      continue;
    }
    seenIds.add(idKey);
    seenNames.add(nameKey);
    result.push(checked.destination);
  }

  return result;
}

export function resolveDefaultDestinationId(
  destinations: ReadonlyArray<Destination>,
  candidateId: unknown,
): string | null {
  if (typeof candidateId === 'string') {
    const match = destinations.find(
      (d) => d.id === candidateId && d.kind === 'ai',
    );
    if (match) {
      return match.id;
    }
  }
  const firstAi = destinations.find((d) => d.kind === 'ai');
  return firstAi ? firstAi.id : null;
}

export interface MigratedDestinationsSettings {
  destinations: Destination[];
  defaultDestinationId: string | null;
  migratedFromLegacy: boolean;
}

/**
 * Reads stored sync keys and migrates legacy `defaultAiDestination` ('claude' | 'chatgpt')
 * into `destinations` + `defaultDestinationId` on first read.
 */
export function migrateSettings(
  rawStorage: Record<string, unknown>,
): MigratedDestinationsSettings {
  const hasStoredDestinations = Array.isArray(rawStorage[DESTINATIONS_STORAGE_KEY]);
  const destinations = hasStoredDestinations
    ? normalizeList(rawStorage[DESTINATIONS_STORAGE_KEY])
    : restoreDefaults();

  const hasNewDefaultKey =
    DEFAULT_DESTINATION_ID_STORAGE_KEY in rawStorage &&
    rawStorage[DEFAULT_DESTINATION_ID_STORAGE_KEY] !== undefined;

  let candidateDefault: unknown;
  let migratedFromLegacy = false;

  if (hasNewDefaultKey) {
    candidateDefault = rawStorage[DEFAULT_DESTINATION_ID_STORAGE_KEY];
  } else if (
    typeof rawStorage[LEGACY_DEFAULT_AI_STORAGE_KEY] === 'string' &&
    rawStorage[LEGACY_DEFAULT_AI_STORAGE_KEY]
  ) {
    candidateDefault = rawStorage[LEGACY_DEFAULT_AI_STORAGE_KEY];
    migratedFromLegacy = true;
  } else {
    candidateDefault = 'claude';
    migratedFromLegacy = !hasStoredDestinations;
  }

  const defaultDestinationId = resolveDefaultDestinationId(
    destinations,
    candidateDefault,
  );

  return {
    destinations,
    defaultDestinationId,
    migratedFromLegacy,
  };
}

export function formatDestinationButtonLabel(dest: Pick<Destination, 'kind' | 'name'>): string {
  return dest.kind === 'ai' ? `Ask ${dest.name}` : `Search ${dest.name}`;
}

export function splitInlineAndMoreDestinations<T>(
  destinations: ReadonlyArray<T>,
  maxInline = MAX_INLINE_DESTINATION_BUTTONS,
): { inline: T[]; overflow: T[] } {
  const limit = Math.max(0, maxInline);
  return {
    inline: destinations.slice(0, limit),
    overflow: destinations.slice(limit),
  };
}

export function createCustomDestinationId(
  name: string,
  existingIds: ReadonlyArray<string>,
): string {
  const slug =
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'site';
  const base = `custom-${slug}`;
  if (!existingIds.includes(base)) {
    return base;
  }
  let suffix = 2;
  while (existingIds.includes(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

export interface DestinationsConfig {
  destinations: Destination[];
  defaultDestinationId: string | null;
}

export async function loadDestinationsConfig(): Promise<DestinationsConfig> {
  if (typeof chrome === 'undefined' || !chrome.storage?.sync) {
    const defaults = restoreDefaults();
    return {
      destinations: defaults,
      defaultDestinationId: resolveDefaultDestinationId(defaults, 'claude'),
    };
  }

  try {
    const stored = await chrome.storage.sync.get([
      DESTINATIONS_STORAGE_KEY,
      DEFAULT_DESTINATION_ID_STORAGE_KEY,
      LEGACY_DEFAULT_AI_STORAGE_KEY,
    ]);
    const migrated = migrateSettings(stored);
    if (migrated.migratedFromLegacy) {
      await chrome.storage.sync
        .set({
          [DESTINATIONS_STORAGE_KEY]: migrated.destinations,
          [DEFAULT_DESTINATION_ID_STORAGE_KEY]: migrated.defaultDestinationId,
        })
        .catch(() => {
          // Non-fatal if background migration write fails
        });
    }
    return {
      destinations: migrated.destinations,
      defaultDestinationId: migrated.defaultDestinationId,
    };
  } catch (err) {
    console.warn('[DrawSearch] Failed to load destinations config:', err);
    const defaults = restoreDefaults();
    return {
      destinations: defaults,
      defaultDestinationId: resolveDefaultDestinationId(defaults, 'claude'),
    };
  }
}

export async function saveDestinationsConfig(
  destinations: ReadonlyArray<Destination>,
  defaultDestinationId: string | null,
): Promise<DestinationsConfig> {
  const normalized = normalizeList(destinations);
  const resolvedDefault = resolveDefaultDestinationId(
    normalized,
    defaultDestinationId,
  );
  if (typeof chrome !== 'undefined' && chrome.storage?.sync) {
    await chrome.storage.sync.set({
      [DESTINATIONS_STORAGE_KEY]: normalized,
      [DEFAULT_DESTINATION_ID_STORAGE_KEY]: resolvedDefault,
    });
  }
  return {
    destinations: normalized,
    defaultDestinationId: resolvedDefault,
  };
}
