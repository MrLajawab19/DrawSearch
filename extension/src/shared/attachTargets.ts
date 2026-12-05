/**
 * Constants and pure helpers for optional auto-attach on supported destinations.
 *
 * HOW TO UPDATE SELECTORS WHEN A SITE CHANGES ITS DOM:
 * 1. Edit only the `ATTACH_TARGETS[site]` entry below.
 * 2. `composerSelectors`: ordered CSS selectors for the visible, enabled chat box
 *    or paste target (tried first for trusted `execCommand('paste')`, simulated
 *    `paste`, and `drop`; hidden `<input type="file">` elements are automatically
 *    ignored when looking for a paste target).
 * 3. `fileInputSelectors`: ordered CSS selectors for `<input type="file">` used
 *    by the file-input attachment method (may be visually hidden).
 * 4. `attachmentSelectors`: CSS selectors counted before/after each method to
 *    confirm that an image preview or attachment element appeared within 3s.
 */

import type { ActionDestinationId } from './destinations';

export interface AttachTargetConfig {
  id: ActionDestinationId;
  label: string;
  originPattern: string;
  composerSelectors: string[];
  fileInputSelectors: string[];
  attachmentSelectors: string[];
  waitTimeoutMs: number;
  detectTimeoutMs: number;
}

export const ATTACH_WAIT_TIMEOUT_MS = 15000;
export const ATTACH_DETECT_TIMEOUT_MS = 3000;
export const TAB_ATTACH_WINDOW_MS = 20000;
export const OPTIONAL_CLIPBOARD_READ_PERMISSION = 'clipboardRead' as const;

export const ATTACH_TARGETS: Record<ActionDestinationId, AttachTargetConfig> = {
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    originPattern: 'https://chatgpt.com/*',
    composerSelectors: ['#prompt-textarea', 'form div[contenteditable="true"]'],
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
    composerSelectors: [
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"]',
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
    composerSelectors: ['[role="textbox"]', 'textarea', 'body'],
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

export function getRequestPermissionsPayload(
  destination: ActionDestinationId,
): chrome.permissions.Permissions {
  return {
    permissions: [OPTIONAL_CLIPBOARD_READ_PERMISSION],
    origins: [getOriginPatternForDestination(destination)],
  };
}

export function getPermissionsToRemoveOnDisable(
  disabledSite: ActionDestinationId,
  otherGrantedSites: ActionDestinationId[],
): chrome.permissions.Permissions {
  const stillHasOtherEnabledSite = otherGrantedSites.some(
    (site) => site !== disabledSite,
  );
  if (stillHasOtherEnabledSite) {
    return {
      origins: [getOriginPatternForDestination(disabledSite)],
    };
  }
  return {
    permissions: [OPTIONAL_CLIPBOARD_READ_PERMISSION],
    origins: [getOriginPatternForDestination(disabledSite)],
  };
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
 * runs auto-attach only when both the site origin AND clipboardRead are granted.
 */
export function planImageDestinationAction(
  destination: ActionDestinationId,
  hasOriginPermission: boolean,
  hasClipboardReadPermission = hasOriginPermission,
): ImageActionPlan {
  const canAutoAttach = hasOriginPermission && hasClipboardReadPermission;
  return {
    openTab: true,
    runAutoAttach: canAutoAttach,
    showEnableAutoAttachLink: !canAutoAttach,
    originPattern: getOriginPatternForDestination(destination),
  };
}
