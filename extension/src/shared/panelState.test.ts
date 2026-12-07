import { describe, expect, it } from 'vitest';
import { CLASSIFIER_HINT_ENABLED } from './selectionStyle';
import {
  buildDisclosureText,
  getEscapeAction,
  getPanelVisibility,
  shouldShowClassifierHint,
} from './panelState';

describe('panelState: shouldShowClassifierHint', () => {
  it('defaults to disabled for 1.0.0 and only allows image mode when enabled', () => {
    expect(CLASSIFIER_HINT_ENABLED).toBe(false);
    expect(shouldShowClassifierHint('image')).toBe(false);
    expect(shouldShowClassifierHint('text')).toBe(false);
    expect(shouldShowClassifierHint('image', false)).toBe(false);
    expect(shouldShowClassifierHint('image', true)).toBe(true);
    expect(shouldShowClassifierHint('text', true)).toBe(false);
  });
});

describe('panelState: getEscapeAction', () => {
  it('maps Esc to return to image mode, clear selection, or close overlay', () => {
    expect(getEscapeAction('text')).toBe('to-image');
    expect(getEscapeAction('image')).toBe('clear-selection');
    expect(getEscapeAction('idle')).toBe('close');
  });
});

describe('panelState: getPanelVisibility', () => {
  it('shows compact image mode controls with AI and Google enabled before OCR', () => {
    const state = getPanelVisibility({
      mode: 'image',
      selectionActive: true,
      isCode: false,
      isError: false,
      isOcrRunning: false,
      hasText: false,
      hasQuestion: false,
    });

    expect(state.showPanel).toBe(true);
    expect(state.showTextArea).toBe(false);
    expect(state.showSelectTextBtn).toBe(true);
    expect(state.showCopyImageBtn).toBe(true);
    expect(state.showReadWithAiBtn).toBe(true);
    expect(state.showCopyTextBtn).toBe(false);
    expect(state.showCopyMarkdownBtn).toBe(false);
    expect(state.showExplainErrorBtn).toBe(false);
    expect(state.showBackToImageBtn).toBe(false);
    expect(state.canSearchGoogle).toBe(true);
    expect(state.canAskAi).toBe(true);
    expect(state.canSelectText).toBe(true);
    expect(state.canCopyImage).toBe(true);
  });

  it('hides Copy image and action panel when idle or selection is inactive', () => {
    const idleState = getPanelVisibility({
      mode: 'idle',
      selectionActive: false,
      isCode: false,
      isError: false,
      isOcrRunning: false,
      hasText: false,
      hasQuestion: false,
    });
    expect(idleState.showPanel).toBe(false);
    expect(idleState.showCopyImageBtn).toBe(false);
    expect(idleState.canCopyImage).toBe(false);
  });

  it('hides Copy Markdown for prose and shows it when code is confidently detected', () => {
    const proseState = getPanelVisibility({
      mode: 'text',
      selectionActive: true,
      isCode: false,
      isError: false,
      isOcrRunning: false,
      hasText: true,
      hasQuestion: false,
    });
    expect(proseState.showCopyTextBtn).toBe(true);
    expect(proseState.showCopyMarkdownBtn).toBe(false);
    expect(proseState.showExplainErrorBtn).toBe(false);
    expect(proseState.showBackToImageBtn).toBe(true);
    expect(proseState.showSelectTextBtn).toBe(false);
    expect(proseState.showCopyImageBtn).toBe(false);
    expect(proseState.showReadWithAiBtn).toBe(false);
    expect(proseState.canCopyImage).toBe(false);

    const codeState = getPanelVisibility({
      mode: 'text',
      selectionActive: true,
      isCode: true,
      isError: true,
      isOcrRunning: false,
      hasText: true,
      hasQuestion: false,
    });
    expect(codeState.showCopyMarkdownBtn).toBe(true);
    expect(codeState.showExplainErrorBtn).toBe(true);
  });

  it('describes clipboard+open in image mode, local copy image disclosure, and text send in text mode', () => {
    expect(buildDisclosureText('image', 'Google')).toEqual({
      prefix: 'Copies selection PNG to clipboard and opens ',
      destination: 'Google',
      suffix: ' only when you click.',
    });
    expect(buildDisclosureText('image', '', 'copy-image')).toEqual({
      prefix: 'Copies the selection image to your clipboard. Nothing is sent.',
      destination: '',
      suffix: '',
    });
    expect(buildDisclosureText('text', 'Claude')).toEqual({
      prefix: 'Sends this text to ',
      destination: 'Claude',
      suffix: ' only when you click.',
    });
  });
});
