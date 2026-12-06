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

import type { ActionDestinationId, AiDestinationId } from './destinations';

export type AutoAttachSiteId = AiDestinationId;
export type AttachMethodId =
  | 'file-input'
  | 'focused-paste'
  | 'simulated-paste'
  | 'drop';

export interface AttachTargetConfig {
  id: AutoAttachSiteId;
  label: string;
  originPattern: string;
  methodOrder: AttachMethodId[];
  composerSelectors: string[];
  fileInputSelectors: string[];
  attachmentSelectors: string[];
  gateStableMs: number;
  gateQuietMs: number;
  waitTimeoutMs: number;
  detectTimeoutMs: number;
  enableBackupAction?: boolean;
  enableRecoveryAction?: boolean;
}

export const CHATGPT_GATE_STABLE_MS = 250;
export const CHATGPT_GATE_QUIET_MS = 250;
export const CLAUDE_GATE_STABLE_MS = 500;
export const CLAUDE_GATE_QUIET_MS = 500;
export const ATTACH_WAIT_TIMEOUT_MS = 4000;
export const ATTACH_DETECT_TIMEOUT_MS = 2500;
export const TAB_ATTACH_WINDOW_MS = 20000;
export const ENABLE_BACKUP_ACTION = false;
export const ENABLE_RECOVERY_ACTION = false;
// ChatGPT clears/resets <input type="file"> synchronously inside its change handler, making file-input
// return false even after it already attached the image; use focused-paste only to prevent duplicates.
export const CHATGPT_USE_FILE_INPUT = false;
export const CHATGPT_AUTO_ATTACH_VISIBLE = true;
export const OPTIONAL_CLIPBOARD_READ_PERMISSION = 'clipboardRead' as const;
export const LEGACY_GOOGLE_LENS_ORIGIN = 'https://lens.google.com/*' as const;

export const GENERIC_ATTACHMENT_SELECTORS = [
  'img',
  'canvas',
  'video',
  'img[src^="blob:"]',
  'img[src^="data:"]',
] as const;

export const ATTACH_TARGETS: Record<AutoAttachSiteId, AttachTargetConfig> = {
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    originPattern: 'https://chatgpt.com/*',
    methodOrder: CHATGPT_USE_FILE_INPUT
      ? ['file-input', 'focused-paste']
      : ['focused-paste'],
    // Starting point (UNVERIFIED on live ChatGPT DOM): prefer real #prompt-textarea or ProseMirror in main form, else non-placeholder textarea
    composerSelectors: [
      '#prompt-textarea',
      'main form .ProseMirror[contenteditable="true"]',
      'form .ProseMirror[contenteditable="true"]',
      'textarea',
    ],
    fileInputSelectors: ['input[type="file"]'],
    attachmentSelectors: [
      'form img',
      '[data-testid*="attachment"]',
      '[data-testid*="file"]',
      'div[role="progressbar"]',
    ],
    gateStableMs: CHATGPT_GATE_STABLE_MS,
    gateQuietMs: CHATGPT_GATE_QUIET_MS,
    waitTimeoutMs: ATTACH_WAIT_TIMEOUT_MS,
    detectTimeoutMs: ATTACH_DETECT_TIMEOUT_MS,
    enableBackupAction: ENABLE_BACKUP_ACTION,
    enableRecoveryAction: ENABLE_RECOVERY_ACTION,
  },
  claude: {
    id: 'claude',
    label: 'Claude',
    originPattern: 'https://claude.ai/*',
    methodOrder: ['focused-paste', 'file-input', 'simulated-paste', 'drop'],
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
    gateStableMs: CLAUDE_GATE_STABLE_MS,
    gateQuietMs: CLAUDE_GATE_QUIET_MS,
    waitTimeoutMs: ATTACH_WAIT_TIMEOUT_MS,
    detectTimeoutMs: ATTACH_DETECT_TIMEOUT_MS,
    enableBackupAction: ENABLE_BACKUP_ACTION,
    enableRecoveryAction: ENABLE_RECOVERY_ACTION,
  },
};

export const ORDERED_ATTACH_SITE_IDS: AutoAttachSiteId[] = [
  'chatgpt',
  'claude',
];

export function getVisibleAutoAttachSiteIds(
  chatgptVisible = CHATGPT_AUTO_ATTACH_VISIBLE,
): AutoAttachSiteId[] {
  return ORDERED_ATTACH_SITE_IDS.filter(
    (siteId) => chatgptVisible || siteId !== 'chatgpt',
  );
}

