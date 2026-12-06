/**
 * Action destinations configuration, prompt construction, and URL builders.
 *
 * Implements:
 * - FR-SRC-1: Google search destination.
 * - FR-AI-1: Ask Claude and Ask ChatGPT destinations.
 * - FR-AI-2: Default AI destination constant.
 * - FR-AI-3: Link-mode prefill URL templates with clipboard fallback threshold.
 */

export type BuiltInAiDestinationKey = 'claude' | 'chatgpt';
export type AiDestinationId = BuiltInAiDestinationKey;
export type BuiltInDestinationId = 'google' | BuiltInAiDestinationKey;
export type ActionDestinationId = string;

export interface AiDestinationConfig {
  id: AiDestinationId;
  label: string;
  baseUrl: string;
  prefillTemplate: string;
}

export const DEFAULT_AI_DESTINATION: AiDestinationId = 'claude';
export const MAX_PREFILL_ENCODED_LENGTH = 1800;
export const IMAGE_COPIED_PASTE_MESSAGE = 'Image copied. Press Ctrl+V in the chat box.';
export const IMAGE_MODE_CLOSE_DELAY_MS = 2000;
export const GOOGLE_IMAGE_PASTE_MESSAGE = 'Searching Google...';
export const GOOGLE_IMAGE_CLOSE_DELAY_MS = 1500;
export const LENS_UPLOAD_PENDING_TTL_MS = 10000;
// Tunable delay before revealing the background lens-upload tab after form submission starts.
export const LENS_REVEAL_DELAY_MS = 900;
export const LENS_REVEAL_NO_SIGNAL_FALLBACK_MS = 3000;
export const LENS_REVEAL_MAX_CAP_MS = 6000;
export const DEFAULT_ACTION_TITLE = 'DrawSearch Capture (Alt+Shift+S)';
// Unofficial Google Lens image upload form endpoints (not a public/documented API).
// LENS_UPLOAD_URL is active for POSTing multipart/form-data (`encoded_image`); LENS_UPLOAD_URL_ALT is retained as a fallback reference.
export const LENS_UPLOAD_URL = 'https://lens.google.com/v3/upload';
export const LENS_UPLOAD_URL_ALT = 'https://lens.google.com/upload';
export const READ_WITH_AI_PROMPT =
  'Transcribe all text in this image exactly, line by line, keeping the original order. Output only the text.';

export const DESTINATION_URLS = {
  googleSearchTemplate: 'https://www.google.com/search?q={text}',
  // Redirects to https://www.google.com/?olud= where Google shows "Search any image with Google Lens".
  googleLensUrl: 'https://lens.google.com/',
  claude: {
    id: 'claude' as const,
    label: 'Claude',
    baseUrl: 'https://claude.ai/new',
    prefillTemplate: 'https://claude.ai/new?q={text}',
  },
  chatgpt: {
    id: 'chatgpt' as const,
    label: 'ChatGPT',
    baseUrl: 'https://chatgpt.com/',
    prefillTemplate: 'https://chatgpt.com/?q={text}',
  },
} as const satisfies {
  googleSearchTemplate: string;
  googleLensUrl: string;
  claude: AiDestinationConfig;
  chatgpt: AiDestinationConfig;
};

export interface AiLinkResult {
  prompt: string;
  url: string;
  usedPrefill: boolean;
  destinationLabel: string;
}

/**
 * FR-AI-3: Builds the AI prompt with the optional question first, then the extracted text.
 */
export function buildAiPrompt(text: string, question?: string): string {
  const cleanQuestion = (question ?? '').trim();
  const cleanText = text.trim();

  if (cleanQuestion && cleanText) {
    return `${cleanQuestion}\n\n${cleanText}`;
  }
  if (cleanText) {
    return cleanText;
  }
  if (cleanQuestion) {
    return cleanQuestion;
  }
  return '';
}

/**
 * FR-SRC-1: Builds the Google search URL for extracted text, or null if empty.
 */
