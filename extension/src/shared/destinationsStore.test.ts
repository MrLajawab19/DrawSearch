import { describe, expect, it } from 'vitest';
import {
  buildUrl,
  createCustomDestinationId,
  DEFAULT_DESTINATIONS,
  DESTINATION_PRESETS,
  formatDestinationButtonLabel,
  getPlainUrlFromTemplate,
  MAX_DESTINATIONS,
  MAX_ENCODED_TEXT_LENGTH,
  MAX_INLINE_DESTINATION_BUTTONS,
  migrateSettings,
  normalizeList,
  resolveDefaultDestinationId,
  restoreDefaults,
  splitInlineAndMoreDestinations,
  validateDestination,
  validateUrlTemplate,
} from './destinationsStore';

describe('destinationsStore: URL & destination validation', () => {
  it('accepts valid https URL templates with zero or one {text} placeholder', () => {
    expect(validateUrlTemplate('https://gemini.google.com/app')).toEqual({
      ok: true,
      urlTemplate: 'https://gemini.google.com/app',
    });
    expect(validateUrlTemplate('https://www.perplexity.ai/search?q={text}')).toEqual({
      ok: true,
      urlTemplate: 'https://www.perplexity.ai/search?q={text}',
    });
  });

  it('rejects insecure schemes, credentials, whitespace, >500 chars, and >1 {text}', () => {
    expect(validateUrlTemplate('http://example.com/?q={text}').ok).toBe(false);
    expect(validateUrlTemplate('javascript:alert(1)').ok).toBe(false);
    expect(validateUrlTemplate('data:text/html,<h1>hi</h1>').ok).toBe(false);
    expect(validateUrlTemplate('chrome-extension://abcdef/page.html').ok).toBe(false);
    expect(validateUrlTemplate('https://user:pass@example.com/').ok).toBe(false);
    expect(validateUrlTemplate('https://user@example.com/').ok).toBe(false);
    expect(validateUrlTemplate('https://{text}@example.com/').ok).toBe(false);
    expect(validateUrlTemplate('https://example.com/with space').ok).toBe(false);
    expect(validateUrlTemplate(' https://example.com/').ok).toBe(false);
    expect(validateUrlTemplate(`https://example.com/${'a'.repeat(500)}`).ok).toBe(false);
    expect(validateUrlTemplate('https://example.com/?a={text}&b={text}').ok).toBe(false);
  });

  it('validates destination names (1..24 chars), kinds, and builtInKey', () => {
    expect(
      validateDestination({
        id: 'custom-gemini',
        name: 'Gemini',
        kind: 'ai',
        urlTemplate: 'https://gemini.google.com/app',
        builtInKey: null,
      }).ok,
    ).toBe(true);

    expect(
      validateDestination({
        id: 'bad-empty',
        name: '   ',
        kind: 'ai',
        urlTemplate: 'https://gemini.google.com/app',
        builtInKey: null,
      }).ok,
    ).toBe(false);

    expect(
      validateDestination({
        id: 'bad-long',
        name: 'A'.repeat(25),
        kind: 'ai',
        urlTemplate: 'https://gemini.google.com/app',
        builtInKey: null,
      }).ok,
    ).toBe(false);

    expect(
      validateDestination({
        id: 'bad-kind',
        name: 'Gemini',
        kind: 'other',
        urlTemplate: 'https://gemini.google.com/app',
        builtInKey: null,
      }).ok,
    ).toBe(false);
  });
});

describe('destinationsStore: buildUrl', () => {
  it('encodes text into {text} under 1800 chars and strips to plain URL above limit', () => {
    const shortRes = buildUrl(
      'https://www.perplexity.ai/search?q={text}',
      'hello & world 100%',
    );
    expect(shortRes).toEqual({
      url: `https://www.perplexity.ai/search?q=${encodeURIComponent('hello & world 100%')}`,
      usedPrefill: true,
      needsClipboardCopy: false,
      reason: 'prefill',
    });

    const tooLong = 'x'.repeat(MAX_ENCODED_TEXT_LENGTH);
    const fallbackRes = buildUrl(
      'https://www.perplexity.ai/search?q={text}',
      tooLong,
    );
    expect(fallbackRes).toEqual({
      url: 'https://www.perplexity.ai/search',
      usedPrefill: false,
      needsClipboardCopy: true,
      reason: 'exceeds-limit',
    });

    expect(getPlainUrlFromTemplate('https://chatgpt.com/?q={text}')).toBe(
      'https://chatgpt.com/',
    );
    expect(getPlainUrlFromTemplate('https://claude.ai/new?q={text}')).toBe(
      'https://claude.ai/new',
    );
  });

  it('opens plain template directly and flags clipboard copy when {text} is absent', () => {
    expect(buildUrl('https://gemini.google.com/app', 'some text')).toEqual({
      url: 'https://gemini.google.com/app',
      usedPrefill: false,
      needsClipboardCopy: true,
      reason: 'no-placeholder',
    });

    expect(buildUrl('https://chatgpt.com/?q={text}', '   ')).toEqual({
      url: 'https://chatgpt.com/',
      usedPrefill: false,
      needsClipboardCopy: false,
      reason: 'empty-text',
    });
  });
});

