/**
 * Action destinations configuration, prompt construction, and URL builders.
 *
 * Implements:
 * - FR-SRC-1: Google search destination.
 * - FR-AI-1: Ask Claude and Ask ChatGPT destinations.
 * - FR-AI-2: Default AI destination constant.
 * - FR-AI-3: Link-mode prefill URL templates with clipboard fallback threshold.
 */

export type AiDestinationId = 'claude' | 'chatgpt';
export type ActionDestinationId = 'google' | AiDestinationId;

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
export const GOOGLE_IMAGE_PASTE_MESSAGE =
  'Image copied. On the Google page, press Ctrl+V.';
export const GOOGLE_IMAGE_CLOSE_DELAY_MS = 3000;
export const GOOGLE_PASTE_BADGE_TEXT = 'PASTE';
export const GOOGLE_PASTE_BADGE_COLOR = '#1a73e8';
export const GOOGLE_PASTE_BADGE_TITLE =
  'Image copied. Press Ctrl+V on the Google page.';
export const GOOGLE_PASTE_BADGE_TIMEOUT_MS = 20000;
export const DEFAULT_ACTION_TITLE = 'DrawSearch Capture (Alt+Shift+S)';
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
  return DESTINATION_URLS[destination].label;
}

export interface TabPasteBadgeState {
  tabId: number;
  active: boolean;
  createdAtMs: number;
  timeoutMs: number;
  initialLoadCompleted: boolean;
}

export type PasteBadgeDecision =
  | { clear: false }
  | { clear: true; reason: 'timeout' | 'navigation-started' | 'tab-closed' };

export function createTabPasteBadgeState(
  tabId: number,
  createdAtMs: number,
  timeoutMs = GOOGLE_PASTE_BADGE_TIMEOUT_MS,
): TabPasteBadgeState {
  return {
    tabId,
    active: true,
    createdAtMs,
    timeoutMs,
    initialLoadCompleted: false,
  };
}

export function getPasteBadgeRemainingMs(
  state: TabPasteBadgeState,
  nowMs: number,
): number {
  if (!state.active) {
    return 0;
  }
  return Math.max(0, state.timeoutMs - (nowMs - state.createdAtMs));
}

export function shouldClearPasteBadgeOnTabUpdate(
  state: TabPasteBadgeState,
  updatedTabId: number,
  status: string | undefined,
  nowMs: number,
): PasteBadgeDecision {
  if (!state.active || updatedTabId !== state.tabId) {
    return { clear: false };
  }

  if (nowMs - state.createdAtMs >= state.timeoutMs) {
    state.active = false;
    return { clear: true, reason: 'timeout' };
  }

  // Keep the badge through the initial lens.google.com -> www.google.com load/redirect.
  if (!state.initialLoadCompleted) {
    if (status === 'complete') {
      state.initialLoadCompleted = true;
    }
    return { clear: false };
  }

  if (status === 'loading') {
    state.active = false;
    return { clear: true, reason: 'navigation-started' };
  }

  return { clear: false };
}

export function shouldClearPasteBadgeOnTimeout(
  state: TabPasteBadgeState,
  nowMs: number,
): PasteBadgeDecision {
  if (!state.active) {
    return { clear: false };
  }
  if (nowMs - state.createdAtMs >= state.timeoutMs) {
    state.active = false;
    return { clear: true, reason: 'timeout' };
  }
  return { clear: false };
}

export function clearPasteBadgeOnTabClose(
  state: TabPasteBadgeState,
  closedTabId: number,
): PasteBadgeDecision {
  if (!state.active || closedTabId !== state.tabId) {
    return { clear: false };
  }
  state.active = false;
  return { clear: true, reason: 'tab-closed' };
}
