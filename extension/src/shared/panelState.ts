/**
 * Pure UI state planning for overlay result panel modes (Image mode vs Text mode),
 * Escape key transitions, button visibility, and disclosure messaging.
 */

export type PanelMode = 'idle' | 'image' | 'text';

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
  showReadWithAiBtn: boolean;
  showCopyTextBtn: boolean;
  showCopyMarkdownBtn: boolean;
  showExplainErrorBtn: boolean;
  showBackToImageBtn: boolean;
  canSearchGoogle: boolean;
  canAskAi: boolean;
  canSelectText: boolean;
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
      showReadWithAiBtn: false,
      showCopyTextBtn: false,
      showCopyMarkdownBtn: false,
      showExplainErrorBtn: false,
      showBackToImageBtn: false,
      canSearchGoogle: false,
      canAskAi: false,
      canSelectText: false,
    };
  }

  if (input.mode === 'image') {
    return {
      showPanel: true,
      showTextArea: false,
      showCodeControls: false,
      showSelectTextBtn: true,
      showReadWithAiBtn: true,
      showCopyTextBtn: false,
      showCopyMarkdownBtn: false,
      showExplainErrorBtn: false,
      showBackToImageBtn: false,
      canSearchGoogle: true,
      canAskAi: true,
      canSelectText: true,
    };
  }

  // 'text' mode
  return {
    showPanel: true,
    showTextArea: true,
    showCodeControls: !input.isOcrRunning && input.hasText,
    showSelectTextBtn: false,
    showReadWithAiBtn: false,
    showCopyTextBtn: true,
    showCopyMarkdownBtn: !input.isOcrRunning && input.hasText && input.isCode,
    showExplainErrorBtn: !input.isOcrRunning && input.isError,
    showBackToImageBtn: true,
    canSearchGoogle: !input.isOcrRunning && input.hasText,
    canAskAi: !input.isOcrRunning && (input.hasText || input.hasQuestion),
    canSelectText: false,
  };
}

export function buildDisclosureText(
  mode: PanelMode,
  destinationLabel: string,
): { prefix: string; destination: string; suffix: string } {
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