export function isAutoAttachSite(
  destination: ActionDestinationId,
): destination is AutoAttachSiteId {
  return destination === 'chatgpt' || destination === 'claude';
}

export function getAttachTarget(siteId: AutoAttachSiteId): AttachTargetConfig {
  return ATTACH_TARGETS[siteId];
}

export function getOriginPatternForDestination(siteId: AutoAttachSiteId): string {
  return ATTACH_TARGETS[siteId].originPattern;
}

export function getRequestPermissionsPayload(
  siteId: AutoAttachSiteId,
): chrome.permissions.Permissions {
  return {
    permissions: [OPTIONAL_CLIPBOARD_READ_PERMISSION],
    origins: [getOriginPatternForDestination(siteId)],
  };
}

export function getPermissionsToRemoveOnDisable(
  disabledSite: AutoAttachSiteId,
  otherGrantedSites: AutoAttachSiteId[],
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
  openExtensionUploadPage: boolean;
  showEnableAutoAttachLink: boolean;
  originPattern: string | null;
}

/**
 * Pure permission decision logic for Image-mode destination clicks:
 * Google opens the local lens-upload.html form page with no script injection or badge;
 * ChatGPT and Claude run auto-attach only when both origin AND clipboardRead are granted.
 */
export function planImageDestinationAction(
  destination: ActionDestinationId,
  hasOriginPermission: boolean,
  hasClipboardReadPermission = hasOriginPermission,
): ImageActionPlan {
  if (destination === 'google') {
    return {
      openTab: true,
      runAutoAttach: false,
      openExtensionUploadPage: true,
      showEnableAutoAttachLink: false,
      originPattern: null,
    };
  }

  if (!isAutoAttachSite(destination)) {
    return {
      openTab: true,
      runAutoAttach: false,
      openExtensionUploadPage: false,
      showEnableAutoAttachLink: false,
      originPattern: null,
    };
  }

  const canAutoAttach = hasOriginPermission && hasClipboardReadPermission;
  return {
    openTab: true,
    runAutoAttach: canAutoAttach,
    openExtensionUploadPage: false,
    showEnableAutoAttachLink: !canAutoAttach,
    originPattern: getOriginPatternForDestination(destination),
  };
}

/**
 * Combines generic attachment element selectors with site-specific selectors,
 * preserving order without duplicates.
 */
export function buildAttachmentCheckSelectors(
  target: Pick<AttachTargetConfig, 'attachmentSelectors'>,
): string[] {
  return Array.from(
    new Set<string>([
      ...GENERIC_ATTACHMENT_SELECTORS,
      ...target.attachmentSelectors,
    ]),
  );
}

/**
 * Pure count comparison used both after MutationObserver trigger and for the
 * pre-next-method re-check so a late-arriving attachment prevents running
 * duplicate fallback methods.
 */
export function hasNewAttachmentCount(
  beforeCount: number,
  afterCount: number,
): boolean {
  return afterCount > beforeCount;
}

export interface AttachStageTimings {
  destination: ActionDestinationId;
  ok: boolean;
  method?: string;
  clipboardMs?: number;
  tabCreatedMs?: number;
  firstUpdateMs?: number;
  firstUpdateStatus?: string;
  firstCompleteMs?: number;
  executeStartMs?: number;
  executeEndMs?: number;
  composerFoundMs?: number;
  methodResults?: Array<{
    method: string;
    startMs: number;
    endMs: number;
    ok: boolean;
  }>;
  successDetectedMs?: number;
  readyState?: string;
  totalMs: number;
}

