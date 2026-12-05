import { describe, expect, it } from 'vitest';
import {
  buildAiDestinationLink,
  buildAiImageDestinationLink,
  buildAiPrompt,
  buildGoogleSearchUrl,
  DEFAULT_AI_DESTINATION,
  DESTINATION_URLS,
  MAX_PREFILL_ENCODED_LENGTH,
  READ_WITH_AI_PROMPT,
} from './destinations';

describe('Destinations: buildAiPrompt (FR-AI-3)', () => {
  it('combines optional question followed by extracted text', () => {
    const prompt = buildAiPrompt('const x = 1;', 'Explain this code');
    expect(prompt).toBe('Explain this code\n\nconst x = 1;');
  });

  it('returns extracted text alone when question is empty or whitespace', () => {
    expect(buildAiPrompt('hello world', '   ')).toBe('hello world');
  });

  it('returns empty string when both text and question are empty', () => {
    expect(buildAiPrompt('   ', '   ')).toBe('');
  });
});

describe('Destinations: buildGoogleSearchUrl (FR-SRC-1)', () => {
  it('returns null for empty text', () => {
    expect(buildGoogleSearchUrl('')).toBeNull();
    expect(buildGoogleSearchUrl('   \n\t  ')).toBeNull();
  });

  it('encodes special characters (&, #, %, quotes) and newlines properly', () => {
    const raw = 'a & b #1 100% "quoted" \'single\'\nline 2';
    const url = buildGoogleSearchUrl(raw);
    expect(url).toBe(
      `https://www.google.com/search?q=${encodeURIComponent(raw)}`,
    );
    expect(url).toContain('%26');
    expect(url).toContain('%23');
    expect(url).toContain('%25');
    expect(url).toContain('%0A');
  });
});

describe('Destinations: buildAiDestinationLink (FR-AI-1..3)', () => {
  it('keeps Claude as the default destination constant', () => {
    expect(DEFAULT_AI_DESTINATION).toBe('claude');
  });

  it('uses prefill template for Claude and ChatGPT when encoded prompt is under limit', () => {
    const claude = buildAiDestinationLink('claude', 'TypeError: x is undefined', 'Fix:');
    expect(claude).not.toBeNull();
    expect(claude?.usedPrefill).toBe(true);
    expect(claude?.url).toBe(
      `https://claude.ai/new?q=${encodeURIComponent('Fix:\n\nTypeError: x is undefined')}`,
    );

    const gpt = buildAiDestinationLink('chatgpt', 'hello world');
    expect(gpt).not.toBeNull();
    expect(gpt?.usedPrefill).toBe(true);
    expect(gpt?.url).toBe(
      `https://chatgpt.com/?q=${encodeURIComponent('hello world')}`,
    );
  });

  it('falls back to plain base URL when encoded prompt reaches or exceeds 1800 characters', () => {
    const longText = 'a'.repeat(MAX_PREFILL_ENCODED_LENGTH);
    const claude = buildAiDestinationLink('claude', longText, 'Summarize:');
    expect(claude).not.toBeNull();
    expect(claude?.usedPrefill).toBe(false);
    expect(claude?.url).toBe(DESTINATION_URLS.claude.baseUrl);
    expect(claude?.prompt).toBe(`Summarize:\n\n${longText}`);

    const gpt = buildAiDestinationLink('chatgpt', longText);
    expect(gpt?.usedPrefill).toBe(false);
    expect(gpt?.url).toBe(DESTINATION_URLS.chatgpt.baseUrl);
  });

  it('preserves special characters and newlines inside encoded prefill URLs without breaking query parsing', () => {
    const tricky = 'price=$100 & discount=50% #deal "yes" \'no\'\n  indented();';
    const encoded = encodeURIComponent(tricky);
    // Ensure encoded length fits under limit
    expect(encoded.length).toBeLessThan(MAX_PREFILL_ENCODED_LENGTH);

    const res = buildAiDestinationLink('claude', tricky);
    expect(res?.usedPrefill).toBe(true);
    const parsed = new URL(res!.url);
    expect(parsed.searchParams.get('q')).toBe(tricky);
  });

  it('returns null when both text and question are empty', () => {
    expect(buildAiDestinationLink('claude', '', '')).toBeNull();
    expect(buildAiDestinationLink('chatgpt', '   ', '   ')).toBeNull();
  });

  it('builds image-mode destination URL with baseUrl or optional ?q= question prefill', () => {
    expect(buildAiImageDestinationLink('claude')).toEqual({
      url: 'https://claude.ai/new',
      usedPrefill: false,
      destinationLabel: 'Claude',
    });
    expect(buildAiImageDestinationLink('chatgpt', 'What is this chart?')).toEqual({
      url: `https://chatgpt.com/?q=${encodeURIComponent('What is this chart?')}`,
      usedPrefill: true,
      destinationLabel: 'ChatGPT',
    });
    expect(DESTINATION_URLS.googleLensUrl).toBe('https://lens.google.com/');
    expect(READ_WITH_AI_PROMPT).toBe(
      'Transcribe all text in this image exactly, line by line, keeping the original order. Output only the text.',
    );
  });
});
