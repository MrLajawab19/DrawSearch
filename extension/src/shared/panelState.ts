/**
 * Pure UI state planning for overlay result panel modes (Image mode vs Text mode),
 * Escape key transitions, button visibility, and disclosure messaging.
 */

import { CLASSIFIER_HINT_ENABLED } from './selectionStyle';

export type PanelMode = 'idle' | 'image' | 'text';

export function shouldShowClassifierHint(
  mode: PanelMode,
  classifierHintEnabled = CLASSIFIER_HINT_ENABLED,
): boolean {
  return classifierHintEnabled && mode === 'image';
}

export type EscapeAction = 'to-image' | 'clear-selection' | 'close';

export interface PanelVisibilityInput {
  mode: PanelMode;
  selectionActive: boolean;
  isCode: boolean;
  isError: boolean;
  isOcrRunning: boolean;
  hasText: boolean;
  hasQuestion: boolean;
}

export interface PanelVisibilityState {
  showPanel: boolean;
  showTextArea: boolean;
  showCodeControls: boolean;
  showSelectTextBtn: boolean;
  showCopyImageBtn: boolean;
  showReadWithAiBtn: boolean;
  showCopyTextBtn: boolean;
  showCopyMarkdownBtn: boolean;
  showExplainErrorBtn: boolean;
  showBackToImageBtn: boolean;
  canSearchGoogle: boolean;
  canAskAi: boolean;
  canSelectText: boolean;
  canCopyImage: boolean;
}

export function getEscapeAction(mode: PanelMode): EscapeAction {
  if (mode === 'text') {
    return 'to-image';
  }
  if (mode === 'image') {
    return 'clear-selection';
  }
  return 'close';
}

export function getPanelVisibility(
  input: PanelVisibilityInput,
): PanelVisibilityState {
  if (!input.selectionActive || input.mode === 'idle') {
    return {
      showPanel: false,
      showTextArea: false,
      showCodeControls: false,
      showSelectTextBtn: false,
      showCopyImageBtn: false,
      showReadWithAiBtn: false,
      showCopyTextBtn: false,
      showCopyMarkdownBtn: false,
      showExplainErrorBtn: false,
      showBackToImageBtn: false,
      canSearchGoogle: false,
      canAskAi: false,
      canSelectText: false,
      canCopyImage: false,
    };
  }

  if (input.mode === 'image') {
    return {
      showPanel: true,
      showTextArea: false,
      showCodeControls: false,
      showSelectTextBtn: true,
      showCopyImageBtn: true,
      showReadWithAiBtn: true,
      showCopyTextBtn: false,
      showCopyMarkdownBtn: false,
      showExplainErrorBtn: false,
      showBackToImageBtn: false,
      canSearchGoogle: true,
      canAskAi: true,
      canSelectText: true,
      canCopyImage: true,
    };
  }

  // 'text' mode
  return {
    showPanel: true,
    showTextArea: true,
    showCodeControls: !input.isOcrRunning && input.hasText,
    showSelectTextBtn: false,
    showCopyImageBtn: false,
    showReadWithAiBtn: false,
    showCopyTextBtn: true,
    showCopyMarkdownBtn: !input.isOcrRunning && input.hasText && input.isCode,
    showExplainErrorBtn: !input.isOcrRunning && input.isError,
    showBackToImageBtn: true,
    canSearchGoogle: !input.isOcrRunning && input.hasText,
    canAskAi: !input.isOcrRunning && (input.hasText || input.hasQuestion),
    canSelectText: false,
    canCopyImage: false,
  };
}

export type DisclosureAction = 'destination' | 'copy-image';

export function buildDisclosureText(
  mode: PanelMode,
  destinationLabel: string,
  action: DisclosureAction = 'destination',
): { prefix: string; destination: string; suffix: string } {
  if (action === 'copy-image') {
    return {
      prefix: 'Copies the selection image to your clipboard. Nothing is sent.',
      destination: '',
      suffix: '',
    };
  }

  if (mode === 'image') {
    return {
      prefix: 'Copies selection PNG to clipboard and opens ',
      destination: destinationLabel,
      suffix: ' only when you click.',
    };
  }

  return {
    prefix: 'Sends this text to ',
    destination: destinationLabel,
    suffix: ' only when you click.',
  };
}