export function buildGoogleSearchUrl(text: string): string | null {
  const cleanText = text.trim();
  if (!cleanText) {
    return null;
  }
  const encoded = encodeURIComponent(cleanText);
  return DESTINATION_URLS.googleSearchTemplate.replace('{text}', encoded);
}

/**
 * FR-AI-1, FR-AI-3: Builds the destination URL for Claude or ChatGPT in link mode.
 * Uses the prefill URL template if the URL-encoded prompt is under MAX_PREFILL_ENCODED_LENGTH,
 * otherwise falls back to the plain base URL so the user can paste from clipboard.
 */
export function buildAiDestinationLink(
  destinationId: AiDestinationId,
  text: string,
  question?: string,
  maxEncodedLength = MAX_PREFILL_ENCODED_LENGTH,
): AiLinkResult | null {
  const prompt = buildAiPrompt(text, question);
  if (!prompt) {
    return null;
  }

  const config = DESTINATION_URLS[destinationId];
  const encoded = encodeURIComponent(prompt);

  if (encoded.length < maxEncodedLength) {
    return {
      prompt,
      url: config.prefillTemplate.replace('{text}', encoded),
      usedPrefill: true,
      destinationLabel: config.label,
    };
  }

  return {
    prompt,
    url: config.baseUrl,
    usedPrefill: false,
    destinationLabel: config.label,
  };
}

export interface AiImageLinkResult {
  url: string;
  usedPrefill: boolean;
  destinationLabel: string;
}

/**
 * Builds destination URL when sending a copied image in Image mode.
 * If the optional question is filled and short enough, puts it in `?q=`;
 * otherwise opens the assistant's base URL for pasting the image.
 */
export function buildAiImageDestinationLink(
  destinationId: AiDestinationId,
  question?: string,
  maxEncodedLength = MAX_PREFILL_ENCODED_LENGTH,
): AiImageLinkResult {
  const config = DESTINATION_URLS[destinationId];
  const cleanQuestion = (question ?? '').trim();

  if (!cleanQuestion) {
    return {
      url: config.baseUrl,
      usedPrefill: false,
      destinationLabel: config.label,
    };
  }

  const encoded = encodeURIComponent(cleanQuestion);
  if (encoded.length < maxEncodedLength) {
    return {
      url: config.prefillTemplate.replace('{text}', encoded),
      usedPrefill: true,
      destinationLabel: config.label,
    };
  }

  return {
    url: config.baseUrl,
    usedPrefill: false,
    destinationLabel: config.label,
  };
}

export function getDestinationLabel(destination: ActionDestinationId): string {
  if (destination === 'google') {
    return 'Google';
  }
  if (destination === 'claude' || destination === 'chatgpt') {
    return DESTINATION_URLS[destination].label;
  }
  return destination;
}

export interface PendingImageEntry {
  dataUrl: string;
  expiresAtMs: number;
}

/**
 * Memory-only store for cropped PNG data URLs awaiting pickup by lens-upload.html.
 * Entries are take-once (deleted immediately when read) and expire after ttlMs (10s).
 */
export class PendingImageStore {
  private readonly entries = new Map<number, PendingImageEntry>();

  constructor(private readonly ttlMs = LENS_UPLOAD_PENDING_TTL_MS) {}

  put(tabId: number, dataUrl: string, nowMs = Date.now()): void {
    this.pruneExpired(nowMs);
    this.entries.set(tabId, {
      dataUrl,
      expiresAtMs: nowMs + this.ttlMs,
    });
  }

  take(tabId: number, nowMs = Date.now()): string | null {
    const entry = this.entries.get(tabId);
    if (!entry) {
      return null;
    }
    this.entries.delete(tabId);
    if (nowMs >= entry.expiresAtMs) {
      return null;
    }
    return entry.dataUrl;
  }

  delete(tabId: number): void {
    this.entries.delete(tabId);
  }

  pruneExpired(nowMs = Date.now()): number {
    let removed = 0;
    for (const [tabId, entry] of this.entries.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        this.entries.delete(tabId);
        removed++;
      }
    }
    return removed;
  }

  get size(): number {
    return this.entries.size;
  }
}

