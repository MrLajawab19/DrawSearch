/**
 * Constants and pure helpers for optional auto-attach on supported destinations.
 * Keep all site selectors, origin permission patterns, and timeouts here so
 * updates require editing only this file.
 */

import type { ActionDestinationId } from './destinations';

export interface AttachTargetConfig {
  id: ActionDestinationId;
  label: string;
  originPattern: string;
  targetSelectors: string[];
  fileInputSelectors: string[];
  attachmentSelectors: string[];
  waitTimeoutMs: number;
  detectTimeoutMs: number;
}

export const ATTACH_WAIT_TIMEOUT_MS = 15000;
export const ATTACH_DETECT_TIMEOUT_MS = 3000;
export const TAB_LOAD_TIMEOUT_MS = 20000;

export const ATTACH_TARGETS: Record<ActionDestinationId, AttachTargetConfig> = {
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    originPattern: 'https://chatgpt.com/*',
    targetSelectors: ['#prompt-textarea', 'form div[contenteditable="true"]'],
    fileInputSelectors: ['input[type="file"]'],
    attachmentSelectors: [
      'form img',
      '[data-testid*="attachment"]',
      '[data-testid*="file"]',
      'div[role="progressbar"]',
    ],
    waitTimeoutMs: ATTACH_WAIT_TIMEOUT_MS,
    detectTimeoutMs: ATTACH_DETECT_TIMEOUT_MS,
  },
  claude: {
    id: 'claude',
    label: 'Claude',
    originPattern: 'https://claude.ai/*',
    targetSelectors: [
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"]',
      'input[type="file"]',
    ],
    fileInputSelectors: ['input[type="file"]'],
    attachmentSelectors: [
      'fieldset img',
      'form img',
      '[data-testid*="file-thumbnail"]',
      '[data-testid*="attachment"]',
    ],
    waitTimeoutMs: ATTACH_WAIT_TIMEOUT_MS,
    detectTimeoutMs: ATTACH_DETECT_TIMEOUT_MS,
  },
  google: {
    id: 'google',
    label: 'Google Lens',
    originPattern: 'https://lens.google.com/*',
    targetSelectors: ['input[type="file"]', 'body'],
    fileInputSelectors: ['input[type="file"]'],
    attachmentSelectors: ['img[src^="blob:"]', 'img[src^="data:"]'],
    waitTimeoutMs: ATTACH_WAIT_TIMEOUT_MS,
    detectTimeoutMs: ATTACH_DETECT_TIMEOUT_MS,
  },
};

export const ORDERED_ATTACH_SITE_IDS: ActionDestinationId[] = [
  'chatgpt',
  'claude',
  'google',
];

export function getAttachTarget(
  destination: ActionDestinationId,
): AttachTargetConfig {
  return ATTACH_TARGETS[destination];
}

export function getOriginPatternForDestination(
  destination: ActionDestinationId,
): string {
  return ATTACH_TARGETS[destination].originPattern;
}

export interface DecodedDataUrl {
  mimeType: string;
  bytes: Uint8Array;
}

/**
 * Decodes a base64 data URL using atob (no fetch) into MIME type + raw bytes.
 */
export function decodeDataUrlToBytes(dataUrl: string): DecodedDataUrl {
  const commaIdx = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || commaIdx === -1) {
    throw new Error('Invalid data URL format.');
  }

  const header = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  if (!header.includes(';base64')) {
    throw new Error('Only base64-encoded data URLs are supported.');
  }

  const mimeType = header.split(';')[0] || 'image/png';
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return { mimeType, bytes };
}

export interface ImageActionPlan {
  openTab: boolean;
  runAutoAttach: boolean;
  showEnableAutoAttachLink: boolean;
  originPattern: string;
}

/**
 * Pure permission decision logic for Image-mode destination clicks:
 * always opens the destination tab, runs auto-attach only if permission is granted,
 * and shows the "Turn on auto-attach" link only when permission is not granted.
 */
export function planImageDestinationAction(
  destination: ActionDestinationId,
  hasOriginPermission: boolean,
): ImageActionPlan {
  return {
    openTab: true,
    runAutoAttach: hasOriginPermission,
    showEnableAutoAttachLink: !hasOriginPermission,
    originPattern: getOriginPatternForDestination(destination),
  };
}