export function formatAttachTimingSummary(summary: AttachStageTimings): string {
  const parts: string[] = [
    `dest=${summary.destination}`,
    `ok=${summary.ok}`,
    `total=${Math.round(summary.totalMs)}ms`,
  ];

  if (summary.method) {
    parts.push(`method=${summary.method}`);
  }
  if (typeof summary.clipboardMs === 'number') {
    parts.push(`clipboard=${Math.round(summary.clipboardMs)}ms`);
  }
  if (typeof summary.tabCreatedMs === 'number') {
    parts.push(`tabCreated=${Math.round(summary.tabCreatedMs)}ms`);
  }
  if (typeof summary.firstUpdateMs === 'number') {
    const st = summary.firstUpdateStatus ? `(${summary.firstUpdateStatus})` : '';
    parts.push(`firstUpdate=${Math.round(summary.firstUpdateMs)}ms${st}`);
  }
  if (typeof summary.firstCompleteMs === 'number') {
    parts.push(`complete=${Math.round(summary.firstCompleteMs)}ms`);
  }
  if (typeof summary.executeStartMs === 'number') {
    parts.push(`injectStart=${Math.round(summary.executeStartMs)}ms`);
  }
  if (typeof summary.composerFoundMs === 'number') {
    parts.push(`composerFound=${Math.round(summary.composerFoundMs)}ms`);
  }
  if (summary.methodResults && summary.methodResults.length > 0) {
    const methodStr = summary.methodResults
      .map(
        (m) =>
          `${m.method}:${Math.round(m.startMs)}->${Math.round(m.endMs)}ms(${m.ok ? 'ok' : 'miss'})`,
      )
      .join(',');
    parts.push(`methods=[${methodStr}]`);
  }
  if (typeof summary.successDetectedMs === 'number') {
    parts.push(`attachedAt=${Math.round(summary.successDetectedMs)}ms`);
  }
  if (typeof summary.executeEndMs === 'number') {
    parts.push(`injectEnd=${Math.round(summary.executeEndMs)}ms`);
  }
  if (summary.readyState) {
    parts.push(`readyState=${summary.readyState}`);
  }

  return `[DrawSearch][attach][t] SUMMARY ${parts.join(' ')}`;
}

export interface AttachSuccessToastParams {
  method: string;
  totalMs: number;
  pageReadyMs: number;
  actions?: number;
}

export function formatAttachSuccessToast(
  params: AttachSuccessToastParams,
): string {
  const actionsPart =
    typeof params.actions === 'number' ? `, actions=${params.actions}` : '';
  return `DrawSearch: attached via ${params.method} in ${Math.round(params.totalMs)} ms (page ready at ${Math.round(params.pageReadyMs)} ms${actionsPart})`;
}

export interface AttachFailureToastParams {
  reason: string;
  composerMs: number | null;
  attempts: number;
  actions?: number;
  hasFocus: boolean;
}

export function buildAttachFailureReason(
  baseReason: string,
  hasFocus: boolean,
): string {
  if (!hasFocus) {
    return baseReason
      ? `document did not have focus (hasFocus=false); ${baseReason}`
      : 'document did not have focus (hasFocus=false)';
  }
  return baseReason;
}

export function formatAttachFailureToast(
  params: AttachFailureToastParams,
): string {
  const fullReason = buildAttachFailureReason(params.reason, params.hasFocus);
  const composerText =
    typeof params.composerMs === 'number'
      ? `${Math.round(params.composerMs)} ms`
      : 'none';
  const actionsPart =
    typeof params.actions === 'number' ? `, actions=${params.actions}` : '';
  return `Auto-attach failed: ${fullReason}. Image copied. Press Ctrl+V. [composer ${composerText}, attempts ${params.attempts}${actionsPart}, hasFocus ${params.hasFocus}]`;
}

export interface AttachMethodDebugEntry {
  method: string;
  executed: boolean;
  touched: boolean;
  returnedOk: boolean;
  reason: string;
  ok: boolean;
  startMs: number;
  endMs: number;
}

export interface ActionLogDebugEntry {
  method: string;
  reason: string;
  startMs: number;
}

export const DOM_SNAPSHOT_MAX_NODES = 60;
export const DOM_SNAPSHOT_MAX_DEPTH = 6;
export const DOM_SNAPSHOT_ARIA_LABEL_MAX_CHARS = 40;

export interface DomSnapshotNode {
  tagName: string;
  role?: string | null;
  type?: string | null;
  'data-testid'?: string | null;
  'aria-label'?: string | null;
  children?: DomSnapshotNode[];
}

/**
 * Enforces structural privacy limits on composer container DOM snapshots:
 * max 60 nodes, max depth 6, strictly tagName/role/type/data-testid/aria-label (<= 40 chars).
 */