export type LensRevealReason =
  | 'submitting-delay'
  | 'no-signal-fallback'
  | 'max-cap';

export interface LensRevealOptions {
  tabId: number;
  windowId?: number;
  revealDelayMs?: number;
  noSignalFallbackMs?: number;
  maxCapMs?: number;
  onReveal: (
    tabId: number,
    windowId: number | undefined,
    reason: LensRevealReason,
  ) => void;
}

/**
 * Plans and enforces a single reveal per background lens-upload tab:
 * - Reveals LENS_REVEAL_DELAY_MS (900ms default) after SUBMITTING arrives.
 * - Falls back at 3s if READY/SUBMITTING never arrives.
 * - Enforces a 6s absolute cap.
 * - Clears all timers when revealed or when the tab closes.
 */
export class LensTabRevealController {
  readonly tabId: number;
  readonly windowId: number | undefined;
  private readonly revealDelayMs: number;
  private readonly noSignalFallbackMs: number;
  private readonly maxCapMs: number;
  private readonly onReveal: LensRevealOptions['onReveal'];

  private readyReceived = false;
  private submittingReceived = false;
  private revealed = false;
  private closed = false;

  private noSignalTimerId: ReturnType<typeof setTimeout> | null = null;
  private submittingTimerId: ReturnType<typeof setTimeout> | null = null;
  private maxCapTimerId: ReturnType<typeof setTimeout> | null = null;

  constructor(options: LensRevealOptions) {
    this.tabId = options.tabId;
    this.windowId = options.windowId;
    this.revealDelayMs = options.revealDelayMs ?? LENS_REVEAL_DELAY_MS;
    this.noSignalFallbackMs =
      options.noSignalFallbackMs ?? LENS_REVEAL_NO_SIGNAL_FALLBACK_MS;
    this.maxCapMs = options.maxCapMs ?? LENS_REVEAL_MAX_CAP_MS;
    this.onReveal = options.onReveal;

    this.noSignalTimerId = setTimeout(() => {
      this.noSignalTimerId = null;
      this.triggerReveal('no-signal-fallback');
    }, this.noSignalFallbackMs);

    this.maxCapTimerId = setTimeout(() => {
      this.maxCapTimerId = null;
      this.triggerReveal('max-cap');
    }, this.maxCapMs);
  }

  markReady(): void {
    if (this.closed || this.revealed) {
      return;
    }
    this.readyReceived = true;
  }

  markSubmitting(): { scheduled: boolean; delayMs: number } {
    if (this.closed || this.revealed || this.submittingReceived) {
      return { scheduled: false, delayMs: 0 };
    }
    this.submittingReceived = true;

    if (this.noSignalTimerId !== null) {
      clearTimeout(this.noSignalTimerId);
      this.noSignalTimerId = null;
    }

    this.submittingTimerId = setTimeout(() => {
      this.submittingTimerId = null;
      this.triggerReveal('submitting-delay');
    }, this.revealDelayMs);

    return { scheduled: true, delayMs: this.revealDelayMs };
  }

  markClosed(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearAllTimers();
  }

  hasRevealed(): boolean {
    return this.revealed;
  }

  hasReady(): boolean {
    return this.readyReceived;
  }

  isClosed(): boolean {
    return this.closed;
  }

  private clearAllTimers(): void {
    if (this.noSignalTimerId !== null) {
      clearTimeout(this.noSignalTimerId);
      this.noSignalTimerId = null;
    }
    if (this.submittingTimerId !== null) {
      clearTimeout(this.submittingTimerId);
      this.submittingTimerId = null;
    }
    if (this.maxCapTimerId !== null) {
      clearTimeout(this.maxCapTimerId);
      this.maxCapTimerId = null;
    }
  }

  private triggerReveal(reason: LensRevealReason): void {
    if (this.closed || this.revealed) {
      return;
    }
    this.revealed = true;
    this.clearAllTimers();
    this.onReveal(this.tabId, this.windowId, reason);
  }
}
