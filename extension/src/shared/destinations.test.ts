import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildAiDestinationLink,
  buildAiImageDestinationLink,
  buildAiPrompt,
  buildGoogleSearchUrl,
  DEFAULT_AI_DESTINATION,
  DESTINATION_URLS,
  GOOGLE_IMAGE_CLOSE_DELAY_MS,
  GOOGLE_IMAGE_PASTE_MESSAGE,
  LENS_REVEAL_DELAY_MS,
  LENS_REVEAL_MAX_CAP_MS,
  LENS_REVEAL_NO_SIGNAL_FALLBACK_MS,
  LENS_UPLOAD_PENDING_TTL_MS,
  LENS_UPLOAD_URL,
  LENS_UPLOAD_URL_ALT,
  LensTabRevealController,
  MAX_PREFILL_ENCODED_LENGTH,
  PendingImageStore,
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

describe('Destinations: Google Lens upload constants & pending image store', () => {
  it('defines unofficial Google Lens upload endpoints, 1500ms panel notice, and reveal timing constants', () => {
    expect(LENS_UPLOAD_URL).toBe('https://lens.google.com/v3/upload');
    expect(LENS_UPLOAD_URL_ALT).toBe('https://lens.google.com/upload');
    expect(LENS_UPLOAD_PENDING_TTL_MS).toBe(10000);
    expect(LENS_REVEAL_DELAY_MS).toBe(900);
    expect(LENS_REVEAL_NO_SIGNAL_FALLBACK_MS).toBe(3000);
    expect(LENS_REVEAL_MAX_CAP_MS).toBe(6000);
    expect(GOOGLE_IMAGE_PASTE_MESSAGE).toBe('Searching Google...');
    expect(GOOGLE_IMAGE_CLOSE_DELAY_MS).toBe(1500);
  });

  it('reads pending image once per tab ID and removes it immediately (take-once)', () => {
    const store = new PendingImageStore(10000);
    store.put(101, 'data:image/png;base64,AAA', 1000);
    store.put(202, 'data:image/png;base64,BBB', 1000);
    expect(store.size).toBe(2);

    expect(store.take(101, 1500)).toBe('data:image/png;base64,AAA');
    expect(store.take(101, 1501)).toBeNull();
    expect(store.size).toBe(1);

    expect(store.take(202, 2000)).toBe('data:image/png;base64,BBB');
    expect(store.size).toBe(0);
  });

  it('expires unread pending images after 10 seconds and prunes stale entries', () => {
    const store = new PendingImageStore(10000);
    store.put(55, 'data:image/png;base64,OLD', 1000);

    // Expired at 1000 + 10000 = 11000ms
    expect(store.take(55, 11000)).toBeNull();
    expect(store.size).toBe(0);

    store.put(56, 'data:image/png;base64,EXPIRE_ON_PRUNE', 2000);
    store.put(57, 'data:image/png;base64,FRESH', 9000);
    expect(store.pruneExpired(12000)).toBe(1);
    expect(store.size).toBe(1);
    expect(store.take(57, 12500)).toBe('data:image/png;base64,FRESH');

    store.put(58, 'data:image/png;base64,DEL', 13000);
    store.delete(58);
    expect(store.take(58, 13010)).toBeNull();
  });
});

describe('Destinations: LensTabRevealController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses LENS_REVEAL_DELAY_MS after SUBMITTING and reveals at most once', () => {
    vi.useFakeTimers();
    const onReveal = vi.fn();
    const controller = new LensTabRevealController({
      tabId: 12,
      windowId: 5,
      onReveal,
    });

    vi.advanceTimersByTime(50);
    controller.markReady();
    expect(controller.hasReady()).toBe(true);
    const result = controller.markSubmitting();
    expect(result).toEqual({ scheduled: true, delayMs: LENS_REVEAL_DELAY_MS });

    // Not revealed just before LENS_REVEAL_DELAY_MS
    vi.advanceTimersByTime(LENS_REVEAL_DELAY_MS - 1);
    expect(onReveal).not.toHaveBeenCalled();

    // Revealed right when LENS_REVEAL_DELAY_MS completes
    vi.advanceTimersByTime(1);
    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(onReveal).toHaveBeenCalledWith(12, 5, 'submitting-delay');
    expect(controller.hasRevealed()).toBe(true);

    // Duplicate SUBMITTING and later 3s/6s boundaries never reveal again
    expect(controller.markSubmitting()).toEqual({ scheduled: false, delayMs: 0 });
    vi.advanceTimersByTime(10000);
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it('reveals at 3 seconds if READY or SUBMITTING never arrives', () => {
    vi.useFakeTimers();
    const onReveal = vi.fn();
    const controller = new LensTabRevealController({
      tabId: 21,
      windowId: 8,
      onReveal,
    });

    // Even if READY fired without SUBMITTING, 3s safety net still reveals
    controller.markReady();
    vi.advanceTimersByTime(2999);
    expect(onReveal).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(onReveal).toHaveBeenCalledWith(21, 8, 'no-signal-fallback');
  });

  it('enforces the 6-second absolute cap even with a longer submitting delay', () => {
    vi.useFakeTimers();
    const onReveal = vi.fn();
    const controller = new LensTabRevealController({
      tabId: 33,
      windowId: 9,
      revealDelayMs: 5000,
      onReveal,
    });

    vi.advanceTimersByTime(2000);
    controller.markSubmitting();

    // 2000 + 5000 = 7000ms > 6000ms cap -> reveals at 6000ms
    vi.advanceTimersByTime(3999);
    expect(onReveal).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onReveal).toHaveBeenCalledTimes(1);
    expect(onReveal).toHaveBeenCalledWith(33, 9, 'max-cap');
  });

  it('clears all pending timers when the tab closes and never reveals afterwards', () => {
    vi.useFakeTimers();
    const onReveal = vi.fn();
    const controller = new LensTabRevealController({
      tabId: 44,
      windowId: 10,
      onReveal,
    });

    controller.markReady();
    controller.markSubmitting();
    vi.advanceTimersByTime(200);
    controller.markClosed();

    expect(controller.isClosed()).toBe(true);
    vi.advanceTimersByTime(10000);
    expect(onReveal).not.toHaveBeenCalled();
  });
});