export function sanitizeDomSnapshot(
  root: DomSnapshotNode | null | undefined,
  maxNodes = DOM_SNAPSHOT_MAX_NODES,
  maxDepth = DOM_SNAPSHOT_MAX_DEPTH,
  maxAriaLabelChars = DOM_SNAPSHOT_ARIA_LABEL_MAX_CHARS,
): DomSnapshotNode | null {
  if (!root || typeof root.tagName !== 'string' || !root.tagName) {
    return null;
  }

  let count = 0;
  const walk = (
    node: DomSnapshotNode,
    depth: number,
  ): DomSnapshotNode | null => {
    if (count >= maxNodes || depth > maxDepth || !node.tagName) {
      return null;
    }
    count += 1;

    const clean: DomSnapshotNode = {
      tagName: String(node.tagName).toUpperCase(),
    };
    if (typeof node.role === 'string' && node.role.length > 0) {
      clean.role = node.role;
    }
    if (typeof node.type === 'string' && node.type.length > 0) {
      clean.type = node.type;
    }
    if (typeof node['data-testid'] === 'string' && node['data-testid'].length > 0) {
      clean['data-testid'] = node['data-testid'];
    }
    if (typeof node['aria-label'] === 'string' && node['aria-label'].length > 0) {
      clean['aria-label'] = node['aria-label'].slice(0, maxAriaLabelChars);
    }

    if (depth < maxDepth && Array.isArray(node.children) && node.children.length > 0) {
      const cleanChildren: DomSnapshotNode[] = [];
      for (const child of node.children) {
        if (count >= maxNodes) {
          break;
        }
        const snappedChild = walk(child, depth + 1);
        if (snappedChild) {
          cleanChildren.push(snappedChild);
        }
      }
      if (cleanChildren.length > 0) {
        clean.children = cleanChildren;
      }
    }

    return clean;
  };

  return walk(root, 0);
}

export interface PasteEventDebugEntry {
  targetTag: string | null;
  targetId: string | null;
  isTrusted: boolean;
  filesLength: number;
  itemsLength: number;
  timeMs: number;
}

export interface ComposerElementDebugInfo {
  tag: string;
  id: string | null;
  classes: string[];
  contenteditable: string | null;
}

export const TIMELINE_STAGE_KEYS = [
  'tabCreated',
  'firstInjection',
  'anyComposerCandidateSeen',
  'realComposerSeen',
  'candidateStableDone',
  'containerQuietDone',
  'gateDone',
  'actionStart',
  'pasteEventSeen',
  'firstEvidence',
  'confirmedEvidence',
] as const;

export type TimelineStageKey = (typeof TIMELINE_STAGE_KEYS)[number];

export type AttachTimeline = Record<TimelineStageKey, number | null>;

export interface TimelineGap {
  from: TimelineStageKey;
  to: TimelineStageKey;
  label: string;
  gapMs: number;
}

/**
 * Normalizes raw timeline stage timestamps (in ms since clickAtMs) into the canonical 11-key object.
 */
export function buildAttachTimeline(
  raw?: Partial<Record<TimelineStageKey, number | null | undefined>>,
): AttachTimeline {
  const out = {} as AttachTimeline;
  for (const key of TIMELINE_STAGE_KEYS) {
    const val = raw?.[key];
    out[key] =
      typeof val === 'number' && Number.isFinite(val) ? Math.round(val) : null;
  }
  return out;
}

/**
 * Finds the consecutive pair of recorded (non-null) timeline points sorted
 * chronologically with the largest non-negative difference.
 */
export function findBiggestTimelineGap(
  timeline: AttachTimeline,
): TimelineGap | null {
  const points: Array<{ key: TimelineStageKey; ms: number; order: number }> = [];
  for (let i = 0; i < TIMELINE_STAGE_KEYS.length; i++) {
    const key = TIMELINE_STAGE_KEYS[i];
    const ms = timeline[key];
    if (typeof ms === 'number' && Number.isFinite(ms)) {
      points.push({ key, ms, order: i });
    }
  }
  if (points.length < 2) {
    return null;
  }
  points.sort((a, b) => (a.ms !== b.ms ? a.ms - b.ms : a.order - b.order));

  let best: TimelineGap | null = null;
  for (let i = 0; i < points.length - 1; i++) {
    const cur = points[i];
    const next = points[i + 1];
    const gapMs = Math.max(0, Math.round(next.ms - cur.ms));
    if (!best || gapMs > best.gapMs) {
      best = {
        from: cur.key,
        to: next.key,
        label: `${cur.key} -> ${next.key}`,
        gapMs,
      };
    }
  }
  return best;
}

