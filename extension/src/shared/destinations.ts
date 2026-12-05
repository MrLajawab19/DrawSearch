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

export const DESTINATION_URLS = {
  googleSearchTemplate: 'https://www.google.com/search?q={text}',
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

export function getDestinationLabel(destination: ActionDestinationId): string {
  if (destination === 'google') {
    return 'Google';
  }
  return DESTINATION_URLS[destination].label;
}
