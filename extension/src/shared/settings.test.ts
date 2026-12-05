import { describe, expect, it } from 'vitest';
import { DEFAULT_AI_DESTINATION } from './destinations';
import { normalizeAiDestination } from './settings';

describe('Settings: normalizeAiDestination', () => {
  it('accepts valid AI destination IDs', () => {
    expect(normalizeAiDestination('claude')).toBe('claude');
    expect(normalizeAiDestination('chatgpt')).toBe('chatgpt');
  });

  it('falls back to default AI destination for invalid or missing values', () => {
    expect(normalizeAiDestination(undefined)).toBe(DEFAULT_AI_DESTINATION);
    expect(normalizeAiDestination(null)).toBe(DEFAULT_AI_DESTINATION);
    expect(normalizeAiDestination('google')).toBe(DEFAULT_AI_DESTINATION);
    expect(normalizeAiDestination(123)).toBe(DEFAULT_AI_DESTINATION);
  });
});