export function formatAttachTimelineLine(
  destination: string,
  timeline: AttachTimeline,
  biggestGap: TimelineGap | null = findBiggestTimelineGap(timeline),
): string {
  const stageParts = TIMELINE_STAGE_KEYS.map(
    (key) => `${key}=${timeline[key] !== null ? `${timeline[key]}ms` : 'null'}`,
  );
  const gapStr = biggestGap
    ? `${biggestGap.from}->${biggestGap.to}:${biggestGap.gapMs}ms`
    : 'none';
  return `[DrawSearch][attach][t] TIMELINE dest=${destination} ${stageParts.join(' ')} biggestGap=${gapStr}`;
}

export interface AttachDebugInfo {
  destination: AutoAttachSiteId | string;
  readyState: string;
  composer: ComposerElementDebugInfo | null;
  composerReplaced: boolean;
  replacedAtMs: number | null;
  recoveryUsed: boolean;
  timeline?: Partial<AttachTimeline>;
  gate: {
    satisfied: boolean;
    fullySatisfied: boolean;
    reason: string;
    timeMs: number;
  };
  methodsTried: AttachMethodDebugEntry[];
  actionLog?: ActionLogDebugEntry[];
  domSnapshot?: DomSnapshotNode | null;
  pasteEvents: PasteEventDebugEntry[];
  composerScopedEvidence: {
    thumbnailsBefore: number;
    thumbnailsAfter: number;
    heightBeforePx: number | null;
    heightAfterPx: number | null;
    firstAppearedMs: number | 'never';
    duplicateSuspected: boolean;
  };
  documentEvidence: {
    countBefore: number;
    countAfter: number;
  };
  actions: number;
  totalTimeMs: number;
  extensionVersion: string;
}

/**
 * Formats non-sensitive timing/evidence diagnostics for one-click clipboard copy.
 * Contains no page text, input values, src URLs, or images.
 */
export function buildAttachDebugInfoJson(info: AttachDebugInfo): string {
  const timeline = buildAttachTimeline(info.timeline);
  const biggestGap = findBiggestTimelineGap(timeline);
  const domSnapshot = sanitizeDomSnapshot(info.domSnapshot);
  return JSON.stringify(
    {
      destination: info.destination,
      readyState: info.readyState,
      composer: info.composer,
      composerReplaced: Boolean(info.composerReplaced),
      replacedAtMs:
        typeof info.replacedAtMs === 'number'
          ? Math.round(info.replacedAtMs)
          : null,
      recoveryUsed: Boolean(info.recoveryUsed),
      timeline,
      biggestGap,
      gate: {
        satisfied: info.gate.satisfied,
        fullySatisfied: info.gate.fullySatisfied,
        reason: info.gate.reason,
        timeMs: Math.round(info.gate.timeMs),
      },
      methodsTried: info.methodsTried.map((m) => ({
        method: m.method,
        executed: Boolean(m.executed),
        touched: Boolean(m.touched),
        returnedOk: Boolean(m.returnedOk),
        reason: m.reason,
        ok: Boolean(m.ok),
        startMs: Math.round(m.startMs),
        endMs: Math.round(m.endMs),
      })),
      actionLog: (info.actionLog ?? []).map((a) => ({
        method: a.method,
        reason: a.reason,
        startMs: Math.round(a.startMs),
      })),
      domSnapshot,
      pasteEvents: info.pasteEvents.map((p) => ({
        targetTag: p.targetTag,
        targetId: p.targetId,
        isTrusted: Boolean(p.isTrusted),
        filesLength: p.filesLength,
        itemsLength: p.itemsLength,
        timeMs: Math.round(p.timeMs),
      })),
      composerScopedEvidence: {
        thumbnailsBefore: info.composerScopedEvidence.thumbnailsBefore,
        thumbnailsAfter: info.composerScopedEvidence.thumbnailsAfter,
        heightBeforePx: info.composerScopedEvidence.heightBeforePx,
        heightAfterPx: info.composerScopedEvidence.heightAfterPx,
        firstAppearedMs:
          typeof info.composerScopedEvidence.firstAppearedMs === 'number'
            ? Math.round(info.composerScopedEvidence.firstAppearedMs)
            : 'never',
        duplicateSuspected: Boolean(
          info.composerScopedEvidence.duplicateSuspected,
        ),
      },
      documentEvidence: {
        countBefore: info.documentEvidence.countBefore,
        countAfter: info.documentEvidence.countAfter,
      },
      actions: info.actions,
      totalTimeMs: Math.round(info.totalTimeMs),
      extensionVersion: info.extensionVersion,
    },
    null,
    2,
  );
}