describe('destinationsStore: normalizeList, restoreDefaults, migrateSettings', () => {
  it('restores default ChatGPT, Claude, Google list in order', () => {
    const defaults = restoreDefaults();
    expect(defaults.map((d) => d.id)).toEqual(['chatgpt', 'claude', 'google']);
    expect(DEFAULT_DESTINATIONS).toHaveLength(3);
    expect(DESTINATION_PRESETS.map((p) => p.name)).toEqual([
      'Gemini',
      'DeepSeek',
      'Perplexity',
      'Microsoft Copilot',
      'Grok',
    ]);
  });

  it('deduplicates ids and case-insensitive names and caps at 8', () => {
    const raw = Array.from({ length: 12 }, (_, idx) => ({
      id: idx === 1 ? 'dest-0' : `dest-${idx}`,
      name: idx === 2 ? 'SITE-0' : `Site-${idx}`,
      kind: 'ai',
      urlTemplate: `https://site${idx}.example.com/`,
      builtInKey: null,
    }));

    const normalized = normalizeList(raw);
    expect(normalized).toHaveLength(MAX_DESTINATIONS);
    expect(normalized.map((d) => d.id)).toEqual([
      'dest-0',
      'dest-3',
      'dest-4',
      'dest-5',
      'dest-6',
      'dest-7',
      'dest-8',
      'dest-9',
    ]);
    expect(normalizeList([])).toEqual([]);
  });

  it('migrates legacy defaultAiDestination to defaultDestinationId on first read', () => {
    const fromChatgpt = migrateSettings({ defaultAiDestination: 'chatgpt' });
    expect(fromChatgpt.migratedFromLegacy).toBe(true);
    expect(fromChatgpt.destinations.map((d) => d.id)).toEqual([
      'chatgpt',
      'claude',
      'google',
    ]);
    expect(fromChatgpt.defaultDestinationId).toBe('chatgpt');

    const alreadyMigrated = migrateSettings({
      destinations: [
        {
          id: 'google',
          name: 'Google',
          kind: 'search',
          urlTemplate: 'https://www.google.com/search?q={text}',
          builtInKey: 'google',
        },
        {
          id: 'custom-gemini',
          name: 'Gemini',
          kind: 'ai',
          urlTemplate: 'https://gemini.google.com/app',
          builtInKey: null,
        },
      ],
      defaultDestinationId: 'claude',
    });
    expect(alreadyMigrated.migratedFromLegacy).toBe(false);
    // Removed default falls back to first 'ai' destination
    expect(alreadyMigrated.defaultDestinationId).toBe('custom-gemini');

    // No 'ai' destination left -> resolves to null
    expect(
      resolveDefaultDestinationId(
        [
          {
            id: 'google',
            name: 'Google',
            kind: 'search',
            urlTemplate: 'https://www.google.com/search?q={text}',
            builtInKey: 'google',
          },
        ],
        'claude',
      ),
    ).toBeNull();
  });

  it('formats button labels and generates unique custom destination IDs', () => {
    expect(formatDestinationButtonLabel({ kind: 'ai', name: 'Gemini' })).toBe(
      'Ask Gemini',
    );
    expect(
      formatDestinationButtonLabel({ kind: 'search', name: 'Perplexity' }),
    ).toBe('Search Perplexity');
    expect(createCustomDestinationId('Gemini', ['custom-gemini'])).toBe(
      'custom-gemini-2',
    );
    expect(MAX_INLINE_DESTINATION_BUTTONS).toBe(4);
    expect(splitInlineAndMoreDestinations([1, 2, 3, 4, 5, 6])).toEqual({
      inline: [1, 2, 3, 4],
      overflow: [5, 6],
    });
  });
});
