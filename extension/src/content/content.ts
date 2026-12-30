import {
  cleanMixedText,
  formatMixedAsMarkdown,
  type CleanMixedResult,
} from '../shared/codeClean';
import {
  buildAiDestinationLink,
  buildGoogleSearchUrl,
  DEFAULT_AI_DESTINATION,
  getDestinationLabel,
  GOOGLE_IMAGE_CLOSE_DELAY_MS,
  GOOGLE_IMAGE_PASTE_MESSAGE,
  IMAGE_COPIED_PASTE_MESSAGE,
  IMAGE_MODE_CLOSE_DELAY_MS,
  READ_WITH_AI_PROMPT,
  type ActionDestinationId,
  type AiDestinationId,
} from '../shared/destinations';
import {
  buildExplainErrorPrompt,
  detectError,
  type DetectErrorResult,
} from '../shared/errorDetect';
import {
  boundingRect,
  cssToImageBoundingBox,
  resolveSelectionRect,
  type BoundingBox,
  type Point,
} from '../shared/geometry';
import {
  estimateCharWidth,
  type OcrWord,
} from '../shared/layout';
import type {
  ExtensionMessage,
  ImageDestinationResponse,
  OcrMessageResponse,
  OpenCaptureResponse,
  OpenTabResponse,
  ToggleOffResponse,
} from '../shared/messages';
import {
  clampPanelPosition,
  decidePanelPlacement,
  placeAutomatically,
  type PanelPlacementEvent,
} from '../shared/panelPosition';
import {
  buildDisclosureText,
  getEscapeAction,
  getPanelVisibility,
  shouldShowClassifierHint,
  type PanelMode,
} from '../shared/panelState';
import {
  computeStrokeSegmentStyle,
  getCursorForHitTarget,
  hitTest,
  moveRect,
  resizeRect,
  type HandleId,
} from '../shared/selectionAdjust';
import {
  CLASSIFIER_HINT_IMAGE,
  CLASSIFIER_HINT_MIXED,
  CLASSIFIER_HINT_TEXT,
  CLASSIFIER_RECOMMENDED_BG,
  CLASSIFIER_RECOMMENDED_BORDER,
  CLASSIFIER_RECOMMENDED_GLOW,
  ENABLE_EXTRA_OCR_PASSES,
  HANDLE_HIT_SIZE_PX,
  HANDLE_VISUAL_SIZE_PX,
  LIVE_BBOX_DASH_PATTERN,
  LIVE_BBOX_LINE_WIDTH_PX,
  LIVE_BBOX_STROKE_COLOR,
  LIVE_THUMBNAIL_THROTTLE_MS,
  MIN_ADJUST_RECT_SIZE_PX,
  OCR_READJUST_DEBOUNCE_MS,
  OUTSIDE_DIM_OPACITY,
  PANEL_COLLAPSED_WIDTH_PX,
  PANEL_MIN_VISIBLE_HEADER_PX,
  RECT_BORDER_COLOR,
  RECT_BORDER_WIDTH_PX,
  RECT_CORNER_RADIUS_PX,
  RECT_INNER_GLOW,
  RECT_INNER_GLOW_BLUR_PX,
  RECT_OUTER_GLOW_BLUE,
  RECT_OUTER_GLOW_BLUE_BLUR_PX,
  RECT_OUTER_GLOW_LAVENDER,
  RECT_OUTER_GLOW_LAVENDER_BLUR_PX,
  RECT_REVEAL_DURATION_MS,
  SMALL_SELECTION_HINT_TEXT,
  SMALL_SELECTION_MIN_HEIGHT_PX,
  SMALL_SELECTION_MIN_WIDTH_PX,
  STROKE_HEAD_FADE_POINTS,
  STROKE_HEAD_GLOW_ALPHA,
  STROKE_HEAD_GLOW_COLOR_RGB,
  STROKE_HEAD_GLOW_RADIUS_PX,
  STROKE_TAIL_ALPHA,
  STROKE_TAIL_COLOR_RGB,
  STROKE_TAIL_WIDTH_PX,
  WORD_HANDLE_FILL_COLOR,
  WORD_HANDLE_GLOW_BLUR_PX,
  WORD_HANDLE_GLOW_COLOR,
  WORD_HANDLE_HIT_SIZE_PX,
  WORD_HANDLE_OFFSET_Y_PX,
  WORD_HANDLE_RADIUS_PX,
  WORD_HANDLE_STROKE_COLOR,
  WORD_HIGHLIGHT_CORNER_RADIUS_PX,
  WORD_LOW_CONFIDENCE_DASH_PATTERN,
  WORD_LOW_CONFIDENCE_UNDERLINE_COLOR,
  WORD_SELECTED_FILL_COLOR,
  WORD_SELECTED_STROKE_COLOR,
  WORD_UNSELECTED_FILL_COLOR,
  WORD_UNSELECTED_STROKE_COLOR,
} from '../shared/selectionStyle';
import {
  analyzeOcrConfidence,
  computeFloatingToolbarPosition,
  computeSelectedLineHighlightRects,
  extendSelection,
  findWordIndexAtPoint,
  getWordHandlePositions,
  hitTestWordHandles,
  moveHandle,
  nearestWordIndex,
  orderWordsInReadingOrder,
  selectAll,
  selectedText,
  selectLine,
  selectWord,
  type IndexedWord,
  type WordHandleId,
  type WordSelectionRange,
} from '../shared/wordSelection';
import {
  buildAdaptiveCodeCandidate,
  buildOcrCandidates,
  buildPrimaryOcrCandidate,
  computeMeanWordConfidence,
  estimateMonospaceCharWidth,
  filterReliableOcrWordsWithReport,
  isLowConfidenceOcrResult,
  scoreOcrResult,
  shouldAcceptExtraCandidate,
  shouldPreferAdaptiveCodeCandidate,
  shouldRunAdaptiveCodePass,
  shouldRunExtraOcrPasses,
  type OcrCandidate,
  type OcrScoreResult,
  type RgbaImage,
} from '../shared/imagePrep';
import { classifySelection } from '../shared/selectionClassifier';
import { detectQrInImage, isSafeQrOpenUrl } from '../shared/qrDetect';
import { loadDefaultAiDestination } from '../shared/settings';
import overlayCss from './overlay.css?inline';

interface SelectionState {
  active: boolean;
  cssBoundingBox: BoundingBox;
  physicalBoundingBox: BoundingBox;
}

const HOST_ID = 'drawsearch-overlay-host';
const REGISTERED_FLAG = '__drawsearchExtensionLoaded';
const OCR_MAX_PASSES = 3;
const OCR_TIME_BUDGET_MS = 4000;

class DrawSearchOverlay {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private overlayRoot: HTMLDivElement | null = null;
  private captureImage: HTMLImageElement | null = null;
  private dimmedLayer: HTMLDivElement | null = null;
  private selectionCanvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private wordSelectionCanvas: HTMLCanvasElement | null = null;
  private wordCtx: CanvasRenderingContext2D | null = null;
  private wordFloatingToolbar: HTMLDivElement | null = null;
  private wordTbCopyBtn: HTMLButtonElement | null = null;
  private wordTbChatgptBtn: HTMLButtonElement | null = null;
  private wordTbClaudeBtn: HTMLButtonElement | null = null;
  private wordTbGoogleBtn: HTMLButtonElement | null = null;
  private wordTbSelectAllBtn: HTMLButtonElement | null = null;
  private selectionRectEl: HTMLDivElement | null = null;
  private headGlowSprite: HTMLCanvasElement | null = null;

  private resultPanel: HTMLDivElement | null = null;
  private panelHeaderEl: HTMLDivElement | null = null;
  private panelCollapseBtn: HTMLButtonElement | null = null;
  private cropPreviewCanvas: HTMLCanvasElement | null = null;
  private ocrStatusText: HTMLDivElement | null = null;
  private ocrTimingText: HTMLDivElement | null = null;
  private classifierHintEl: HTMLDivElement | null = null;
  private smallSelectionHintEl: HTMLDivElement | null = null;
  private lowConfHintEl: HTMLDivElement | null = null;
  private tryReadWithAiBtn: HTMLButtonElement | null = null;
  private backToImageBtn: HTMLButtonElement | null = null;
  private pasteNoticeEl: HTMLDivElement | null = null;
  private pasteNoticeTextEl: HTMLSpanElement | null = null;
  private turnOnAutoAttachBtn: HTMLButtonElement | null = null;
  private qrBannerEl: HTMLDivElement | null = null;
  private qrTextEl: HTMLDivElement | null = null;
  private qrCopyBtn: HTMLButtonElement | null = null;
  private qrOpenBtn: HTMLButtonElement | null = null;
  private codeControlsRow: HTMLDivElement | null = null;
  private codeBadgeEl: HTMLSpanElement | null = null;
  private codeConfBadgeEl: HTMLSpanElement | null = null;
  private codeChangesEl: HTMLSpanElement | null = null;
  private cleanupToggle: HTMLInputElement | null = null;
  private showDiffBtn: HTMLButtonElement | null = null;
  private showOriginalBtn: HTMLButtonElement | null = null;
  private codeDiffViewEl: HTMLDivElement | null = null;
  private bracketWarningEl: HTMLDivElement | null = null;
  private extractedTextArea: HTMLTextAreaElement | null = null;
  private questionInput: HTMLInputElement | null = null;
  private selectTextBtn: HTMLButtonElement | null = null;
  private copyImageBtn: HTMLButtonElement | null = null;
  private copyImageBtnText: HTMLSpanElement | null = null;
  private readWithAiBtn: HTMLButtonElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private copyBtnText: HTMLSpanElement | null = null;
  private copyRawBtn: HTMLButtonElement | null = null;
  private copyRawBtnText: HTMLSpanElement | null = null;
  private copyMarkdownBtn: HTMLButtonElement | null = null;
  private copyMarkdownBtnText: HTMLSpanElement | null = null;
  private googleBtn: HTMLButtonElement | null = null;
  private claudeBtn: HTMLButtonElement | null = null;
  private chatgptBtn: HTMLButtonElement | null = null;
  private explainErrorBtn: HTMLButtonElement | null = null;
  private disclosurePrefixEl: HTMLSpanElement | null = null;
  private disclosureDestinationEl: HTMLElement | null = null;
  private disclosureSuffixEl: HTMLSpanElement | null = null;
  private footerHintEl: HTMLSpanElement | null = null;

  private interactionMode:
    | 'idle'
    | 'draw'
    | 'resize'
    | 'move'
    | 'panel-drag'
    | 'word-drag'
    | 'word-handle' = 'idle';
  private isShiftMode = false;
  private activePointerId: number | null = null;
  private currentPoints: Point[] = [];
  private adjustHandle: HandleId | null = null;
  private adjustStartPoint: Point = { x: 0, y: 0 };
  private adjustStartRect: BoundingBox = { x: 0, y: 0, width: 0, height: 0 };
  private panelManualPosition: Point | null = null;
  private isPanelCollapsed = false;
  private panelDragStartPointer: Point = { x: 0, y: 0 };
  private panelDragStartPos: Point = { x: 0, y: 0 };
  private ocrPhysicalWords: OcrWord[] = [];
  private ocrIndexedWords: IndexedWord[] = [];
  private ocrCssSpaceWidth = 8;
  private wordSelection: WordSelectionRange | null = null;
  private isWordTextSyncPaused = false;
  private activeWordHandle: WordHandleId | null = null;
  private wordDragStartPoint: Point = { x: 0, y: 0 };
  private wordDragAnchorIndex: number | null = null;
  private wordDragHasMoved = false;
  private lastWordClickAt = 0;
  private lastWordClickIndex: number | null = null;
  private wordRenderFrameId: number | null = null;
  private lastThumbnailUpdateMs = 0;
  private ocrReadjustTimer: number | null = null;
  private animFrameId: number | null = null;
  private activeOcrSessionId = 0;
  private activeQrSessionId = 0;
  private activeQrIdleId: number | null = null;
  private activeQrTimeoutId: number | null = null;
  private qrCopyFeedbackTimer: number | null = null;
  private detectedQrText = '';
  private qrIsSafeHttpUrl = false;
  private scheduledCloseTimer: number | null = null;

  private panelMode: PanelMode = 'idle';
  private isOcrRunning = false;
  private isLowQualityOcr = false;
  private isCodeDetected = false;
  private isCodeDiffVisible = false;
  private defaultAiDestination: AiDestinationId = DEFAULT_AI_DESTINATION;

  private rawOcrText = '';
  private latestCleanResult: CleanMixedResult | null = null;
  private detectedLanguage = 'unknown';
  private detectedError: DetectErrorResult = {
    isError: false,
    kind: null,
    headline: null,
  };

  private selectionState: SelectionState = this.createEmptySelection();

  private createEmptySelection(): SelectionState {
    return {
      active: false,
      cssBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
      physicalBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  public isOpen(): boolean {
    return this.host !== null && this.host.isConnected;
  }

  /**
   * FR-CAP-2: Creates Shadow DOM isolated fullscreen overlay showing the frozen tab capture.
   */
  public open(dataUrl: string): void {
    if (this.isOpen()) {
      this.close();
    }

    const host = document.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = overlayCss;
    shadow.appendChild(styleEl);

    const root = document.createElement('div');
    root.id = 'overlay-root';
    this.applyStyleVariables(root);
    root.innerHTML = `
      <img id="capture-image" alt="Frozen Tab Capture" draggable="false" />
      <div id="dimmed-layer"></div>
      <canvas id="selection-canvas"></canvas>
      <div id="selection-rect" class="hidden" aria-label="Adjustable selection rectangle">
        <div class="ds-handle" data-handle="nw"></div>
        <div class="ds-handle" data-handle="n"></div>
        <div class="ds-handle" data-handle="ne"></div>
        <div class="ds-handle" data-handle="e"></div>
        <div class="ds-handle" data-handle="se"></div>
        <div class="ds-handle" data-handle="s"></div>
        <div class="ds-handle" data-handle="sw"></div>
        <div class="ds-handle" data-handle="w"></div>
      </div>
      <canvas id="word-selection-canvas"></canvas>
      <div id="word-floating-toolbar" class="word-floating-toolbar hidden" role="toolbar" aria-label="Word selection actions">
        <button id="word-tb-copy" class="word-tb-btn primary" type="button">Copy</button>
        <button id="word-tb-chatgpt" class="word-tb-btn" type="button">Ask ChatGPT</button>
        <button id="word-tb-claude" class="word-tb-btn" type="button">Ask Claude</button>
        <button id="word-tb-google" class="word-tb-btn" type="button">Search Google</button>
        <button id="word-tb-select-all" class="word-tb-btn" type="button">Select all</button>
      </div>
      <div id="status-hint">
        <span class="badge-dot"></span>
        <span>DrawSearch · Frozen page</span>
        <span class="badge-keys">Draw to select · Drag handles to adjust · Hold <kbd>Shift</kbd> for rect · <kbd>Esc</kbd> to cancel</span>
      </div>
      <div id="result-panel" class="hidden image-mode" role="region" aria-label="Selection Actions">
        <div id="panel-header" class="panel-header">
          <div class="header-left">
            <canvas id="crop-preview-canvas" width="168" height="112" title="Selection preview"></canvas>
            <div class="status-group">
              <div id="ocr-status-text" class="status-text">Selection ready</div>
              <div id="ocr-timing-text" class="timing-text"></div>
              <div id="classifier-hint" class="classifier-hint hidden"></div>
              <div id="small-selection-hint" class="small-selection-hint hidden"></div>
              <div id="ocr-low-conf-hint" class="ocr-low-conf-hint hidden" role="status">
                <span>Not sure about this text.</span>
                <button id="try-read-with-ai-btn" class="action-btn recommended try-read-with-ai-btn" type="button">Try Read with AI</button>
              </div>
            </div>
          </div>
          <div class="header-actions">
            <button id="back-to-image-btn" class="link-btn back-link-btn hidden" type="button">Back to image</button>
            <button id="panel-collapse-btn" class="panel-collapse-btn" type="button" aria-expanded="true" aria-label="Collapse panel" title="Collapse panel">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
                <line x1="3" y1="8" x2="13" y2="8"></line>
              </svg>
            </button>
          </div>
        </div>
        <div id="paste-notice" class="paste-notice hidden" role="status">
          <span id="paste-notice-text"></span>
          <button id="turn-on-auto-attach-btn" class="link-btn auto-attach-link hidden" type="button">Turn on auto-attach</button>
        </div>
        <div id="qr-banner" class="qr-banner hidden" role="region" aria-label="QR code detected">
          <div class="qr-banner-top">
            <span class="qr-badge">QR code</span>
            <div class="qr-actions">
              <button id="qr-copy-btn" class="qr-btn" type="button">Copy</button>
              <button id="qr-open-btn" class="qr-btn qr-open-btn hidden" type="button">Open</button>
            </div>
          </div>
          <div id="qr-text" class="qr-text"></div>
        </div>
        <div id="code-controls-row" class="code-controls-row hidden">
          <div class="code-meta-left">
            <span id="code-badge" class="code-badge hidden">Code detected</span>
            <span id="code-conf-badge" class="code-conf-badge hidden"></span>
            <span id="code-changes-count" class="code-changes-count"></span>
          </div>
          <div class="code-meta-right">
            <label class="cleanup-toggle-label">
              <input id="cleanup-toggle" type="checkbox" />
              <span>Clean up code</span>
            </label>
            <button id="show-diff-btn" class="link-btn hidden" type="button">Show diff</button>
            <button id="show-original-btn" class="link-btn hidden" type="button">Show original</button>
          </div>
        </div>
        <div id="code-diff-view" class="code-diff-view hidden" role="region" aria-label="Original vs cleaned code differences"></div>
        <div id="bracket-warning" class="bracket-warning hidden"></div>
        <div class="panel-body">
          <textarea
            id="extracted-text-area"
            class="ocr-textarea hidden"
            placeholder="Reading text..."
            spellcheck="false"
            rows="4"
          ></textarea>
          <input
            id="question-input"
            class="question-input"
            type="text"
            placeholder="Optional question (Enter → Ask Claude)..."
            autocomplete="off"
          />
        </div>
        <div class="action-bar" role="toolbar" aria-label="Selection actions">
          <button id="select-text-btn" class="action-btn primary" type="button">Select text</button>
          <button id="copy-image-btn" class="action-btn" type="button" title="Copy image (Ctrl+C)">
            <span id="copy-image-btn-text">Copy image</span>
          </button>
          <button id="copy-btn" class="action-btn primary hidden" type="button" title="Copy text (Enter or Ctrl+C)">
            <span id="copy-btn-text">Copy text</span>
          </button>
          <button id="copy-raw-btn" class="action-btn hidden" type="button" title="Copy original unedited OCR text">
            <span id="copy-raw-btn-text">Copy raw</span>
          </button>
          <button id="chatgpt-btn" class="action-btn" type="button" data-dest="chatgpt">Ask ChatGPT</button>
          <button id="claude-btn" class="action-btn" type="button" data-dest="claude">Ask Claude</button>
          <button id="google-btn" class="action-btn" type="button" data-dest="google">Search Google</button>
          <button id="read-with-ai-btn" class="action-btn" type="button" title="Copy image and ask your default AI to transcribe all text">Read with AI</button>
          <button id="explain-error-btn" class="action-btn explain-highlight hidden" type="button">Explain error</button>
          <button id="copy-markdown-btn" class="action-btn hidden" type="button" title="Copy as fenced Markdown code block">
            <span id="copy-markdown-btn-text">Copy Markdown</span>
          </button>
        </div>
        <div class="disclosure-line">
          <span id="disclosure-prefix">Copies selection PNG to clipboard and opens </span><strong id="disclosure-destination">Claude</strong><span id="disclosure-suffix"> only when you click.</span>
        </div>
        <div class="panel-footer">
          <span id="footer-hint" class="footer-hint"><kbd>Ctrl+C</kbd> copy image · <kbd>Enter</kbd> in question asks Claude · <kbd>Esc</kbd> close</span>
        </div>
      </div>
    `;
    shadow.appendChild(root);

    this.host = host;
    this.shadow = shadow;
    this.overlayRoot = root;
    this.captureImage = shadow.getElementById(
      'capture-image',
    ) as HTMLImageElement | null;
    this.dimmedLayer = shadow.getElementById(
      'dimmed-layer',
    ) as HTMLDivElement | null;
    this.selectionCanvas = shadow.getElementById(
      'selection-canvas',
    ) as HTMLCanvasElement | null;
    this.ctx = this.selectionCanvas?.getContext('2d') ?? null;
    this.wordSelectionCanvas = shadow.getElementById(
      'word-selection-canvas',
    ) as HTMLCanvasElement | null;
    this.wordCtx = this.wordSelectionCanvas?.getContext('2d') ?? null;
    this.wordFloatingToolbar = shadow.getElementById(
      'word-floating-toolbar',
    ) as HTMLDivElement | null;
    this.wordTbCopyBtn = shadow.getElementById(
      'word-tb-copy',
    ) as HTMLButtonElement | null;
    this.wordTbChatgptBtn = shadow.getElementById(
      'word-tb-chatgpt',
    ) as HTMLButtonElement | null;
    this.wordTbClaudeBtn = shadow.getElementById(
      'word-tb-claude',
    ) as HTMLButtonElement | null;
    this.wordTbGoogleBtn = shadow.getElementById(
      'word-tb-google',
    ) as HTMLButtonElement | null;
    this.wordTbSelectAllBtn = shadow.getElementById(
      'word-tb-select-all',
    ) as HTMLButtonElement | null;
    this.selectionRectEl = shadow.getElementById(
      'selection-rect',
    ) as HTMLDivElement | null;
    this.headGlowSprite = this.createHeadGlowSprite();

    this.resultPanel = shadow.getElementById(
      'result-panel',
    ) as HTMLDivElement | null;
    this.panelHeaderEl = shadow.getElementById(
      'panel-header',
    ) as HTMLDivElement | null;
    this.panelCollapseBtn = shadow.getElementById(
      'panel-collapse-btn',
    ) as HTMLButtonElement | null;
    this.cropPreviewCanvas = shadow.getElementById(
      'crop-preview-canvas',
    ) as HTMLCanvasElement | null;
    this.ocrStatusText = shadow.getElementById(
      'ocr-status-text',
    ) as HTMLDivElement | null;
    this.ocrTimingText = shadow.getElementById(
      'ocr-timing-text',
    ) as HTMLDivElement | null;
    this.classifierHintEl = shadow.getElementById(
      'classifier-hint',
    ) as HTMLDivElement | null;
    this.smallSelectionHintEl = shadow.getElementById(
      'small-selection-hint',
    ) as HTMLDivElement | null;
    this.lowConfHintEl = shadow.getElementById(
      'ocr-low-conf-hint',
    ) as HTMLDivElement | null;
    this.tryReadWithAiBtn = shadow.getElementById(
      'try-read-with-ai-btn',
    ) as HTMLButtonElement | null;
    this.backToImageBtn = shadow.getElementById(
      'back-to-image-btn',
    ) as HTMLButtonElement | null;
    this.pasteNoticeEl = shadow.getElementById(
      'paste-notice',
    ) as HTMLDivElement | null;
    this.pasteNoticeTextEl = shadow.getElementById(
      'paste-notice-text',
    ) as HTMLSpanElement | null;
    this.turnOnAutoAttachBtn = shadow.getElementById(
      'turn-on-auto-attach-btn',
    ) as HTMLButtonElement | null;
    this.qrBannerEl = shadow.getElementById(
      'qr-banner',
    ) as HTMLDivElement | null;
    this.qrTextEl = shadow.getElementById(
      'qr-text',
    ) as HTMLDivElement | null;
    this.qrCopyBtn = shadow.getElementById(
      'qr-copy-btn',
    ) as HTMLButtonElement | null;
    this.qrOpenBtn = shadow.getElementById(
      'qr-open-btn',
    ) as HTMLButtonElement | null;
    this.codeControlsRow = shadow.getElementById(
      'code-controls-row',
    ) as HTMLDivElement | null;
    this.codeBadgeEl = shadow.getElementById(
      'code-badge',
    ) as HTMLSpanElement | null;
    this.codeConfBadgeEl = shadow.getElementById(
      'code-conf-badge',
    ) as HTMLSpanElement | null;
    this.codeChangesEl = shadow.getElementById(
      'code-changes-count',
    ) as HTMLSpanElement | null;
    this.cleanupToggle = shadow.getElementById(
      'cleanup-toggle',
    ) as HTMLInputElement | null;
    this.showDiffBtn = shadow.getElementById(
      'show-diff-btn',
    ) as HTMLButtonElement | null;
    this.showOriginalBtn = shadow.getElementById(
      'show-original-btn',
    ) as HTMLButtonElement | null;
    this.codeDiffViewEl = shadow.getElementById(
      'code-diff-view',
    ) as HTMLDivElement | null;
    this.bracketWarningEl = shadow.getElementById(
      'bracket-warning',
    ) as HTMLDivElement | null;
    this.extractedTextArea = shadow.getElementById(
      'extracted-text-area',
    ) as HTMLTextAreaElement | null;
    this.questionInput = shadow.getElementById(
      'question-input',
    ) as HTMLInputElement | null;
    this.selectTextBtn = shadow.getElementById(
      'select-text-btn',
    ) as HTMLButtonElement | null;
    this.copyImageBtn = shadow.getElementById(
      'copy-image-btn',
    ) as HTMLButtonElement | null;
    this.copyImageBtnText = shadow.getElementById(
      'copy-image-btn-text',
    ) as HTMLSpanElement | null;
    this.readWithAiBtn = shadow.getElementById(
      'read-with-ai-btn',
    ) as HTMLButtonElement | null;
    this.copyBtn = shadow.getElementById(
      'copy-btn',
    ) as HTMLButtonElement | null;
    this.copyBtnText = shadow.getElementById(
      'copy-btn-text',
    ) as HTMLSpanElement | null;
    this.copyRawBtn = shadow.getElementById(
      'copy-raw-btn',
    ) as HTMLButtonElement | null;
    this.copyRawBtnText = shadow.getElementById(
      'copy-raw-btn-text',
    ) as HTMLSpanElement | null;
    this.copyMarkdownBtn = shadow.getElementById(
      'copy-markdown-btn',
    ) as HTMLButtonElement | null;
    this.copyMarkdownBtnText = shadow.getElementById(
      'copy-markdown-btn-text',
    ) as HTMLSpanElement | null;
    this.explainErrorBtn = shadow.getElementById(
      'explain-error-btn',
    ) as HTMLButtonElement | null;
    this.chatgptBtn = shadow.getElementById(
      'chatgpt-btn',
    ) as HTMLButtonElement | null;
    this.claudeBtn = shadow.getElementById(
      'claude-btn',
    ) as HTMLButtonElement | null;
    this.googleBtn = shadow.getElementById(
      'google-btn',
    ) as HTMLButtonElement | null;
    this.disclosurePrefixEl = shadow.getElementById(
      'disclosure-prefix',
    ) as HTMLSpanElement | null;
    this.disclosureDestinationEl = shadow.getElementById(
      'disclosure-destination',
    );
    this.disclosureSuffixEl = shadow.getElementById(
      'disclosure-suffix',
    ) as HTMLSpanElement | null;
    this.footerHintEl = shadow.getElementById(
      'footer-hint',
    ) as HTMLSpanElement | null;

    if (this.captureImage) {
      this.captureImage.src = dataUrl;
    }

    document.documentElement.appendChild(host);

    this.resizeCanvas();
    this.bindEvents();
    this.updateDefaultAiLabels();
    void this.refreshDefaultAiDestination();
  }

  private applyStyleVariables(root: HTMLElement): void {
    root.style.setProperty('--ds-rect-radius', `${RECT_CORNER_RADIUS_PX}px`);
    root.style.setProperty(
      '--ds-rect-border-width',
      `${RECT_BORDER_WIDTH_PX}px`,
    );
    root.style.setProperty('--ds-rect-border-color', RECT_BORDER_COLOR);
    root.style.setProperty('--ds-glow-blue', RECT_OUTER_GLOW_BLUE);
    root.style.setProperty(
      '--ds-glow-blue-blur',
      `${RECT_OUTER_GLOW_BLUE_BLUR_PX}px`,
    );
    root.style.setProperty('--ds-glow-lav', RECT_OUTER_GLOW_LAVENDER);
    root.style.setProperty(
      '--ds-glow-lav-blur',
      `${RECT_OUTER_GLOW_LAVENDER_BLUR_PX}px`,
    );
    root.style.setProperty('--ds-inner-glow', RECT_INNER_GLOW);
    root.style.setProperty(
      '--ds-inner-glow-blur',
      `${RECT_INNER_GLOW_BLUR_PX}px`,
    );
    root.style.setProperty('--ds-dim-opacity', String(OUTSIDE_DIM_OPACITY));
    root.style.setProperty('--ds-reveal-ms', `${RECT_REVEAL_DURATION_MS}ms`);
    root.style.setProperty('--ds-handle-size', `${HANDLE_VISUAL_SIZE_PX}px`);
    root.style.setProperty('--ds-handle-hit', `${HANDLE_HIT_SIZE_PX}px`);
    root.style.setProperty('--ds-rec-bg', CLASSIFIER_RECOMMENDED_BG);
    root.style.setProperty('--ds-rec-border', CLASSIFIER_RECOMMENDED_BORDER);
    root.style.setProperty('--ds-rec-glow', CLASSIFIER_RECOMMENDED_GLOW);
    root.style.setProperty(
      '--ds-panel-collapsed-width',
      `${PANEL_COLLAPSED_WIDTH_PX}px`,
    );
  }

  private createHeadGlowSprite(): HTMLCanvasElement | null {
    const r = STROKE_HEAD_GLOW_RADIUS_PX;
    const size = r * 2;
    const sprite = document.createElement('canvas');
    sprite.width = size;
    sprite.height = size;
    const sCtx = sprite.getContext('2d');
    if (!sCtx) {
      return null;
    }

    const grad = sCtx.createRadialGradient(r, r, 0, r, r, r);
    grad.addColorStop(0, `rgba(255, 255, 255, ${STROKE_HEAD_GLOW_ALPHA})`);
    grad.addColorStop(
      0.38,
      `rgba(${STROKE_HEAD_GLOW_COLOR_RGB.r}, ${STROKE_HEAD_GLOW_COLOR_RGB.g}, ${STROKE_HEAD_GLOW_COLOR_RGB.b}, ${(STROKE_HEAD_GLOW_ALPHA * 0.68).toFixed(3)})`,
    );
    grad.addColorStop(
      0.72,
      `rgba(${STROKE_TAIL_COLOR_RGB.r}, ${STROKE_TAIL_COLOR_RGB.g}, ${STROKE_TAIL_COLOR_RGB.b}, ${(STROKE_HEAD_GLOW_ALPHA * 0.22).toFixed(3)})`,
    );
    grad.addColorStop(
      1,
      `rgba(${STROKE_TAIL_COLOR_RGB.r}, ${STROKE_TAIL_COLOR_RGB.g}, ${STROKE_TAIL_COLOR_RGB.b}, 0)`,
    );

    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, size, size);
    return sprite;
  }

  private async refreshDefaultAiDestination(): Promise<void> {
    const dest = await loadDefaultAiDestination();
    if (!this.isOpen()) {
      return;
    }
    this.defaultAiDestination = dest;
    this.updateDefaultAiLabels();
  }

  private updateDefaultAiLabels(): void {
    const defaultLabel = getDestinationLabel(this.defaultAiDestination);
    if (this.questionInput) {
      this.questionInput.placeholder = `Optional question (Enter → Ask ${defaultLabel})...`;
    }
    this.setDisclosureDestination(this.defaultAiDestination);
    this.updateFooterHint();
  }

  private updateFooterHint(): void {
    if (!this.footerHintEl) {
      return;
    }
    const defaultLabel = getDestinationLabel(this.defaultAiDestination);
    if (this.panelMode === 'text') {
      this.footerHintEl.innerHTML = `<kbd>Enter</kbd> / <kbd>Ctrl+C</kbd> copy text · <kbd>Enter</kbd> in question asks ${defaultLabel} · <kbd>Esc</kbd> close`;
    } else {
      this.footerHintEl.innerHTML = `<kbd>Ctrl+C</kbd> copy image · <kbd>Enter</kbd> in question asks ${defaultLabel} · <kbd>Esc</kbd> close`;
    }
  }

  private clearReadjustOcrTimer(): void {
    if (this.ocrReadjustTimer !== null) {
      window.clearTimeout(this.ocrReadjustTimer);
      this.ocrReadjustTimer = null;
    }
  }

  private clearScheduledClose(): void {
    if (this.scheduledCloseTimer !== null) {
      window.clearTimeout(this.scheduledCloseTimer);
      this.scheduledCloseTimer = null;
    }
  }

  private scheduleClose(delayMs: number): void {
    this.clearScheduledClose();
    this.scheduledCloseTimer = window.setTimeout(() => {
      this.scheduledCloseTimer = null;
      this.close();
    }, delayMs);
  }

  /**
   * FR-ACT-6, FR-CAP-4, NFR-PR-1: Closes overlay, removes event listeners, and discards capture from RAM.
   */
  public close(): void {
    this.activeOcrSessionId++;
    this.clearScheduledClose();
    this.clearReadjustOcrTimer();

    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.wordRenderFrameId !== null) {
      cancelAnimationFrame(this.wordRenderFrameId);
      this.wordRenderFrameId = null;
    }

    if (this.activePointerId !== null) {
      try {
        this.overlayRoot?.releasePointerCapture(this.activePointerId);
      } catch {
        // Ignore if capture was not held by overlayRoot
      }
      try {
        this.panelHeaderEl?.releasePointerCapture(this.activePointerId);
      } catch {
        // Ignore if capture was not held by panelHeaderEl
      }
    }

    this.unbindEvents();
    this.clearSelection();
    this.isShiftMode = false;

    if (this.captureImage) {
      this.captureImage.src = '';
      this.captureImage.removeAttribute('src');
    }

    if (this.selectionCanvas) {
      this.selectionCanvas.width = 0;
      this.selectionCanvas.height = 0;
    }
    if (this.wordSelectionCanvas) {
      this.wordSelectionCanvas.width = 0;
      this.wordSelectionCanvas.height = 0;
    }
    if (this.headGlowSprite) {
      this.headGlowSprite.width = 0;
      this.headGlowSprite.height = 0;
      this.headGlowSprite = null;
    }
    if (this.cropPreviewCanvas) {
      this.cropPreviewCanvas.width = 0;
      this.cropPreviewCanvas.height = 0;
    }

    if (this.host) {
      this.host.remove();
      this.host = null;
    }

    this.shadow = null;
    this.overlayRoot = null;
    this.captureImage = null;
    this.dimmedLayer = null;
    this.selectionCanvas = null;
    this.ctx = null;
    this.wordSelectionCanvas = null;
    this.wordCtx = null;
    this.wordFloatingToolbar = null;
    this.wordTbCopyBtn = null;
    this.wordTbChatgptBtn = null;
    this.wordTbClaudeBtn = null;
    this.wordTbGoogleBtn = null;
    this.wordTbSelectAllBtn = null;
    this.selectionRectEl = null;
    this.resultPanel = null;
    this.panelHeaderEl = null;
    this.panelCollapseBtn = null;
    this.cropPreviewCanvas = null;
    this.ocrStatusText = null;
    this.ocrTimingText = null;
    this.classifierHintEl = null;
    this.smallSelectionHintEl = null;
    this.lowConfHintEl = null;
    this.tryReadWithAiBtn = null;
    this.backToImageBtn = null;
    this.pasteNoticeEl = null;
    this.pasteNoticeTextEl = null;
    this.turnOnAutoAttachBtn = null;
    this.qrBannerEl = null;
    this.qrTextEl = null;
    this.qrCopyBtn = null;
    this.qrOpenBtn = null;
    this.codeControlsRow = null;
    this.codeBadgeEl = null;
    this.codeChangesEl = null;
    this.cleanupToggle = null;
    this.showOriginalBtn = null;
    this.bracketWarningEl = null;
    this.extractedTextArea = null;
    this.questionInput = null;
    this.selectTextBtn = null;
    this.copyImageBtn = null;
    this.copyImageBtnText = null;
    this.readWithAiBtn = null;
    this.copyBtn = null;
    this.copyBtnText = null;
    this.copyMarkdownBtn = null;
    this.copyMarkdownBtnText = null;
    this.explainErrorBtn = null;
    this.chatgptBtn = null;
    this.claudeBtn = null;
    this.googleBtn = null;
    this.disclosurePrefixEl = null;
    this.disclosureDestinationEl = null;
    this.disclosureSuffixEl = null;
    this.footerHintEl = null;
    this.interactionMode = 'idle';
    this.adjustHandle = null;
    this.activePointerId = null;
    this.currentPoints = [];
  }

  private getImageScaleRatios(): { scaleX: number; scaleY: number } {
    const dpr = window.devicePixelRatio || 1;
    if (!this.captureImage || !this.selectionCanvas) {
      return { scaleX: dpr, scaleY: dpr };
    }

    const rect = this.selectionCanvas.getBoundingClientRect();
    const natW = this.captureImage.naturalWidth;
    const natH = this.captureImage.naturalHeight;

    if (natW > 0 && natH > 0 && rect.width > 0 && rect.height > 0) {
      return {
        scaleX: natW / rect.width,
        scaleY: natH / rect.height,
      };
    }

    return { scaleX: dpr, scaleY: dpr };
  }

  private getViewportSize(): { width: number; height: number } {
    if (!this.selectionCanvas) {
      return { width: window.innerWidth, height: window.innerHeight };
    }
    const rect = this.selectionCanvas.getBoundingClientRect();
    return {
      width: rect.width || window.innerWidth,
      height: rect.height || window.innerHeight,
    };
  }

  private getCanvasPoint(e: PointerEvent): Point {
    if (!this.selectionCanvas) {
      return { x: e.clientX, y: e.clientY };
    }
    const rect = this.selectionCanvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  private resizeCanvas = (): void => {
    if (!this.selectionCanvas || !this.ctx) {
      return;
    }
    const { width: cssWidth, height: cssHeight } = this.getViewportSize();
    const dpr = window.devicePixelRatio || 1;

    this.selectionCanvas.width = Math.round(cssWidth * dpr);
    this.selectionCanvas.height = Math.round(cssHeight * dpr);
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.scale(dpr, dpr);

    if (this.wordSelectionCanvas && this.wordCtx) {
      this.wordSelectionCanvas.width = Math.round(cssWidth * dpr);
      this.wordSelectionCanvas.height = Math.round(cssHeight * dpr);
      this.wordCtx.setTransform(1, 0, 0, 1, 0, 0);
      this.wordCtx.scale(dpr, dpr);
    }

    if (this.selectionState.active) {
      const clamped = moveRect(
        this.selectionState.cssBoundingBox,
        0,
        0,
        { width: cssWidth, height: cssHeight },
      );
      this.syncPhysicalFromCss(clamped);
      this.renderFinalSelection(false);
      this.positionResultPanel(this.selectionState.cssBoundingBox, 'window-resize');
      if (this.panelMode === 'text' && this.ocrPhysicalWords.length > 0) {
        this.rebuildCssWordsFromPhysical();
        this.renderWordSelectionNow();
      }
    }
  };

  private isWordSelectionActive(): boolean {
    return (
      this.panelMode === 'text' &&
      !this.isOcrRunning &&
      this.ocrIndexedWords.length > 0
    );
  }

  private clearWordSelectionState(): void {
    if (this.wordRenderFrameId !== null) {
      cancelAnimationFrame(this.wordRenderFrameId);
      this.wordRenderFrameId = null;
    }
    this.ocrPhysicalWords = [];
    this.ocrIndexedWords = [];
    this.ocrCssSpaceWidth = 8;
    this.wordSelection = null;
    this.isWordTextSyncPaused = false;
    this.activeWordHandle = null;
    this.wordDragAnchorIndex = null;
    this.wordDragHasMoved = false;
    this.lastWordClickAt = 0;
    this.lastWordClickIndex = null;

    if (this.wordCtx && this.wordSelectionCanvas) {
      const { width, height } = this.getViewportSize();
      this.wordCtx.clearRect(0, 0, width, height);
    }
    this.wordFloatingToolbar?.classList.add('hidden');
    if (this.wordTbCopyBtn) {
      this.wordTbCopyBtn.classList.remove('copied');
      this.wordTbCopyBtn.textContent = 'Copy';
    }
    this.selectionRectEl?.classList.remove('locked');
  }

  private rebuildCssWordsFromPhysical(): void {
    if (this.ocrPhysicalWords.length === 0) {
      this.ocrIndexedWords = [];
      this.ocrCssSpaceWidth = 8;
      return;
    }
    const { scaleX, scaleY } = this.getImageScaleRatios();
    const cssWords: OcrWord[] = this.ocrPhysicalWords.map((w) => ({
      text: w.text,
      confidence: w.confidence,
      bbox: {
        x0: w.bbox.x0 / scaleX,
        y0: w.bbox.y0 / scaleY,
        x1: w.bbox.x1 / scaleX,
        y1: w.bbox.y1 / scaleY,
      },
    }));
    this.ocrIndexedWords = orderWordsInReadingOrder(cssWords);
    this.ocrCssSpaceWidth = estimateMonospaceCharWidth(cssWords);
  }

  private requestWordSelectionRender(): void {
    if (this.wordRenderFrameId !== null) {
      return;
    }
    this.wordRenderFrameId = requestAnimationFrame(() => {
      this.wordRenderFrameId = null;
      this.renderWordSelectionNow();
    });
  }

  private renderWordSelectionNow(): void {
    if (!this.wordCtx || !this.wordSelectionCanvas) {
      return;
    }

    const { width: viewportWidth, height: viewportHeight } =
      this.getViewportSize();
    const ctx = this.wordCtx;
    ctx.clearRect(0, 0, viewportWidth, viewportHeight);

    const active = this.isWordSelectionActive();
    this.selectionRectEl?.classList.toggle('locked', active);

    if (!active) {
      this.wordFloatingToolbar?.classList.add('hidden');
      return;
    }

    const words = this.ocrIndexedWords;
    const sel = this.wordSelection;
    const selStart = sel ? sel.start : -1;
    const selEnd = sel ? sel.end : -1;
    const r = WORD_HIGHLIGHT_CORNER_RADIUS_PX;

    ctx.save();

    // 1. Batch unselected words (faint outline)
    let hasUnselected = false;
    ctx.beginPath();
    for (let i = 0; i < words.length; i++) {
      if (i >= selStart && i <= selEnd) continue;
      const b = words[i].bbox;
      const w = Math.max(1, b.x1 - b.x0);
      const h = Math.max(1, b.y1 - b.y0);
      ctx.roundRect(b.x0, b.y0, w, h, r);
      hasUnselected = true;
    }
    if (hasUnselected) {
      ctx.fillStyle = WORD_UNSELECTED_FILL_COLOR;
      ctx.fill();
      ctx.strokeStyle = WORD_UNSELECTED_STROKE_COLOR;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 2. Batch selected line runs (continuous soft light-blue bar per visual line)
    const selectedRects = computeSelectedLineHighlightRects(words, sel);
    if (selectedRects.length > 0) {
      ctx.beginPath();
      for (const b of selectedRects) {
        const w = Math.max(1, b.x1 - b.x0);
        const h = Math.max(1, b.y1 - b.y0);
        ctx.roundRect(b.x0, b.y0, w, h, r);
      }
      ctx.fillStyle = WORD_SELECTED_FILL_COLOR;
      ctx.fill();
      ctx.strokeStyle = WORD_SELECTED_STROKE_COLOR;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // 3. Batch low-confidence dotted underlines
    let hasLowConf = false;
    ctx.beginPath();
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      if (!w.lowConfidence) continue;
      const y = w.bbox.y1 + 1;
      ctx.moveTo(w.bbox.x0, y);
      ctx.lineTo(w.bbox.x1, y);
      hasLowConf = true;
    }
    if (hasLowConf) {
      ctx.setLineDash([...WORD_LOW_CONFIDENCE_DASH_PATTERN]);
      ctx.strokeStyle = WORD_LOW_CONFIDENCE_UNDERLINE_COLOR;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 4. Draw start & end circular white selection handles with soft glow
    const handles = getWordHandlePositions(words, sel, WORD_HANDLE_OFFSET_Y_PX);
    if (handles) {
      ctx.shadowColor = WORD_HANDLE_GLOW_COLOR;
      ctx.shadowBlur = WORD_HANDLE_GLOW_BLUR_PX;
      ctx.fillStyle = WORD_HANDLE_FILL_COLOR;
      ctx.strokeStyle = WORD_HANDLE_STROKE_COLOR;
      ctx.lineWidth = 1.5;

      for (const hp of [handles.start, handles.end]) {
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, WORD_HANDLE_RADIUS_PX, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    ctx.restore();
    this.positionWordFloatingToolbar(viewportWidth, viewportHeight);
  }

  private getWordSelectionBoundingBox(): BoundingBox {
    if (
      !this.wordSelection ||
      this.ocrIndexedWords.length === 0 ||
      this.wordSelection.end < this.wordSelection.start
    ) {
      return this.selectionState.cssBoundingBox;
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const end = Math.min(this.ocrIndexedWords.length - 1, this.wordSelection.end);
    for (let i = Math.max(0, this.wordSelection.start); i <= end; i++) {
      const b = this.ocrIndexedWords[i].bbox;
      if (b.x0 < minX) minX = b.x0;
      if (b.y0 < minY) minY = b.y0;
      if (b.x1 > maxX) maxX = b.x1;
      if (b.y1 > maxY) maxY = b.y1;
    }

    if (!Number.isFinite(minX)) {
      return this.selectionState.cssBoundingBox;
    }
    return {
      x: minX,
      y: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  private positionWordFloatingToolbar(
    viewportWidth: number,
    viewportHeight: number,
  ): void {
    const tb = this.wordFloatingToolbar;
    if (!tb || !this.isWordSelectionActive()) {
      tb?.classList.add('hidden');
      return;
    }

    tb.classList.remove('hidden');
    const tbWidth = tb.offsetWidth || 360;
    const tbHeight = tb.offsetHeight || 34;
    const anchorBox = this.getWordSelectionBoundingBox();
    const pos = computeFloatingToolbarPosition(
      anchorBox,
      tbWidth,
      tbHeight,
      viewportWidth,
      viewportHeight,
    );
    tb.style.left = `${pos.x}px`;
    tb.style.top = `${pos.y}px`;
  }

  private applyWordSelectionChange(
    nextSelection: WordSelectionRange | null,
    syncText = true,
  ): void {
    this.wordSelection = nextSelection;
    if (syncText) {
      this.isWordTextSyncPaused = false;
    }
    this.syncPanelWithWordSelection();
    this.requestWordSelectionRender();
  }

  private syncPanelWithWordSelection(): void {
    if (!this.extractedTextArea || this.ocrIndexedWords.length === 0) {
      return;
    }

    const selected = selectedText(
      this.ocrIndexedWords,
      this.wordSelection,
      this.ocrCssSpaceWidth,
    );
    this.rawOcrText = selected;

    if (!this.isWordTextSyncPaused) {
      if (selected.length > 0) {
        const mixed = cleanMixedText(selected);
        const hasCode = mixed.codeBlockCount > 0;
        this.isCodeDetected = hasCode;
        this.detectedLanguage = mixed.language;
        this.latestCleanResult = hasCode ? mixed : null;

        if (this.cleanupToggle) {
          this.cleanupToggle.checked = hasCode;
        }

        this.extractedTextArea.value = hasCode ? mixed.cleaned : selected;
      } else {
        this.isCodeDetected = false;
        this.detectedLanguage = 'unknown';
        this.latestCleanResult = null;
        if (this.cleanupToggle) {
          this.cleanupToggle.checked = false;
        }
        this.extractedTextArea.value = '';
      }

      this.refreshErrorIndicator();
      this.applyPanelVisibility();
    }

    const hasSelectedText = (this.extractedTextArea.value.trim().length ?? 0) > 0;
    if (this.wordTbCopyBtn) {
      this.wordTbCopyBtn.disabled = !hasSelectedText;
      this.wordTbCopyBtn.classList.remove('copied');
      this.wordTbCopyBtn.textContent = 'Copy';
    }
    if (this.wordTbChatgptBtn) {
      this.wordTbChatgptBtn.disabled = !hasSelectedText;
    }
    if (this.wordTbClaudeBtn) {
      this.wordTbClaudeBtn.disabled = !hasSelectedText;
    }
    if (this.wordTbGoogleBtn) {
      this.wordTbGoogleBtn.disabled = !hasSelectedText;
    }

    if (this.ocrStatusText && !this.isOcrRunning) {
      if (this.isLowQualityOcr) {
        this.ocrStatusText.textContent = 'Text not reliable';
      } else {
        const selectedCount =
          this.wordSelection && this.wordSelection.end >= this.wordSelection.start
            ? this.wordSelection.end - this.wordSelection.start + 1
            : 0;
        const total = this.ocrIndexedWords.length;
        this.ocrStatusText.textContent =
          selectedCount === total
            ? `Found ${total} word${total === 1 ? '' : 's'}`
            : `Selected ${selectedCount} of ${total} words`;
      }
    }
  }

  private selectAllWords = (): void => {
    if (this.ocrIndexedWords.length === 0) {
      return;
    }
    this.applyWordSelectionChange(selectAll(this.ocrIndexedWords.length), true);
  };

  private resetOcrState(): void {
    this.activeOcrSessionId++;
    this.isOcrRunning = false;
    this.isLowQualityOcr = false;
    this.clearWordSelectionState();
    this.copyBtn?.classList.add('primary');
    this.isCodeDetected = false;
    this.isCodeDiffVisible = false;
    this.rawOcrText = '';
    this.latestCleanResult = null;
    this.detectedLanguage = 'unknown';
    this.detectedError = { isError: false, kind: null, headline: null };

    if (this.extractedTextArea) {
      this.extractedTextArea.value = '';
      this.extractedTextArea.disabled = false;
    }
    if (this.cleanupToggle) {
      this.cleanupToggle.checked = false;
    }
    if (this.codeControlsRow) {
      this.codeControlsRow.classList.add('hidden');
    }
    if (this.codeConfBadgeEl) {
      this.codeConfBadgeEl.classList.add('hidden');
      this.codeConfBadgeEl.classList.remove('warn');
      this.codeConfBadgeEl.textContent = '';
    }
    if (this.showDiffBtn) {
      this.showDiffBtn.classList.add('hidden');
      this.showDiffBtn.textContent = 'Show diff';
    }
    if (this.codeDiffViewEl) {
      this.codeDiffViewEl.classList.add('hidden');
      this.codeDiffViewEl.replaceChildren();
    }
    if (this.copyRawBtn && this.copyRawBtnText) {
      this.copyRawBtn.classList.add('hidden');
      this.copyRawBtn.classList.remove('copied');
      this.copyRawBtnText.textContent = 'Copy raw';
    }
    if (this.copyBtn && this.copyBtnText) {
      this.copyBtn.classList.remove('copied');
      this.copyBtnText.textContent = 'Copy text';
    }
    if (this.bracketWarningEl) {
      this.bracketWarningEl.classList.add('hidden');
    }
    if (this.lowConfHintEl) {
      this.lowConfHintEl.classList.add('hidden');
    }
  }

  private clearQrDetection(): void {
    this.activeQrSessionId++;
    if (this.activeQrIdleId !== null && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(this.activeQrIdleId);
      this.activeQrIdleId = null;
    }
    if (this.activeQrTimeoutId !== null) {
      window.clearTimeout(this.activeQrTimeoutId);
      this.activeQrTimeoutId = null;
    }
    if (this.qrCopyFeedbackTimer !== null) {
      window.clearTimeout(this.qrCopyFeedbackTimer);
      this.qrCopyFeedbackTimer = null;
    }
    this.detectedQrText = '';
    this.qrIsSafeHttpUrl = false;
    if (this.qrBannerEl) {
      this.qrBannerEl.classList.add('hidden');
    }
    if (this.qrTextEl) {
      this.qrTextEl.textContent = '';
    }
    if (this.qrCopyBtn) {
      this.qrCopyBtn.textContent = 'Copy';
    }
    if (this.qrOpenBtn) {
      this.qrOpenBtn.classList.add('hidden');
    }
  }

  private clearClassifierHint(): void {
    if (this.classifierHintEl) {
      this.classifierHintEl.textContent = '';
      this.classifierHintEl.classList.add('hidden');
    }
    if (this.smallSelectionHintEl) {
      this.smallSelectionHintEl.textContent = '';
      this.smallSelectionHintEl.classList.add('hidden');
    }
    this.selectTextBtn?.classList.remove('recommended');
    this.selectTextBtn?.classList.add('primary');
    this.chatgptBtn?.classList.remove('recommended');
    this.claudeBtn?.classList.remove('recommended');
  }

  private clearSelection(): void {
    this.clearScheduledClose();
    this.clearReadjustOcrTimer();
    this.clearQrDetection();
    this.clearClassifierHint();
    this.panelMode = 'idle';
    this.panelManualPosition = null;
    this.isPanelCollapsed = false;
    this.updatePanelCollapseUi();
    this.selectionState = this.createEmptySelection();
    this.resetOcrState();

    if (this.ctx && this.selectionCanvas) {
      const { width, height } = this.getViewportSize();
      this.ctx.clearRect(0, 0, width, height);
    }
    if (this.cropPreviewCanvas) {
      const previewCtx = this.cropPreviewCanvas.getContext('2d');
      previewCtx?.clearRect(
        0,
        0,
        this.cropPreviewCanvas.width,
        this.cropPreviewCanvas.height,
      );
    }
    if (this.selectionRectEl) {
      this.selectionRectEl.classList.add('hidden');
      this.selectionRectEl.classList.remove('reveal', 'moving');
    }
    if (this.dimmedLayer) {
      this.dimmedLayer.classList.remove('hidden');
    }
    if (this.overlayRoot) {
      this.overlayRoot.style.cursor = 'crosshair';
    }

    if (this.resultPanel) {
      this.resultPanel.classList.add('hidden');
      this.resultPanel.classList.remove('dragging', 'collapsed');
    }
    if (this.pasteNoticeEl) {
      this.pasteNoticeEl.classList.add('hidden');
    }
    if (this.pasteNoticeTextEl) {
      this.pasteNoticeTextEl.textContent = '';
    }
    if (this.turnOnAutoAttachBtn) {
      this.turnOnAutoAttachBtn.classList.add('hidden');
    }
    if (this.questionInput) {
      this.questionInput.value = '';
    }
    this.applyPanelVisibility();
    this.setDisclosureDestination(this.defaultAiDestination);
  }

  private renderActiveStroke(): void {
    if (!this.ctx || !this.selectionCanvas || this.currentPoints.length === 0) {
      return;
    }

    const { width, height } = this.getViewportSize();
    this.ctx.clearRect(0, 0, width, height);

    // Subtle thin live dashed bounding box so the selection stays unobtrusive
    if (this.currentPoints.length >= 2) {
      const liveResolved = resolveSelectionRect(
        this.currentPoints,
        width,
        height,
      );
      const previewBox =
        liveResolved.status === 'too_small'
          ? boundingRect(this.currentPoints, width, height)
          : liveResolved.rect;

      if (previewBox.width >= 2 || previewBox.height >= 2) {
        this.ctx.save();
        this.ctx.setLineDash([...LIVE_BBOX_DASH_PATTERN]);
        this.ctx.strokeStyle = LIVE_BBOX_STROKE_COLOR;
        this.ctx.lineWidth = LIVE_BBOX_LINE_WIDTH_PX;
        this.ctx.strokeRect(
          previewBox.x,
          previewBox.y,
          previewBox.width,
          previewBox.height,
        );
        this.ctx.restore();
      }
    }

    this.ctx.save();
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';

    if (this.isShiftMode && this.currentPoints.length >= 2) {
      const start = this.currentPoints[0];
      const end = this.currentPoints[this.currentPoints.length - 1];
      this.ctx.strokeStyle = `rgba(${STROKE_TAIL_COLOR_RGB.r}, ${STROKE_TAIL_COLOR_RGB.g}, ${STROKE_TAIL_COLOR_RGB.b}, 0.85)`;
      this.ctx.lineWidth = STROKE_TAIL_WIDTH_PX + 2;
      this.ctx.strokeRect(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.abs(end.x - start.x),
        Math.abs(end.y - start.y),
      );
    } else if (this.currentPoints.length === 1) {
      const p0 = this.currentPoints[0];
      const style = computeStrokeSegmentStyle(0, 1);
      this.ctx.fillStyle = style.color;
      this.ctx.beginPath();
      this.ctx.arc(p0.x, p0.y, style.width / 2, 0, Math.PI * 2);
      this.ctx.fill();
    } else {
      const pts = this.currentPoints;
      const totalSegments = pts.length - 1;
      const headStart = Math.max(0, totalSegments - STROKE_HEAD_FADE_POINTS);

      // Batch all tail segments behind the head taper into one draw call (60 fps fast path)
      if (headStart > 0) {
        this.ctx.strokeStyle = `rgba(${STROKE_TAIL_COLOR_RGB.r}, ${STROKE_TAIL_COLOR_RGB.g}, ${STROKE_TAIL_COLOR_RGB.b}, ${STROKE_TAIL_ALPHA})`;
        this.ctx.lineWidth = STROKE_TAIL_WIDTH_PX;
        this.ctx.beginPath();
        this.ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i <= headStart; i++) {
          this.ctx.lineTo(pts[i].x, pts[i].y);
        }
        this.ctx.stroke();
      }

      // Draw only the last ~STROKE_HEAD_FADE_POINTS segments with smooth width/brightness taper
      for (let i = headStart; i < totalSegments; i++) {
        const segStyle = computeStrokeSegmentStyle(i, totalSegments);
        this.ctx.strokeStyle = segStyle.color;
        this.ctx.lineWidth = segStyle.width;
        this.ctx.beginPath();
        this.ctx.moveTo(pts[i].x, pts[i].y);
        this.ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
        this.ctx.stroke();
      }
    }

    // Blit cached radial glow sprite once at the moving pointer tip (avoids per-segment shadowBlur)
    const tip = this.currentPoints[this.currentPoints.length - 1];
    if (this.headGlowSprite && tip) {
      const r = STROKE_HEAD_GLOW_RADIUS_PX;
      this.ctx.drawImage(this.headGlowSprite, tip.x - r, tip.y - r, r * 2, r * 2);
    }

    this.ctx.restore();
  }

  private requestActiveStrokeRender(): void {
    if (this.animFrameId !== null) {
      return;
    }
    this.animFrameId = requestAnimationFrame(() => {
      this.animFrameId = null;
      this.renderActiveStroke();
    });
  }

  /**
   * Renders the adjustable DOM selection rectangle inside Shadow DOM with rounded
   * corners, multi-layer outer/inner glow, 8 handles, and outside dimmed spread.
   */
  private renderFinalSelection(playReveal = false): void {
    if (!this.selectionRectEl || !this.selectionState.active) {
      return;
    }

    const box = this.selectionState.cssBoundingBox;
    if (box.width <= 0 || box.height <= 0) {
      return;
    }

    if (this.ctx && this.selectionCanvas) {
      const { width, height } = this.getViewportSize();
      this.ctx.clearRect(0, 0, width, height);
    }

    if (this.dimmedLayer) {
      this.dimmedLayer.classList.add('hidden');
    }

    this.selectionRectEl.style.left = `${Math.round(box.x)}px`;
    this.selectionRectEl.style.top = `${Math.round(box.y)}px`;
    this.selectionRectEl.style.width = `${Math.round(box.width)}px`;
    this.selectionRectEl.style.height = `${Math.round(box.height)}px`;

    if (playReveal) {
      this.selectionRectEl.classList.remove('reveal');
      // Force reflow only on initial selection appearance so 150ms reveal replays cleanly
      void this.selectionRectEl.offsetWidth;
      this.selectionRectEl.classList.add('reveal');
    }

    this.selectionRectEl.classList.remove('hidden');
  }

  /**
   * Draws the plain cropped selection rectangle to a target canvas without polygon masking.
   */
  private drawPlainRectangleToCanvas(targetCanvas: HTMLCanvasElement): boolean {
    if (!this.captureImage || this.captureImage.naturalWidth <= 0) {
      return false;
    }

    const { physicalBoundingBox } = this.selectionState;
    if (physicalBoundingBox.width <= 0 || physicalBoundingBox.height <= 0) {
      return false;
    }

    const pCtx = targetCanvas.getContext('2d');
    if (!pCtx) {
      return false;
    }

    const targetW = targetCanvas.width;
    const targetH = targetCanvas.height;
    pCtx.clearRect(0, 0, targetW, targetH);

    const scale = Math.min(
      targetW / physicalBoundingBox.width,
      targetH / physicalBoundingBox.height,
    );
    const destW = Math.max(1, physicalBoundingBox.width * scale);
    const destH = Math.max(1, physicalBoundingBox.height * scale);
    const destX = (targetW - destW) / 2;
    const destY = (targetH - destH) / 2;

    pCtx.drawImage(
      this.captureImage,
      physicalBoundingBox.x,
      physicalBoundingBox.y,
      physicalBoundingBox.width,
      physicalBoundingBox.height,
      destX,
      destY,
      destW,
      destH,
    );
    return true;
  }

  private renderCropThumbnail(): void {
    if (!this.cropPreviewCanvas) {
      return;
    }
    this.drawPlainRectangleToCanvas(this.cropPreviewCanvas);
  }

  private getPanelSizeForPlacement(): { width: number; height: number } {
    const viewport = this.getViewportSize();
    if (this.isPanelCollapsed) {
      return {
        width: this.resultPanel?.offsetWidth || PANEL_COLLAPSED_WIDTH_PX,
        height: this.resultPanel?.offsetHeight || 48,
      };
    }

    if (
      this.panelManualPosition &&
      this.resultPanel &&
      !this.resultPanel.classList.contains('hidden') &&
      this.resultPanel.offsetWidth > 0 &&
      this.resultPanel.offsetHeight > 0
    ) {
      return {
        width: this.resultPanel.offsetWidth,
        height: this.resultPanel.offsetHeight,
      };
    }

    return {
      width:
        this.panelMode === 'image'
          ? Math.min(380, viewport.width - 24)
          : Math.min(440, viewport.width - 24),
      height: this.panelMode === 'image' ? 240 : 380,
    };
  }

  private applyPanelCoordinates(pos: Point): void {
    if (!this.resultPanel) {
      return;
    }
    this.resultPanel.style.left = `${Math.round(pos.x)}px`;
    this.resultPanel.style.top = `${Math.round(pos.y)}px`;
  }

  private positionResultPanel(
    cssBox: BoundingBox,
    eventType: PanelPlacementEvent = 'mode-switch',
  ): void {
    if (!this.resultPanel) {
      return;
    }

    const decision = decidePanelPlacement(
      this.panelManualPosition !== null,
      eventType,
    );
    if (decision.clearManualPosition) {
      this.panelManualPosition = null;
    }

    const viewport = this.getViewportSize();
    const panelSize = this.getPanelSizeForPlacement();

    if (decision.strategy === 'keep-manual' && this.panelManualPosition) {
      const clamped = clampPanelPosition(
        this.panelManualPosition,
        panelSize,
        viewport,
        PANEL_MIN_VISIBLE_HEADER_PX,
      );
      this.panelManualPosition = clamped;
      this.applyPanelCoordinates(clamped);
      return;
    }

    const autoPos = placeAutomatically(cssBox, panelSize, viewport);
    this.applyPanelCoordinates(autoPos);
  }

  private updatePanelCollapseUi(): void {
    if (this.resultPanel) {
      this.resultPanel.classList.toggle('collapsed', this.isPanelCollapsed);
    }
    if (this.panelCollapseBtn) {
      this.panelCollapseBtn.setAttribute(
        'aria-expanded',
        String(!this.isPanelCollapsed),
      );
      const label = this.isPanelCollapsed ? 'Expand panel' : 'Collapse panel';
      this.panelCollapseBtn.setAttribute('aria-label', label);
      this.panelCollapseBtn.title = label;
      this.panelCollapseBtn.innerHTML = this.isPanelCollapsed
        ? `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="3" y1="8" x2="13" y2="8"></line><line x1="8" y1="3" x2="8" y2="13"></line></svg>`
        : `<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="3" y1="8" x2="13" y2="8"></line></svg>`;
    }
  }

  private onPanelCollapseClick = (): void => {
    this.isPanelCollapsed = !this.isPanelCollapsed;
    this.updatePanelCollapseUi();
    if (this.selectionState.active) {
      this.positionResultPanel(
        this.selectionState.cssBoundingBox,
        'toggle-collapse',
      );
    }
  };

  private showPasteNotice(message: string, showAutoAttachLink: boolean): void {
    if (!this.pasteNoticeEl) {
      return;
    }
    if (this.pasteNoticeTextEl) {
      this.pasteNoticeTextEl.textContent = message;
    }
    if (this.turnOnAutoAttachBtn) {
      this.turnOnAutoAttachBtn.classList.toggle('hidden', !showAutoAttachLink);
    }
    this.pasteNoticeEl.classList.remove('hidden');
  }

  private hidePasteNotice(): void {
    if (!this.pasteNoticeEl) {
      return;
    }
    if (this.pasteNoticeTextEl) {
      this.pasteNoticeTextEl.textContent = '';
    }
    if (this.turnOnAutoAttachBtn) {
      this.turnOnAutoAttachBtn.classList.add('hidden');
    }
    this.pasteNoticeEl.classList.add('hidden');
  }

  private refreshErrorIndicator(): void {
    const activeText = this.extractedTextArea?.value ?? '';
    this.detectedError = detectError(activeText);

    if (this.explainErrorBtn) {
      this.explainErrorBtn.title = this.detectedError.kind
        ? `Explain ${this.detectedError.kind}`
        : 'Explain error';
    }
  }

  private updateCodeUiControls(): void {
    if (!this.codeControlsRow || !this.cleanupToggle) {
      return;
    }

    if (!this.rawOcrText.trim() || this.panelMode !== 'text' || this.isOcrRunning) {
      this.codeControlsRow.classList.add('hidden');
      this.codeConfBadgeEl?.classList.add('hidden');
      this.showDiffBtn?.classList.add('hidden');
      this.codeDiffViewEl?.classList.add('hidden');
      this.copyRawBtn?.classList.add('hidden');
      this.bracketWarningEl?.classList.add('hidden');
      return;
    }

    this.codeControlsRow.classList.remove('hidden');

    if (this.codeBadgeEl) {
      const langs = this.latestCleanResult?.languages ?? [];
      const blockCount = this.latestCleanResult?.codeBlockCount ?? 0;
      if (this.isCodeDetected && blockCount > 1) {
        const langSummary = langs.length > 0 ? `: ${langs.join(', ')}` : '';
        this.codeBadgeEl.textContent = `${blockCount} code blocks${langSummary}`;
        this.codeBadgeEl.classList.remove('hidden');
      } else if (this.isCodeDetected && this.detectedLanguage !== 'unknown') {
        this.codeBadgeEl.textContent = `Code detected: ${this.detectedLanguage}`;
        this.codeBadgeEl.classList.remove('hidden');
      } else {
        this.codeBadgeEl.classList.add('hidden');
      }
    }

    const selectedWords =
      this.wordSelection && this.wordSelection.end >= this.wordSelection.start
        ? this.ocrIndexedWords.slice(
            this.wordSelection.start,
            this.wordSelection.end + 1,
          )
        : this.ocrIndexedWords;
    const confSummary = analyzeOcrConfidence(selectedWords, 60);

    if (this.codeConfBadgeEl) {
      if (
        (this.isCodeDetected || confSummary.uncertainWords.length > 0) &&
        selectedWords.length > 0
      ) {
        this.codeConfBadgeEl.classList.remove('hidden');
        if (confSummary.uncertainWords.length > 0) {
          this.codeConfBadgeEl.classList.add('warn');
          const lineLabels = confSummary.uncertainLines
            .slice(0, 3)
            .map((l) => `L${l}`)
            .join(', ');
          const extraLines = confSummary.uncertainLines.length > 3 ? '…' : '';
          this.codeConfBadgeEl.textContent = `Check ${lineLabels}${extraLines} (${confSummary.meanConfidence}%)`;
          const preview = confSummary.uncertainWords
            .slice(0, 6)
            .map((w) => `L${w.line} "${w.text}" (${w.confidence}%)`)
            .join(', ');
          this.codeConfBadgeEl.title = `Uncertain OCR tokens: ${preview}`;
        } else {
          this.codeConfBadgeEl.classList.remove('warn');
          this.codeConfBadgeEl.textContent = `Conf ${confSummary.meanConfidence}%`;
          this.codeConfBadgeEl.title = `Mean OCR confidence ${confSummary.meanConfidence}%`;
        }
      } else {
        this.codeConfBadgeEl.classList.add('hidden');
        this.codeConfBadgeEl.classList.remove('warn');
      }
    }

    const isCleanedActive = this.cleanupToggle.checked;
    const changeCount = this.latestCleanResult?.changes.length ?? 0;
    const lineDiffs = this.latestCleanResult?.lineDiffs ?? [];

    if (this.codeChangesEl) {
      if (isCleanedActive && changeCount > 0) {
        this.codeChangesEl.textContent = `${changeCount} fix${changeCount === 1 ? '' : 'es'}`;
      } else if (isCleanedActive && this.isCodeDetected) {
        this.codeChangesEl.textContent = '0 fixes';
      } else {
        this.codeChangesEl.textContent = '';
      }
    }

    if (this.showDiffBtn) {
      if (isCleanedActive && lineDiffs.length > 0) {
        this.showDiffBtn.classList.remove('hidden');
        this.showDiffBtn.textContent = this.isCodeDiffVisible
          ? 'Hide diff'
          : 'Show diff';
      } else {
        this.showDiffBtn.classList.add('hidden');
        this.isCodeDiffVisible = false;
      }
    }

    if (this.codeDiffViewEl) {
      if (this.isCodeDiffVisible && isCleanedActive && lineDiffs.length > 0) {
        this.renderCodeDiffView(lineDiffs);
        this.codeDiffViewEl.classList.remove('hidden');
      } else {
        this.codeDiffViewEl.classList.add('hidden');
        this.codeDiffViewEl.replaceChildren();
      }
    }

    if (this.showOriginalBtn) {
      if (isCleanedActive && this.extractedTextArea?.value !== this.rawOcrText) {
        this.showOriginalBtn.classList.remove('hidden');
      } else {
        this.showOriginalBtn.classList.add('hidden');
      }
    }

    if (this.copyBtn && this.copyBtnText && !this.copyBtn.classList.contains('copied')) {
      this.copyBtnText.textContent =
        this.isCodeDetected && isCleanedActive && changeCount > 0
          ? 'Copy cleaned'
          : 'Copy text';
    }

    if (this.copyRawBtn) {
      const showRawBtn = this.isCodeDetected && this.rawOcrText.trim().length > 0;
      this.copyRawBtn.classList.toggle('hidden', !showRawBtn);
      this.copyRawBtn.disabled = !showRawBtn;
    }

    if (this.bracketWarningEl) {
      const warnings = this.latestCleanResult?.warnings ?? [];
      if (this.isCodeDetected && warnings.length > 0) {
        this.bracketWarningEl.textContent = `Unbalanced brackets/quotes: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ''}`;
        this.bracketWarningEl.classList.remove('hidden');
      } else {
        this.bracketWarningEl.classList.add('hidden');
      }
    }
  }

  private applyPanelVisibility = (): void => {
    const hasText = (this.extractedTextArea?.value.trim().length ?? 0) > 0;
    const hasQuestion = (this.questionInput?.value.trim().length ?? 0) > 0;

    const vis = getPanelVisibility({
      mode: this.panelMode,
      selectionActive: this.selectionState.active,
      isCode: this.isCodeDetected,
      isError: this.detectedError.isError,
      isOcrRunning: this.isOcrRunning,
      hasText,
      hasQuestion,
    });

    if (this.resultPanel) {
      this.resultPanel.classList.toggle('hidden', !vis.showPanel);
      this.resultPanel.classList.toggle('image-mode', this.panelMode === 'image');
      this.resultPanel.classList.toggle('text-mode', this.panelMode === 'text');
    }

    this.extractedTextArea?.classList.toggle('hidden', !vis.showTextArea);
    this.selectTextBtn?.classList.toggle('hidden', !vis.showSelectTextBtn);
    this.copyImageBtn?.classList.toggle('hidden', !vis.showCopyImageBtn);
    this.readWithAiBtn?.classList.toggle('hidden', !vis.showReadWithAiBtn);
    this.copyBtn?.classList.toggle('hidden', !vis.showCopyTextBtn);
    this.copyMarkdownBtn?.classList.toggle('hidden', !vis.showCopyMarkdownBtn);
    this.explainErrorBtn?.classList.toggle('hidden', !vis.showExplainErrorBtn);
    this.backToImageBtn?.classList.toggle('hidden', !vis.showBackToImageBtn);

    if (this.selectTextBtn) {
      this.selectTextBtn.disabled = !vis.canSelectText;
    }
    if (this.copyImageBtn) {
      this.copyImageBtn.disabled = !vis.canCopyImage;
    }
    if (this.readWithAiBtn) {
      this.readWithAiBtn.disabled = !vis.canAskAi;
    }
    if (this.copyBtn) {
      this.copyBtn.disabled = !hasText || this.isOcrRunning;
    }
    if (this.copyMarkdownBtn) {
      this.copyMarkdownBtn.disabled = !hasText || this.isOcrRunning;
    }
    if (this.googleBtn) {
      this.googleBtn.disabled = !vis.canSearchGoogle;
    }
    if (this.claudeBtn) {
      this.claudeBtn.disabled = !vis.canAskAi;
    }
    if (this.chatgptBtn) {
      this.chatgptBtn.disabled = !vis.canAskAi;
    }

    this.updateCodeUiControls();
    this.updateFooterHint();
  };

  private applyDisclosureParts(parts: {
    prefix: string;
    destination: string;
    suffix: string;
  }): void {
    if (this.disclosurePrefixEl) {
      this.disclosurePrefixEl.textContent = parts.prefix;
    }
    if (this.disclosureDestinationEl) {
      this.disclosureDestinationEl.textContent = parts.destination;
    }
    if (this.disclosureSuffixEl) {
      this.disclosureSuffixEl.textContent = parts.suffix;
    }
  }

  private setDisclosureDestination(dest: ActionDestinationId): void {
    const label = getDestinationLabel(dest);
    this.applyDisclosureParts(buildDisclosureText(this.panelMode, label));
  }

  private setCopyImageDisclosure(): void {
    this.applyDisclosureParts(
      buildDisclosureText(this.panelMode, '', 'copy-image'),
    );
  }

  private extractRawCropRgba(): RgbaImage | null {
    if (!this.captureImage || !this.selectionState.active || this.captureImage.naturalWidth <= 0) {
      return null;
    }
    const { physicalBoundingBox } = this.selectionState;
    const cropWidth = Math.max(1, Math.round(physicalBoundingBox.width));
    const cropHeight = Math.max(1, Math.round(physicalBoundingBox.height));

    const canvas = document.createElement('canvas');
    canvas.width = cropWidth;
    canvas.height = cropHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      return null;
    }

    ctx.drawImage(
      this.captureImage,
      physicalBoundingBox.x,
      physicalBoundingBox.y,
      cropWidth,
      cropHeight,
      0,
      0,
      cropWidth,
      cropHeight,
    );
    const imgData = ctx.getImageData(0, 0, cropWidth, cropHeight);
    canvas.width = 0;
    canvas.height = 0;
    return {
      data: imgData.data,
      width: cropWidth,
      height: cropHeight,
    };
  }

  private encodeRgbaToPngDataUrl(image: RgbaImage): string {
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      canvas.width = 0;
      canvas.height = 0;
      throw new Error('Failed to create offscreen crop canvas context.');
    }
    const copy = new Uint8ClampedArray(image.data);
    ctx.putImageData(new ImageData(copy, image.width, image.height), 0, 0);
    const url = canvas.toDataURL('image/png');
    canvas.width = 0;
    canvas.height = 0;
    return url;
  }

  private applyClassifierUi(crop: RgbaImage): void {
    if (!shouldShowClassifierHint(this.panelMode)) {
      this.clearClassifierHint();
      return;
    }

    const result = classifySelection(crop);

    if (this.classifierHintEl) {
      this.classifierHintEl.textContent =
        result.kind === 'text'
          ? CLASSIFIER_HINT_TEXT
          : result.kind === 'photo'
            ? CLASSIFIER_HINT_IMAGE
            : CLASSIFIER_HINT_MIXED;
      this.classifierHintEl.classList.remove('hidden');
    }

    this.selectTextBtn?.classList.toggle('recommended', result.kind === 'text');
    this.selectTextBtn?.classList.toggle('primary', result.kind !== 'photo');
    this.chatgptBtn?.classList.toggle('recommended', result.kind === 'photo');
    this.claudeBtn?.classList.toggle('recommended', result.kind === 'photo');

    console.debug('[DrawSearch][classifier]', {
      kind: result.kind,
      edgeDensity: Math.round(result.edgeDensity * 1000) / 1000,
      smallComponents: result.smallComponentCount,
      colorVariety: Math.round(result.colorVariety * 1000) / 1000,
    });
  }

  private updateSmallSelectionHint(): void {
    if (!this.smallSelectionHintEl) {
      return;
    }
    const { width, height } = this.selectionState.cssBoundingBox;
    const isSmall =
      this.panelMode === 'image' &&
      this.selectionState.active &&
      width < SMALL_SELECTION_MIN_WIDTH_PX &&
      height < SMALL_SELECTION_MIN_HEIGHT_PX;
    if (isSmall) {
      this.smallSelectionHintEl.textContent = SMALL_SELECTION_HINT_TEXT;
      this.smallSelectionHintEl.classList.remove('hidden');
    } else {
      this.smallSelectionHintEl.textContent = '';
      this.smallSelectionHintEl.classList.add('hidden');
    }
  }

  private scheduleQrDetection(crop: RgbaImage): void {
    const sessionId = ++this.activeQrSessionId;
    const runScan = (): void => {
      this.activeQrIdleId = null;
      this.activeQrTimeoutId = null;
      if (
        sessionId !== this.activeQrSessionId ||
        !this.selectionState.active ||
        this.panelMode !== 'image'
      ) {
        return;
      }

      const result = detectQrInImage(crop);
      if (
        sessionId !== this.activeQrSessionId ||
        !this.selectionState.active ||
        this.panelMode !== 'image'
      ) {
        return;
      }

      if (!result.found) {
        return;
      }

      this.detectedQrText = result.text;
      this.qrIsSafeHttpUrl = result.isHttpUrl;
      if (this.qrTextEl) {
        this.qrTextEl.textContent = result.text;
      }
      if (this.qrCopyBtn) {
        this.qrCopyBtn.textContent = 'Copy';
      }
      if (this.qrOpenBtn) {
        this.qrOpenBtn.classList.toggle('hidden', !result.isHttpUrl);
      }
      this.qrBannerEl?.classList.remove('hidden');
      this.positionResultPanel(this.selectionState.cssBoundingBox, 'mode-switch');
    };

    if (typeof window.requestIdleCallback === 'function') {
      this.activeQrIdleId = window.requestIdleCallback(runScan, { timeout: 600 });
    } else {
      this.activeQrTimeoutId = window.setTimeout(runScan, 0);
    }
  }

  private enterImageMode(): void {
    if (!this.selectionState.active) {
      return;
    }

    this.clearScheduledClose();
    this.clearQrDetection();
    this.clearClassifierHint();
    this.resetOcrState();
    this.panelMode = 'image';
    this.hidePasteNotice();

    if (this.ocrStatusText) {
      this.ocrStatusText.textContent = 'Selection ready';
    }
    if (this.ocrTimingText) {
      const { physicalBoundingBox } = this.selectionState;
      this.ocrTimingText.textContent = `${Math.round(physicalBoundingBox.width)} × ${Math.round(physicalBoundingBox.height)} px`;
    }
    if (this.copyImageBtn && this.copyImageBtnText) {
      this.copyImageBtn.classList.remove('copied');
      this.copyImageBtnText.textContent = 'Copy image';
    }

    this.renderCropThumbnail();

    const rawCrop = this.extractRawCropRgba();
    if (rawCrop) {
      if (shouldShowClassifierHint(this.panelMode)) {
        this.applyClassifierUi(rawCrop);
      }
      this.scheduleQrDetection(rawCrop);
    }
    this.updateSmallSelectionHint();

    this.applyPanelVisibility();
    this.setDisclosureDestination(this.defaultAiDestination);
    this.positionResultPanel(this.selectionState.cssBoundingBox, 'mode-switch');
  }

  private returnToImageMode = (): void => {
    this.clearReadjustOcrTimer();
    this.enterImageMode();
  };

  private async executeOcrForSelection(
    options: { preserveExistingText?: boolean } = {},
  ): Promise<void> {
    if (
      !this.captureImage ||
      !this.resultPanel ||
      !this.extractedTextArea ||
      !this.selectionState.active ||
      this.captureImage.naturalWidth <= 0
    ) {
      return;
    }

    const preserveExistingText = Boolean(options.preserveExistingText);
    this.clearScheduledClose();
    this.clearReadjustOcrTimer();
    this.clearWordSelectionState();
    this.clearQrDetection();
    this.clearClassifierHint();
    this.hidePasteNotice();
    this.panelMode = 'text';
    this.isOcrRunning = true;

    const sessionId = ++this.activeOcrSessionId;
    const { cssBoundingBox, physicalBoundingBox } = this.selectionState;

    if (!preserveExistingText) {
      this.isCodeDetected = false;
      this.rawOcrText = '';
      this.latestCleanResult = null;
      this.detectedLanguage = 'unknown';
      this.detectedError = { isError: false, kind: null, headline: null };
      this.extractedTextArea.value = '';
      this.extractedTextArea.placeholder = 'Reading text...';
      this.extractedTextArea.disabled = true;
    } else {
      // Keep previous text visible while updated OCR runs
      this.extractedTextArea.disabled = false;
    }

    if (this.ocrStatusText) {
      this.ocrStatusText.textContent = preserveExistingText
        ? 'Updating text...'
        : 'Reading text...';
    }
    if (this.ocrTimingText) {
      this.ocrTimingText.textContent = '';
    }
    if (this.lowConfHintEl) {
      this.lowConfHintEl.classList.add('hidden');
    }

    if (this.copyBtn && this.copyBtnText) {
      this.copyBtn.classList.remove('copied');
      this.copyBtnText.textContent = 'Copy text';
    }
    if (this.copyMarkdownBtn && this.copyMarkdownBtnText) {
      this.copyMarkdownBtn.classList.remove('copied');
      this.copyMarkdownBtnText.textContent = 'Copy Markdown';
    }

    this.applyPanelVisibility();
    this.setDisclosureDestination(this.defaultAiDestination);
    this.positionResultPanel(
      cssBoundingBox,
      preserveExistingText ? 'ocr-rerun' : 'mode-switch',
    );

    try {
      const rawCrop = this.extractRawCropRgba();
      if (!rawCrop) {
        throw new Error('Failed to capture raw selection pixels for OCR.');
      }

      const ocrStartMs = performance.now();
      const pass1Cand = buildPrimaryOcrCandidate(rawCrop);

      const sendCandidate = async (
        cand: OcrCandidate,
      ): Promise<OcrMessageResponse> => {
        const cropDataUrl = this.encodeRgbaToPngDataUrl(cand.image);
        return chrome.runtime.sendMessage<
          ExtensionMessage,
          OcrMessageResponse
        >({
          target: 'background',
          type: 'DRAWSEARCH_OCR_REQUEST',
          cropDataUrl,
          psm: cand.psm,
          preserveInterwordSpaces: cand.preserveInterwordSpaces,
        });
      };

      const buildCandidatePreviewText = (
        words: OcrWord[],
        scale: number,
      ): string => {
        const scaledWords: OcrWord[] = words.map((w) => ({
          text: w.text,
          confidence: w.confidence,
          bbox: {
            x0: w.bbox.x0 / scale,
            y0: w.bbox.y0 / scale,
            x1: w.bbox.x1 / scale,
            y1: w.bbox.y1 / scale,
          },
        }));
        const ordered = orderWordsInReadingOrder(scaledWords);
        return ordered.length > 0
          ? selectedText(
              ordered,
              selectAll(ordered.length),
              estimateMonospaceCharWidth(scaledWords),
            )
          : '';
      };

      let bestCandidate: OcrCandidate | null = null;
      let bestResponse: Extract<OcrMessageResponse, { ok: true }> | null = null;
      let bestScore: OcrScoreResult | null = null;
      let pass1Gate: { totalWordCount: number; scoreResult: OcrScoreResult } | null = null;
      let lastFailure: OcrMessageResponse | null = null;

      const resp1 = await sendCandidate(pass1Cand);
      if (
        sessionId !== this.activeOcrSessionId ||
        !this.selectionState.active ||
        this.panelMode !== 'text'
      ) {
        return;
      }

      let needExtra = false;
      let pass1PreviewText = '';
      if (resp1 && resp1.ok) {
        const s1 = scoreOcrResult(resp1.words);
        pass1PreviewText = buildCandidatePreviewText(resp1.words, pass1Cand.scale);
        console.debug('[DrawSearch][ocr] pass 1:', {
          id: pass1Cand.id,
          psm: pass1Cand.psm,
          steps: pass1Cand.steps,
          scale: pass1Cand.scale,
          words: resp1.words.length,
          goodWords: s1.goodWordCount,
          garbage: s1.garbageCount,
          meanConf: s1.meanConfidence,
          score: s1.score,
          durationMs: resp1.durationMs,
        });

        bestCandidate = pass1Cand;
        bestResponse = resp1;
        bestScore = s1;
        pass1Gate = { totalWordCount: resp1.words.length, scoreResult: s1 };
        needExtra = ENABLE_EXTRA_OCR_PASSES && shouldRunExtraOcrPasses(s1);

        if (
          shouldRunAdaptiveCodePass(
            pass1Cand,
            resp1.words,
            s1,
            pass1PreviewText,
          ) &&
          performance.now() - ocrStartMs < OCR_TIME_BUDGET_MS
        ) {
          const codeCand = buildAdaptiveCodeCandidate(rawCrop);
          const codeResp = await sendCandidate(codeCand);
          if (
            sessionId !== this.activeOcrSessionId ||
            !this.selectionState.active ||
            this.panelMode !== 'text'
          ) {
            return;
          }
          if (codeResp && codeResp.ok) {
            const codePreviewText = buildCandidatePreviewText(
              codeResp.words,
              codeCand.scale,
            );
            const preferCode = shouldPreferAdaptiveCodeCandidate(
              { words: resp1.words, text: pass1PreviewText },
              { words: codeResp.words, text: codePreviewText },
            );
            const codeScore = scoreOcrResult(codeResp.words, { isCode: true });
            console.debug('[DrawSearch][ocr] adaptive code pass:', {
              id: codeCand.id,
              psm: codeCand.psm,
              scale: codeCand.scale,
              words: codeResp.words.length,
              codeScore: codeScore.score,
              meanConf: codeScore.meanConfidence,
              accepted: preferCode,
              durationMs: codeResp.durationMs,
            });
            if (preferCode) {
              bestCandidate = codeCand;
              bestResponse = codeResp;
              bestScore = codeScore;
            }
          }
        }
      } else {
        lastFailure = resp1 ?? null;
        needExtra = ENABLE_EXTRA_OCR_PASSES && !resp1?.initFailed;
      }

      if (needExtra) {
        const candidates = buildOcrCandidates(rawCrop).slice(0, OCR_MAX_PASSES);
        for (let i = 1; i < candidates.length; i++) {
          if (performance.now() - ocrStartMs >= OCR_TIME_BUDGET_MS) {
            console.debug(
              `[DrawSearch][ocr] 4s time budget reached before pass ${i + 1}, stopping`,
            );
            break;
          }

          const cand = candidates[i];
          const resp = await sendCandidate(cand);
          if (
            sessionId !== this.activeOcrSessionId ||
            !this.selectionState.active ||
            this.panelMode !== 'text'
          ) {
            return;
          }

          if (!resp || !resp.ok) {
            lastFailure = resp ?? null;
            if (resp?.initFailed) {
              break;
            }
            continue;
          }

          const sc = scoreOcrResult(resp.words);
          const accepted =
            !pass1Gate ||
            shouldAcceptExtraCandidate(pass1Gate, {
              totalWordCount: resp.words.length,
              scoreResult: sc,
            });
          console.debug(`[DrawSearch][ocr] pass ${i + 1}:`, {
            id: cand.id,
            psm: cand.psm,
            steps: cand.steps,
            scale: cand.scale,
            words: resp.words.length,
            goodWords: sc.goodWordCount,
            garbage: sc.garbageCount,
            meanConf: sc.meanConfidence,
            score: sc.score,
            accepted,
            durationMs: resp.durationMs,
          });

          if (accepted && (!bestResponse || !bestScore || sc.score > bestScore.score)) {
            bestCandidate = cand;
            bestResponse = resp;
            bestScore = sc;
          }
        }
      }

      this.isOcrRunning = false;

      if (!bestResponse || !bestCandidate || !bestScore) {
        const failure = lastFailure && !lastFailure.ok ? lastFailure : null;
        const reason = failure?.error || 'Unknown OCR failure';
        if (failure?.initFailed) {
          if (this.ocrStatusText) {
            this.ocrStatusText.textContent = 'OCR engine failed to start';
          }
          if (this.ocrTimingText) {
            this.ocrTimingText.textContent = reason;
          }
          this.extractedTextArea.placeholder = `OCR engine failed to start: ${reason}`;
        } else {
          if (this.ocrStatusText) {
            this.ocrStatusText.textContent = 'OCR error';
          }
          if (this.ocrTimingText) {
            this.ocrTimingText.textContent = reason;
          }
          this.extractedTextArea.placeholder = `OCR error: ${reason}`;
        }
        this.extractedTextArea.disabled = false;
        this.applyPanelVisibility();
        return;
      }

      const totalElapsedMs = Math.round(performance.now() - ocrStartMs);
      console.debug(
        `[DrawSearch][ocr] selected ${bestCandidate.id} (psm=${bestCandidate.psm}, score=${bestScore.score}, good=${bestScore.goodWordCount}, meanConf=${bestScore.meanConfidence}, total=${totalElapsedMs}ms)`,
      );

      const ocrScale = bestCandidate.scale;
      const { scaleX, scaleY } = this.getImageScaleRatios();
      const cssAllWords: OcrWord[] = bestResponse.words.map((w) => ({
        text: w.text,
        confidence: w.confidence,
        bbox: {
          x0: (physicalBoundingBox.x + w.bbox.x0 / ocrScale) / scaleX,
          y0: (physicalBoundingBox.y + w.bbox.y0 / ocrScale) / scaleY,
          x1: (physicalBoundingBox.x + w.bbox.x1 / ocrScale) / scaleX,
          y1: (physicalBoundingBox.y + w.bbox.y1 / ocrScale) / scaleY,
        },
      }));
      const indexedAllWords = orderWordsInReadingOrder(cssAllWords);
      const unfilteredText =
        indexedAllWords.length > 0
          ? selectedText(
              indexedAllWords,
              selectAll(indexedAllWords.length),
              estimateCharWidth(cssAllWords),
            )
          : '';
      const filterResult = filterReliableOcrWordsWithReport(bestResponse.words, {
        unfilteredText,
      });
      console.debug('[DrawSearch][ocr] filtered', {
        mode: filterResult.isCodeMode
          ? `code:${filterResult.codeLanguage}`
          : 'strict',
        removedCount: filterResult.removed.length,
        removed: filterResult.removed.slice(0, 40),
      });
      const reliableWords = filterResult.kept;
      const mappedWords: OcrWord[] = reliableWords.map((w) => ({
        text: w.text,
        confidence: w.confidence,
        bbox: {
          x0: physicalBoundingBox.x + w.bbox.x0 / ocrScale,
          y0: physicalBoundingBox.y + w.bbox.y0 / ocrScale,
          x1: physicalBoundingBox.x + w.bbox.x1 / ocrScale,
          y1: physicalBoundingBox.y + w.bbox.y1 / ocrScale,
        },
      }));

      this.ocrPhysicalWords = mappedWords;
      this.rebuildCssWordsFromPhysical();
      this.wordSelection = selectAll(this.ocrIndexedWords.length);
      this.isWordTextSyncPaused = false;

      const rawText =
        this.ocrIndexedWords.length > 0
          ? selectedText(
              this.ocrIndexedWords,
              this.wordSelection,
              this.ocrCssSpaceWidth,
            )
          : '';

      this.rawOcrText = rawText;
      this.extractedTextArea.disabled = false;

      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = `${totalElapsedMs}ms (${bestCandidate.id})`;
      }

      const survivingMeanConf = computeMeanWordConfidence(reliableWords);
      const rawWordCount = bestResponse.words.length;
      const garbageRatio =
        rawWordCount > 0
          ? Number((bestScore.garbageCount / rawWordCount).toFixed(3))
          : 0;
      const isLowQuality =
        isLowConfidenceOcrResult({
          goodWordCount: reliableWords.length,
          meanConfidence: survivingMeanConf,
        }) ||
        this.ocrIndexedWords.length === 0 ||
        rawText.length === 0;
      console.debug(
        `[DrawSearch][ocr] reliability lowQuality=${isLowQuality} goodWords=${reliableWords.length} scoreGood=${bestScore.goodWordCount} meanConf=${survivingMeanConf} rawMeanConf=${bestScore.meanConfidence} garbage=${bestScore.garbageCount}/${rawWordCount} garbageRatio=${garbageRatio}`,
      );
      this.isLowQualityOcr = isLowQuality;

      if (this.lowConfHintEl) {
        this.lowConfHintEl.classList.toggle('hidden', !isLowQuality);
      }
      if (this.copyBtn) {
        this.copyBtn.classList.toggle('primary', !isLowQuality);
      }

      if (rawText.length > 0) {
        const mixed = cleanMixedText(rawText);
        const hasCode = mixed.codeBlockCount > 0;
        this.isCodeDetected = hasCode;
        this.detectedLanguage = mixed.language;
        this.latestCleanResult = hasCode ? mixed : null;

        if (this.cleanupToggle) {
          this.cleanupToggle.checked = hasCode;
        }

        this.extractedTextArea.value = hasCode ? mixed.cleaned : rawText;

        this.refreshErrorIndicator();

        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = isLowQuality
            ? 'Text not reliable'
            : `Found ${this.ocrIndexedWords.length} word${this.ocrIndexedWords.length === 1 ? '' : 's'}`;
        }
        this.applyPanelVisibility();
        this.syncPanelWithWordSelection();
        this.renderWordSelectionNow();
        this.extractedTextArea.focus();
        this.extractedTextArea.select();
      } else {
        this.clearWordSelectionState();
        this.isCodeDetected = false;
        this.extractedTextArea.value = '';
        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = 'Text not reliable';
        }
        this.extractedTextArea.placeholder = 'No reliable text found';
        this.applyPanelVisibility();
      }
    } catch (err) {
      if (sessionId !== this.activeOcrSessionId || this.panelMode !== 'text') {
        return;
      }
      this.isOcrRunning = false;
      const message = err instanceof Error ? err.message : String(err);
      console.error('[DrawSearch] OCR request failed:', message);
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'OCR engine failed to start';
      }
      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = message;
      }
      this.extractedTextArea.disabled = false;
      this.extractedTextArea.placeholder = `OCR engine failed to start: ${message}`;
      this.applyPanelVisibility();
    }
  }

  private renderCodeDiffView(
    lineDiffs: Array<{ line: number; original: string; cleaned: string }>,
  ): void {
    if (!this.codeDiffViewEl) {
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const diff of lineDiffs.slice(0, 12)) {
      const entry = document.createElement('div');
      entry.className = 'code-diff-entry';

      const delEl = document.createElement('div');
      delEl.className = 'code-diff-del';
      delEl.textContent = `L${diff.line} - ${diff.original}`;

      const addEl = document.createElement('div');
      addEl.className = 'code-diff-add';
      addEl.textContent = `L${diff.line} + ${diff.cleaned}`;

      entry.appendChild(delEl);
      entry.appendChild(addEl);
      fragment.appendChild(entry);
    }
    this.codeDiffViewEl.replaceChildren(fragment);
  }

  private onShowDiffClick = (): void => {
    this.isCodeDiffVisible = !this.isCodeDiffVisible;
    this.updateCodeUiControls();
  };

  private onCleanupToggleChange = (): void => {
    if (!this.cleanupToggle || !this.extractedTextArea || !this.rawOcrText) {
      return;
    }

    if (this.cleanupToggle.checked) {
      this.latestCleanResult = cleanMixedText(this.rawOcrText, { forceCode: true });
      if (this.latestCleanResult.language !== 'unknown') {
        this.detectedLanguage = this.latestCleanResult.language;
      }
      this.extractedTextArea.value = this.latestCleanResult.cleaned;
    } else {
      this.isCodeDiffVisible = false;
      this.extractedTextArea.value = this.rawOcrText;
    }

    this.refreshErrorIndicator();
    this.applyPanelVisibility();
  };

  private onShowOriginalClick = (): void => {
    if (!this.cleanupToggle || !this.extractedTextArea) {
      return;
    }
    this.cleanupToggle.checked = false;
    this.isCodeDiffVisible = false;
    this.extractedTextArea.value = this.rawOcrText;
    this.refreshErrorIndicator();
    this.applyPanelVisibility();
  };

  private onTextAreaInput = (): void => {
    this.isWordTextSyncPaused = true;
    this.refreshErrorIndicator();
    this.applyPanelVisibility();
  };

  private async writePlainTextToClipboard(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', 'true');
      helper.style.position = 'fixed';
      helper.style.left = '-9999px';
      document.body.appendChild(helper);
      helper.select();
      try {
        return document.execCommand('copy');
      } finally {
        helper.remove();
      }
    }
  }

  private buildSelectionPngPayload(): {
    dataUrl: string;
    clipboardPromise: Promise<void>;
  } {
    const { physicalBoundingBox } = this.selectionState;
    if (
      !this.selectionState.active ||
      physicalBoundingBox.width <= 0 ||
      physicalBoundingBox.height <= 0
    ) {
      throw new Error('No active rectangle selection.');
    }

    const imgCanvas = document.createElement('canvas');
    imgCanvas.width = Math.max(1, Math.round(physicalBoundingBox.width));
    imgCanvas.height = Math.max(1, Math.round(physicalBoundingBox.height));

    if (!this.drawPlainRectangleToCanvas(imgCanvas)) {
      imgCanvas.width = 0;
      imgCanvas.height = 0;
      throw new Error('Failed to crop rectangle selection.');
    }

    const dataUrl = imgCanvas.toDataURL('image/png');
    const blobPromise = new Promise<Blob>((resolve, reject) => {
      imgCanvas.toBlob((blob) => {
        imgCanvas.width = 0;
        imgCanvas.height = 0;
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('Failed to encode selection rectangle as PNG.'));
        }
      }, 'image/png');
    });

    const clipboardPromise = navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blobPromise }),
    ]);

    return { dataUrl, clipboardPromise };
  }

  /**
   * FR-CPY-3: Synchronously starts writing the selected rectangle PNG to the clipboard.
   */
  private writeSelectionPngToClipboard(): Promise<void> {
    const { clipboardPromise } = this.buildSelectionPngPayload();
    return clipboardPromise;
  }

  /**
   * FR-CPY-3, FR-ACB-5: Copies the selection rectangle PNG to the local clipboard only.
   */
  private copySelectionImage = async (): Promise<void> => {
    if (!this.selectionState.active || this.panelMode !== 'image') {
      return;
    }

    try {
      await this.writeSelectionPngToClipboard();
      if (this.copyImageBtn && this.copyImageBtnText) {
        this.copyImageBtn.classList.add('copied');
        this.copyImageBtnText.textContent = 'Image copied';
      }
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'Image copied';
      }
      this.scheduleClose(1000);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'Copy image failed';
      }
      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = message;
      }
    }
  };

  private copyExtractedText = async (): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    if (!text) {
      return;
    }

    const copied = await this.writePlainTextToClipboard(text);
    if (copied) {
      if (this.copyBtn && this.copyBtnText) {
        this.copyBtn.classList.add('copied');
        this.copyBtnText.textContent = '✓ Copied!';
      }
      if (this.wordTbCopyBtn) {
        this.wordTbCopyBtn.classList.add('copied');
        this.wordTbCopyBtn.textContent = '✓ Copied!';
      }
      this.scheduleClose(320);
    }
  };

  private copyRawText = async (): Promise<void> => {
    const text = this.rawOcrText;
    if (!text) {
      return;
    }

    const copied = await this.writePlainTextToClipboard(text);
    if (copied && this.copyRawBtn && this.copyRawBtnText) {
      this.copyRawBtn.classList.add('copied');
      this.copyRawBtnText.textContent = '✓ Copied raw';
      this.scheduleClose(320);
    }
  };

  /**
   * FR-CPY-2, FR-ACB-5: Copies extracted code wrapped in a fenced Markdown block.
   */
  private copyAsMarkdown = async (): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    if (!text || !this.isCodeDetected) {
      return;
    }

    let markdown: string;
    if (
      this.cleanupToggle?.checked &&
      this.latestCleanResult &&
      this.latestCleanResult.codeBlockCount > 1 &&
      text === this.latestCleanResult.cleaned
    ) {
      markdown = formatMixedAsMarkdown(this.latestCleanResult);
    } else {
      const fenceLang =
        this.detectedLanguage && this.detectedLanguage !== 'unknown'
          ? this.detectedLanguage
          : '';
      markdown = `\`\`\`${fenceLang}\n${text}\n\`\`\``;
    }

    const copied = await this.writePlainTextToClipboard(markdown);
    if (copied && this.copyMarkdownBtn && this.copyMarkdownBtnText) {
      this.copyMarkdownBtn.classList.add('copied');
      this.copyMarkdownBtnText.textContent = '✓ Copied MD';
      this.scheduleClose(320);
    }
  };

  private async openDestinationTab(url: string): Promise<void> {
    const res = await chrome.runtime.sendMessage<
      ExtensionMessage,
      OpenTabResponse
    >({
      target: 'background',
      type: 'DRAWSEARCH_OPEN_TAB',
      url,
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'Failed to open destination tab');
    }
  }

  private handleImageDestinationClick = async (
    destinationId: ActionDestinationId,
    questionOverride?: string,
  ): Promise<void> => {
    if (!this.selectionState.active) {
      return;
    }

    const clickAtMs = Date.now();
    const questionText =
      questionOverride !== undefined
        ? questionOverride
        : (this.questionInput?.value ?? '');

    try {
      // Must copy PNG to clipboard synchronously inside click handler
      const { dataUrl, clipboardPromise } = this.buildSelectionPngPayload();
      await clipboardPromise;
      const clipboardMs = Date.now() - clickAtMs;

      console.log(
        `[DrawSearch][attach][t] clipboard write finished +${clipboardMs}ms`,
        { destination: destinationId },
      );

      const res = await chrome.runtime.sendMessage<
        ExtensionMessage,
        ImageDestinationResponse
      >({
        target: 'background',
        type: 'DRAWSEARCH_IMAGE_DESTINATION',
        destination: destinationId,
        question: questionText,
        dataUrl,
        clickAtMs,
        clipboardMs,
      });

      if (!res?.ok) {
        throw new Error(res?.error || 'Failed to open destination tab');
      }

      if (res.autoAttachAttempted) {
        this.showPasteNotice(
          `Opening ${getDestinationLabel(destinationId)} to attach image...`,
          false,
        );
        this.scheduleClose(1200);
      } else if (destinationId === 'google' || res.openExtensionUploadPage) {
        this.showPasteNotice(GOOGLE_IMAGE_PASTE_MESSAGE, false);
        this.scheduleClose(GOOGLE_IMAGE_CLOSE_DELAY_MS);
      } else {
        this.showPasteNotice(IMAGE_COPIED_PASTE_MESSAGE, true);
        this.scheduleClose(IMAGE_MODE_CLOSE_DELAY_MS);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = `Open ${getDestinationLabel(destinationId)} failed`;
      }
      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = message;
      }
    }
  };

  private onTurnOnAutoAttachClick = (): void => {
    this.clearScheduledClose();
    void chrome.runtime
      .sendMessage<ExtensionMessage, OpenTabResponse>({
        target: 'background',
        type: 'DRAWSEARCH_OPEN_OPTIONS',
      })
      .finally(() => {
        this.close();
      });
  };

  private handleSearchGoogleText = async (): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    const url = buildGoogleSearchUrl(text);
    if (!url) {
      return;
    }

    try {
      await this.openDestinationTab(url);
      this.close();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'Search failed';
      }
      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = message;
      }
    }
  };

  private async sendPromptToAiDestination(
    destinationId: AiDestinationId,
    text: string,
    question?: string,
  ): Promise<void> {
    const link = buildAiDestinationLink(destinationId, text, question);
    if (!link) {
      return;
    }

    await this.writePlainTextToClipboard(link.prompt);

    try {
      await this.openDestinationTab(link.url);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = `Open ${link.destinationLabel} failed`;
      }
      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = message;
      }
      return;
    }

    if (!link.usedPrefill) {
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'Prompt copied. Paste it with Ctrl+V.';
      }
      this.scheduleClose(900);
    } else {
      this.close();
    }
  }

  private handleAskAi = async (destinationId: AiDestinationId): Promise<void> => {
    if (this.panelMode === 'image') {
      await this.handleImageDestinationClick(destinationId);
      return;
    }

    const text = this.extractedTextArea?.value ?? '';
    const question = this.questionInput?.value ?? '';
    await this.sendPromptToAiDestination(destinationId, text, question);
  };

  private handleGoogleAction = async (): Promise<void> => {
    if (this.panelMode === 'image') {
      await this.handleImageDestinationClick('google');
      return;
    }
    await this.handleSearchGoogleText();
  };

  /**
   * FR-AI-6, FR-ACB-4: Builds Explain Error prompt and sends to user's default AI destination.
   */
  private handleExplainError = async (): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    if (!text.trim()) {
      return;
    }
    const langForPrompt =
      this.detectedLanguage !== 'unknown'
        ? this.detectedLanguage
        : this.detectedError.kind || 'unknown';
    const prompt = buildExplainErrorPrompt(text, langForPrompt);
    await this.sendPromptToAiDestination(this.defaultAiDestination, prompt);
  };

  private syncPhysicalFromCss(cssBoundingBox: BoundingBox): void {
    const { width: viewportWidth, height: viewportHeight } =
      this.getViewportSize();
    const { scaleX, scaleY } = this.getImageScaleRatios();
    const physicalWidth =
      this.captureImage?.naturalWidth || Math.round(viewportWidth * scaleX);
    const physicalHeight =
      this.captureImage?.naturalHeight || Math.round(viewportHeight * scaleY);

    const rawPhysical = cssToImageBoundingBox(cssBoundingBox, scaleX, scaleY);
    const physX = Math.max(0, Math.min(physicalWidth - 1, rawPhysical.x));
    const physY = Math.max(0, Math.min(physicalHeight - 1, rawPhysical.y));
    const physicalBoundingBox: BoundingBox = {
      x: physX,
      y: physY,
      width: Math.max(1, Math.min(physicalWidth - physX, rawPhysical.width)),
      height: Math.max(1, Math.min(physicalHeight - physY, rawPhysical.height)),
    };

    this.selectionState = {
      active: true,
      cssBoundingBox,
      physicalBoundingBox,
    };
  }

  private finalizeSelectionRect(cssBoundingBox: BoundingBox): void {
    if (cssBoundingBox.width < 1 || cssBoundingBox.height < 1) {
      this.clearSelection();
      return;
    }

    this.panelManualPosition = null;
    this.isPanelCollapsed = false;
    this.updatePanelCollapseUi();
    this.syncPhysicalFromCss(cssBoundingBox);
    this.renderFinalSelection(true);
    this.enterImageMode();
  }

  private applyAdjustedRect(
    nextCssBox: BoundingBox,
    isFinalRelease: boolean,
  ): void {
    this.syncPhysicalFromCss(nextCssBox);
    this.renderFinalSelection(false);
    this.positionResultPanel(nextCssBox, 'resize-selection');

    if (this.panelMode === 'image') {
      this.clearQrDetection();
      this.updateSmallSelectionHint();
      if (this.ocrTimingText) {
        const { physicalBoundingBox } = this.selectionState;
        this.ocrTimingText.textContent = `${Math.round(physicalBoundingBox.width)} × ${Math.round(physicalBoundingBox.height)} px`;
      }
      if (isFinalRelease) {
        const rawCrop = this.extractRawCropRgba();
        if (rawCrop) {
          if (shouldShowClassifierHint(this.panelMode)) {
            this.applyClassifierUi(rawCrop);
          }
          this.scheduleQrDetection(rawCrop);
        }
      }
    }

    const now = performance.now();
    if (
      isFinalRelease ||
      now - this.lastThumbnailUpdateMs >= LIVE_THUMBNAIL_THROTTLE_MS
    ) {
      this.lastThumbnailUpdateMs = now;
      this.renderCropThumbnail();
    }

    if (this.panelMode === 'text') {
      // Cancel any running OCR or pending debounce while rectangle changes
      this.clearReadjustOcrTimer();
      this.activeOcrSessionId++;
      this.isOcrRunning = false;

      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'Updating text...';
      }

      if (isFinalRelease) {
        this.ocrReadjustTimer = window.setTimeout(() => {
          this.ocrReadjustTimer = null;
          if (this.selectionState.active && this.panelMode === 'text') {
            void this.executeOcrForSelection({ preserveExistingText: true });
          }
        }, OCR_READJUST_DEBOUNCE_MS);
      }
    }
  }

  private isInteractiveHeaderTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) {
      return false;
    }
    return target.closest('button, a, input, textarea, select, label') !== null;
  }

  private onPanelHeaderPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !this.resultPanel || !this.panelHeaderEl) {
      return;
    }
    if (this.isInteractiveHeaderTarget(e.target)) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    this.interactionMode = 'panel-drag';
    this.activePointerId = e.pointerId;
    this.panelDragStartPointer = { x: e.clientX, y: e.clientY };

    const curLeft = parseFloat(this.resultPanel.style.left);
    const curTop = parseFloat(this.resultPanel.style.top);
    this.panelDragStartPos = {
      x: Number.isFinite(curLeft) ? curLeft : this.resultPanel.offsetLeft,
      y: Number.isFinite(curTop) ? curTop : this.resultPanel.offsetTop,
    };

    this.resultPanel.classList.add('dragging');

    try {
      this.panelHeaderEl.setPointerCapture(e.pointerId);
    } catch {
      // Window capture fallback listeners will still handle release
    }
  };

  private onPanelHeaderDblClick = (e: MouseEvent): void => {
    if (this.isInteractiveHeaderTarget(e.target) || !this.selectionState.active) {
      return;
    }
    this.positionResultPanel(
      this.selectionState.cssBoundingBox,
      'reset-header-dblclick',
    );
  };

  private isEventInsidePanel(e: Event): boolean {
    const path = e.composedPath();
    if (this.resultPanel && path.includes(this.resultPanel)) {
      return true;
    }
    if (this.wordFloatingToolbar && path.includes(this.wordFloatingToolbar)) {
      return true;
    }
    return false;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !this.overlayRoot) {
      return;
    }
    if (this.isEventInsidePanel(e)) {
      return;
    }

    const pt = this.getCanvasPoint(e);
    this.activePointerId = e.pointerId;
    this.isShiftMode = e.shiftKey;

    if (this.isWordSelectionActive()) {
      const handles = getWordHandlePositions(
        this.ocrIndexedWords,
        this.wordSelection,
        WORD_HANDLE_OFFSET_Y_PX,
      );
      const handleHit = hitTestWordHandles(pt, handles, WORD_HANDLE_HIT_SIZE_PX);
      if (handleHit) {
        this.interactionMode = 'word-handle';
        this.activeWordHandle = handleHit;
        this.overlayRoot.style.cursor = 'grabbing';
        try {
          this.overlayRoot.setPointerCapture(e.pointerId);
        } catch {
          // Window capture fallback listeners will still handle release
        }
        return;
      }

      const box = this.selectionState.cssBoundingBox;
      const insideRect =
        pt.x >= box.x &&
        pt.x <= box.x + box.width &&
        pt.y >= box.y &&
        pt.y <= box.y + box.height;
      const wordHit = findWordIndexAtPoint(pt, this.ocrIndexedWords, 4);
      const anchorIdx =
        wordHit ??
        (insideRect ? nearestWordIndex(pt, this.ocrIndexedWords) : null);

      if (insideRect || anchorIdx !== null) {
        this.interactionMode = 'word-drag';
        this.wordDragStartPoint = pt;
        this.wordDragAnchorIndex = anchorIdx;
        this.wordDragHasMoved = false;
        this.overlayRoot.style.cursor = 'text';
        try {
          this.overlayRoot.setPointerCapture(e.pointerId);
        } catch {
          // Window capture fallback listeners will still handle release
        }
        return;
      }
    }

    if (this.selectionState.active) {
      if (this.panelMode === 'text') {
        // Clicking outside locked Text-mode rectangle starts a fresh selection
        this.clearSelection();
        this.interactionMode = 'draw';
        this.currentPoints = [pt];
        this.requestActiveStrokeRender();
      } else {
        const hit = hitTest(
          this.selectionState.cssBoundingBox,
          pt,
          HANDLE_HIT_SIZE_PX,
        );
        if (hit === 'move') {
          this.interactionMode = 'move';
          this.adjustHandle = null;
          this.adjustStartPoint = pt;
          this.adjustStartRect = { ...this.selectionState.cssBoundingBox };
          this.selectionRectEl?.classList.remove('reveal');
          this.selectionRectEl?.classList.add('moving');
          this.overlayRoot.style.cursor = 'grabbing';
        } else if (hit !== 'none') {
          this.interactionMode = 'resize';
          this.adjustHandle = hit;
          this.adjustStartPoint = pt;
          this.adjustStartRect = { ...this.selectionState.cssBoundingBox };
          this.selectionRectEl?.classList.remove('reveal');
          this.overlayRoot.style.cursor = getCursorForHitTarget(hit);
        } else {
          this.clearSelection();
          this.interactionMode = 'draw';
          this.currentPoints = [pt];
          this.requestActiveStrokeRender();
        }
      }
    } else {
      this.interactionMode = 'draw';
      this.currentPoints = [pt];
      this.requestActiveStrokeRender();
    }

    try {
      this.overlayRoot.setPointerCapture(e.pointerId);
    } catch {
      // Window capture fallback listeners will still handle release
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (this.interactionMode === 'idle') {
      if (this.selectionState.active && this.overlayRoot) {
        if (this.isEventInsidePanel(e)) {
          this.overlayRoot.style.cursor = 'default';
        } else if (this.isWordSelectionActive()) {
          const pt = this.getCanvasPoint(e);
          const handles = getWordHandlePositions(
            this.ocrIndexedWords,
            this.wordSelection,
            WORD_HANDLE_OFFSET_Y_PX,
          );
          if (hitTestWordHandles(pt, handles, WORD_HANDLE_HIT_SIZE_PX)) {
            this.overlayRoot.style.cursor = 'grab';
          } else {
            const box = this.selectionState.cssBoundingBox;
            const insideRect =
              pt.x >= box.x &&
              pt.x <= box.x + box.width &&
              pt.y >= box.y &&
              pt.y <= box.y + box.height;
            this.overlayRoot.style.cursor = insideRect ? 'text' : 'crosshair';
          }
        } else {
          const hit = hitTest(
            this.selectionState.cssBoundingBox,
            this.getCanvasPoint(e),
            HANDLE_HIT_SIZE_PX,
          );
          this.overlayRoot.style.cursor = getCursorForHitTarget(hit);
        }
      }
      return;
    }

    if (this.activePointerId !== e.pointerId) {
      return;
    }

    if (this.interactionMode === 'panel-drag') {
      const dx = e.clientX - this.panelDragStartPointer.x;
      const dy = e.clientY - this.panelDragStartPointer.y;
      const clamped = clampPanelPosition(
        {
          x: this.panelDragStartPos.x + dx,
          y: this.panelDragStartPos.y + dy,
        },
        this.getPanelSizeForPlacement(),
        this.getViewportSize(),
        PANEL_MIN_VISIBLE_HEADER_PX,
      );
      this.panelManualPosition = clamped;
      this.applyPanelCoordinates(clamped);
      return;
    }

    const pt = this.getCanvasPoint(e);

    if (this.interactionMode === 'word-handle' && this.activeWordHandle) {
      const currentSel =
        this.wordSelection ?? selectAll(this.ocrIndexedWords.length);
      if (currentSel) {
        const res = moveHandle(
          currentSel,
          this.activeWordHandle,
          pt,
          this.ocrIndexedWords,
        );
        this.activeWordHandle = res.activeHandle;
        this.applyWordSelectionChange(res.selection, true);
      }
      return;
    }

    if (this.interactionMode === 'word-drag') {
      if (
        !this.wordDragHasMoved &&
        Math.hypot(
          pt.x - this.wordDragStartPoint.x,
          pt.y - this.wordDragStartPoint.y,
        ) < 4
      ) {
        return;
      }
      this.wordDragHasMoved = true;

      const touchedIdx = findWordIndexAtPoint(pt, this.ocrIndexedWords, 4);
      const box = this.selectionState.cssBoundingBox;
      const insideRect =
        pt.x >= box.x &&
        pt.x <= box.x + box.width &&
        pt.y >= box.y &&
        pt.y <= box.y + box.height;
      const targetIdx =
        touchedIdx ??
        (insideRect ? nearestWordIndex(pt, this.ocrIndexedWords) : null);

      if (targetIdx !== null) {
        if (this.wordDragAnchorIndex === null) {
          this.wordDragAnchorIndex = targetIdx;
        }
        const range = extendSelection(
          this.wordDragAnchorIndex,
          targetIdx,
          this.ocrIndexedWords.length,
        );
        this.applyWordSelectionChange(range, true);
      }
      return;
    }

    if (this.interactionMode === 'draw') {
      this.isShiftMode = e.shiftKey;
      if (this.isShiftMode && this.currentPoints.length >= 1) {
        this.currentPoints = [this.currentPoints[0], pt];
      } else {
        this.currentPoints.push(pt);
      }
      this.requestActiveStrokeRender();
      return;
    }

    const viewport = this.getViewportSize();
    const dx = pt.x - this.adjustStartPoint.x;
    const dy = pt.y - this.adjustStartPoint.y;

    if (this.interactionMode === 'move') {
      const next = moveRect(this.adjustStartRect, dx, dy, viewport);
      this.applyAdjustedRect(next, false);
    } else if (this.interactionMode === 'resize' && this.adjustHandle) {
      const next = resizeRect(
        this.adjustStartRect,
        this.adjustHandle,
        dx,
        dy,
        viewport,
        MIN_ADJUST_RECT_SIZE_PX,
      );
      this.applyAdjustedRect(next, false);
    }
  };

  private finishPointerInteraction(
    source: 'pointerup' | 'lostpointercapture' | 'pointercancel',
    e?: PointerEvent,
  ): void {
    if (this.interactionMode === 'idle') {
      return;
    }
    if (e && this.activePointerId !== null && e.pointerId !== this.activePointerId) {
      return;
    }

    const mode = this.interactionMode;
    const pointerId = this.activePointerId;

    if (mode === 'draw' && e && source === 'pointerup' && this.currentPoints.length > 0) {
      const releasePt = this.getCanvasPoint(e);
      if (this.isShiftMode) {
        this.currentPoints = [this.currentPoints[0], releasePt];
      } else {
        const lastPt = this.currentPoints[this.currentPoints.length - 1];
        if (lastPt.x !== releasePt.x || lastPt.y !== releasePt.y) {
          this.currentPoints.push(releasePt);
        }
      }
    }

    // Reset interaction state before releasePointerCapture so re-entrant lostpointercapture does not double-fire
    this.interactionMode = 'idle';
    this.activePointerId = null;
    this.selectionRectEl?.classList.remove('moving');
    this.resultPanel?.classList.remove('dragging');
    if (this.overlayRoot) {
      this.overlayRoot.style.cursor = 'crosshair';
    }

    if (pointerId !== null) {
      try {
        if (this.overlayRoot?.hasPointerCapture?.(pointerId)) {
          this.overlayRoot.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore
      }
      try {
        if (this.panelHeaderEl?.hasPointerCapture?.(pointerId)) {
          this.panelHeaderEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore
      }
    }

    if (mode === 'panel-drag') {
      if (e && source === 'pointerup') {
        const dx = e.clientX - this.panelDragStartPointer.x;
        const dy = e.clientY - this.panelDragStartPointer.y;
        const clamped = clampPanelPosition(
          {
            x: this.panelDragStartPos.x + dx,
            y: this.panelDragStartPos.y + dy,
          },
          this.getPanelSizeForPlacement(),
          this.getViewportSize(),
          PANEL_MIN_VISIBLE_HEADER_PX,
        );
        this.panelManualPosition = clamped;
        this.applyPanelCoordinates(clamped);
      }
      return;
    }

    if (mode === 'word-handle') {
      if (e && source === 'pointerup' && this.activeWordHandle && this.wordSelection) {
        const pt = this.getCanvasPoint(e);
        const res = moveHandle(
          this.wordSelection,
          this.activeWordHandle,
          pt,
          this.ocrIndexedWords,
        );
        this.applyWordSelectionChange(res.selection, true);
      }
      this.activeWordHandle = null;
      return;
    }

    if (mode === 'word-drag') {
      const moved = this.wordDragHasMoved;
      const anchor = this.wordDragAnchorIndex;
      this.wordDragHasMoved = false;
      this.wordDragAnchorIndex = null;

      if (!moved && e && source === 'pointerup') {
        const pt = this.getCanvasPoint(e);
        const hitIdx = findWordIndexAtPoint(pt, this.ocrIndexedWords, 4);
        if (hitIdx !== null) {
          const now = Date.now();
          const isDoubleClick =
            e.detail >= 2 ||
            (this.lastWordClickIndex === hitIdx && now - this.lastWordClickAt <= 350);
          if (isDoubleClick) {
            this.lastWordClickAt = 0;
            this.lastWordClickIndex = null;
            this.applyWordSelectionChange(
              selectLine(hitIdx, this.ocrIndexedWords),
              true,
            );
          } else {
            this.lastWordClickAt = now;
            this.lastWordClickIndex = hitIdx;
            this.applyWordSelectionChange(
              selectWord(hitIdx, this.ocrIndexedWords.length),
              true,
            );
          }
        }
      } else if (moved && e && source === 'pointerup' && anchor !== null) {
        const pt = this.getCanvasPoint(e);
        const touched =
          findWordIndexAtPoint(pt, this.ocrIndexedWords, 4) ??
          nearestWordIndex(pt, this.ocrIndexedWords);
        if (touched !== null) {
          this.applyWordSelectionChange(
            extendSelection(anchor, touched, this.ocrIndexedWords.length),
            true,
          );
        }
      }
      return;
    }

    if (mode === 'move' || mode === 'resize') {
      let finalRect = this.selectionState.cssBoundingBox;
      if (e && source === 'pointerup') {
        const pt = this.getCanvasPoint(e);
        const viewport = this.getViewportSize();
        const dx = pt.x - this.adjustStartPoint.x;
        const dy = pt.y - this.adjustStartPoint.y;
        finalRect =
          mode === 'move'
            ? moveRect(this.adjustStartRect, dx, dy, viewport)
            : this.adjustHandle
              ? resizeRect(
                  this.adjustStartRect,
                  this.adjustHandle,
                  dx,
                  dy,
                  viewport,
                  MIN_ADJUST_RECT_SIZE_PX,
                )
              : finalRect;
      }
      this.adjustHandle = null;
      this.applyAdjustedRect(finalRect, true);
      return;
    }

    // mode === 'draw'
    const points = this.currentPoints;
    this.currentPoints = [];

    const { width: viewportWidth, height: viewportHeight } =
      this.getViewportSize();
    const resolution = resolveSelectionRect(
      points,
      viewportWidth,
      viewportHeight,
    );

    if (
      resolution.status === 'too_small' ||
      resolution.rect.width < 1 ||
      resolution.rect.height < 1
    ) {
      this.clearSelection();
      return;
    }

    this.finalizeSelectionRect(resolution.rect);
  }

  private onWindowPointerUp = (e: PointerEvent): void => {
    this.finishPointerInteraction('pointerup', e);
  };

  private onWindowPointerCancel = (e: PointerEvent): void => {
    this.finishPointerInteraction('pointercancel', e);
  };

  private onLostPointerCapture = (e: PointerEvent): void => {
    this.finishPointerInteraction('lostpointercapture', e);
  };

  private getFocusedPanelControl(event: KeyboardEvent): HTMLElement | null {
    const target = event.composedPath()[0];
    if (
      target === this.questionInput ||
      this.shadow?.activeElement === this.questionInput
    ) {
      return this.questionInput;
    }
    if (
      target === this.extractedTextArea ||
      this.shadow?.activeElement === this.extractedTextArea
    ) {
      return this.extractedTextArea;
    }
    return null;
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (!this.isOpen()) {
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (getEscapeAction(this.panelMode) === 'close') {
        this.close();
      }
      return;
    }

    if (event.altKey && event.shiftKey && event.key.toLowerCase() === 's') {
      return;
    }

    const isPanelActive =
      this.selectionState.active &&
      this.resultPanel !== null &&
      !this.resultPanel.classList.contains('hidden');

    if (isPanelActive) {
      const focusedControl = this.getFocusedPanelControl(event);

      if (focusedControl === this.questionInput && event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        void this.handleAskAi(this.defaultAiDestination);
        return;
      }

      if (event.key === 'Enter' && !event.shiftKey && focusedControl === null) {
        if (this.panelMode === 'text' && !this.isOcrRunning) {
          event.preventDefault();
          event.stopPropagation();
          void this.copyExtractedText();
          return;
        }
      }

      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'c') {
        const pathTarget = event.composedPath()[0];
        const isEditableTarget =
          pathTarget instanceof HTMLInputElement ||
          pathTarget instanceof HTMLTextAreaElement ||
          (pathTarget instanceof HTMLElement && pathTarget.isContentEditable);

        if (focusedControl === null && !isEditableTarget && this.panelMode === 'image') {
          event.preventDefault();
          event.stopPropagation();
          void this.copySelectionImage();
          return;
        }

        const hasNativeInputSelection =
          (focusedControl === this.extractedTextArea &&
            this.extractedTextArea &&
            this.extractedTextArea.selectionStart !==
              this.extractedTextArea.selectionEnd) ||
          (focusedControl === this.questionInput &&
            this.questionInput &&
            this.questionInput.selectionStart !==
              this.questionInput.selectionEnd);

        if (!hasNativeInputSelection && this.panelMode === 'text' && !this.isOcrRunning) {
          event.preventDefault();
          event.stopPropagation();
          void this.copyExtractedText();
          return;
        }
      }

      if (
        (event.ctrlKey || event.metaKey) &&
        event.key.toLowerCase() === 'a' &&
        focusedControl === null &&
        this.isWordSelectionActive()
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.selectAllWords();
        return;
      }

      if (focusedControl !== null) {
        event.stopPropagation();
        return;
      }
    }

    event.preventDefault();
    event.stopPropagation();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    if (event.altKey && event.shiftKey && event.key.toLowerCase() === 's') {
      return;
    }
    if (this.getFocusedPanelControl(event) !== null) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private onQrCopyClick = (): void => {
    if (!this.detectedQrText) {
      return;
    }
    void this.writePlainTextToClipboard(this.detectedQrText).then((copied) => {
      if (!copied || !this.qrCopyBtn) {
        return;
      }
      this.qrCopyBtn.textContent = 'Copied!';
      if (this.qrCopyFeedbackTimer !== null) {
        window.clearTimeout(this.qrCopyFeedbackTimer);
      }
      this.qrCopyFeedbackTimer = window.setTimeout(() => {
        this.qrCopyFeedbackTimer = null;
        if (this.qrCopyBtn) {
          this.qrCopyBtn.textContent = 'Copy';
        }
      }, 1500);
    });
  };

  private onQrOpenClick = (): void => {
    if (!this.qrIsSafeHttpUrl || !isSafeQrOpenUrl(this.detectedQrText)) {
      return;
    }
    void (async () => {
      try {
        await this.openDestinationTab(this.detectedQrText);
        this.close();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = 'Open QR link failed';
        }
        if (this.ocrTimingText) {
          this.ocrTimingText.textContent = message;
        }
      }
    })();
  };

  private handleReadWithAi = async (): Promise<void> => {
    if (!this.selectionState.active) {
      return;
    }
    if (this.panelMode !== 'image') {
      this.enterImageMode();
    }
    if (this.questionInput) {
      this.questionInput.value = READ_WITH_AI_PROMPT;
    }
    await this.handleImageDestinationClick(
      this.defaultAiDestination,
      READ_WITH_AI_PROMPT,
    );
  };

  private onReadWithAiClick = (): void => {
    void this.handleReadWithAi();
  };

  private onTryReadWithAiClick = (): void => {
    void this.handleReadWithAi();
  };

  private onReadWithAiHover = (): void =>
    this.setDisclosureDestination(this.defaultAiDestination);

  private onSelectTextClick = (): void => {
    void this.executeOcrForSelection();
  };

  private onCopyImageClick = (): void => {
    void this.copySelectionImage();
  };

  private onCopyImageHover = (): void => this.setCopyImageDisclosure();

  private onCopyClick = (): void => {
    void this.copyExtractedText();
  };

  private onCopyRawClick = (): void => {
    void this.copyRawText();
  };

  private onCopyMarkdownClick = (): void => {
    void this.copyAsMarkdown();
  };

  private onExplainErrorClick = (): void => {
    void this.handleExplainError();
  };

  private onGoogleClick = (): void => {
    void this.handleGoogleAction();
  };

  private onClaudeClick = (): void => {
    void this.handleAskAi('claude');
  };

  private onChatgptClick = (): void => {
    void this.handleAskAi('chatgpt');
  };

  private onGoogleHover = (): void => this.setDisclosureDestination('google');
  private onClaudeHover = (): void => this.setDisclosureDestination('claude');
  private onChatgptHover = (): void => this.setDisclosureDestination('chatgpt');
  private onExplainErrorHover = (): void =>
    this.setDisclosureDestination(this.defaultAiDestination);
  private onActionLeave = (): void =>
    this.setDisclosureDestination(this.defaultAiDestination);

  private bindEvents(): void {
    this.overlayRoot?.addEventListener('pointerdown', this.onPointerDown);
    this.overlayRoot?.addEventListener(
      'lostpointercapture',
      this.onLostPointerCapture,
    );
    this.panelHeaderEl?.addEventListener(
      'pointerdown',
      this.onPanelHeaderPointerDown,
    );
    this.panelHeaderEl?.addEventListener(
      'dblclick',
      this.onPanelHeaderDblClick,
    );
    this.panelHeaderEl?.addEventListener(
      'lostpointercapture',
      this.onLostPointerCapture,
    );
    this.panelCollapseBtn?.addEventListener('click', this.onPanelCollapseClick);
    window.addEventListener('pointermove', this.onPointerMove, { capture: true });
    window.addEventListener('pointerup', this.onWindowPointerUp, {
      capture: true,
    });
    window.addEventListener('pointercancel', this.onWindowPointerCancel, {
      capture: true,
    });

    this.extractedTextArea?.addEventListener('input', this.onTextAreaInput);
    this.questionInput?.addEventListener('input', this.applyPanelVisibility);
    this.cleanupToggle?.addEventListener('change', this.onCleanupToggleChange);
    this.showDiffBtn?.addEventListener('click', this.onShowDiffClick);
    this.showOriginalBtn?.addEventListener('click', this.onShowOriginalClick);
    this.backToImageBtn?.addEventListener('click', this.returnToImageMode);
    this.turnOnAutoAttachBtn?.addEventListener(
      'click',
      this.onTurnOnAutoAttachClick,
    );
    this.qrCopyBtn?.addEventListener('click', this.onQrCopyClick);
    this.qrOpenBtn?.addEventListener('click', this.onQrOpenClick);

    this.selectTextBtn?.addEventListener('click', this.onSelectTextClick);
    this.copyImageBtn?.addEventListener('click', this.onCopyImageClick);
    this.readWithAiBtn?.addEventListener('click', this.onReadWithAiClick);
    this.tryReadWithAiBtn?.addEventListener('click', this.onTryReadWithAiClick);
    this.copyBtn?.addEventListener('click', this.onCopyClick);
    this.copyRawBtn?.addEventListener('click', this.onCopyRawClick);
    this.wordTbCopyBtn?.addEventListener('click', this.onCopyClick);
    this.wordTbChatgptBtn?.addEventListener('click', this.onChatgptClick);
    this.wordTbClaudeBtn?.addEventListener('click', this.onClaudeClick);
    this.wordTbGoogleBtn?.addEventListener('click', this.onGoogleClick);
    this.wordTbSelectAllBtn?.addEventListener('click', this.selectAllWords);
    this.copyMarkdownBtn?.addEventListener('click', this.onCopyMarkdownClick);
    this.explainErrorBtn?.addEventListener('click', this.onExplainErrorClick);
    this.googleBtn?.addEventListener('click', this.onGoogleClick);
    this.claudeBtn?.addEventListener('click', this.onClaudeClick);
    this.chatgptBtn?.addEventListener('click', this.onChatgptClick);

    this.copyImageBtn?.addEventListener('mouseenter', this.onCopyImageHover);
    this.copyImageBtn?.addEventListener('focus', this.onCopyImageHover);
    this.copyImageBtn?.addEventListener('mouseleave', this.onActionLeave);
    this.copyImageBtn?.addEventListener('blur', this.onActionLeave);

    this.googleBtn?.addEventListener('mouseenter', this.onGoogleHover);
    this.googleBtn?.addEventListener('focus', this.onGoogleHover);
    this.googleBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.claudeBtn?.addEventListener('mouseenter', this.onClaudeHover);
    this.claudeBtn?.addEventListener('focus', this.onClaudeHover);
    this.claudeBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.chatgptBtn?.addEventListener('mouseenter', this.onChatgptHover);
    this.chatgptBtn?.addEventListener('focus', this.onChatgptHover);
    this.chatgptBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.readWithAiBtn?.addEventListener('mouseenter', this.onReadWithAiHover);
    this.readWithAiBtn?.addEventListener('focus', this.onReadWithAiHover);
    this.readWithAiBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.wordTbChatgptBtn?.addEventListener('mouseenter', this.onChatgptHover);
    this.wordTbChatgptBtn?.addEventListener('focus', this.onChatgptHover);
    this.wordTbChatgptBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.wordTbClaudeBtn?.addEventListener('mouseenter', this.onClaudeHover);
    this.wordTbClaudeBtn?.addEventListener('focus', this.onClaudeHover);
    this.wordTbClaudeBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.wordTbGoogleBtn?.addEventListener('mouseenter', this.onGoogleHover);
    this.wordTbGoogleBtn?.addEventListener('focus', this.onGoogleHover);
    this.wordTbGoogleBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.explainErrorBtn?.addEventListener(
      'mouseenter',
      this.onExplainErrorHover,
    );
    this.explainErrorBtn?.addEventListener('focus', this.onExplainErrorHover);
    this.explainErrorBtn?.addEventListener('mouseleave', this.onActionLeave);

    window.addEventListener('resize', this.resizeCanvas);
    window.addEventListener('keydown', this.onKeyDown, { capture: true });
    window.addEventListener('keyup', this.onKeyUp, { capture: true });
  }

  private unbindEvents(): void {
    this.overlayRoot?.removeEventListener('pointerdown', this.onPointerDown);
    this.overlayRoot?.removeEventListener(
      'lostpointercapture',
      this.onLostPointerCapture,
    );
    this.panelHeaderEl?.removeEventListener(
      'pointerdown',
      this.onPanelHeaderPointerDown,
    );
    this.panelHeaderEl?.removeEventListener(
      'dblclick',
      this.onPanelHeaderDblClick,
    );
    this.panelHeaderEl?.removeEventListener(
      'lostpointercapture',
      this.onLostPointerCapture,
    );
    this.panelCollapseBtn?.removeEventListener(
      'click',
      this.onPanelCollapseClick,
    );
    window.removeEventListener('pointermove', this.onPointerMove, {
      capture: true,
    });
    window.removeEventListener('pointerup', this.onWindowPointerUp, {
      capture: true,
    });
    window.removeEventListener('pointercancel', this.onWindowPointerCancel, {
      capture: true,
    });

    this.extractedTextArea?.removeEventListener('input', this.onTextAreaInput);
    this.questionInput?.removeEventListener('input', this.applyPanelVisibility);
    this.cleanupToggle?.removeEventListener(
      'change',
      this.onCleanupToggleChange,
    );
    this.showOriginalBtn?.removeEventListener(
      'click',
      this.onShowOriginalClick,
    );
    this.backToImageBtn?.removeEventListener('click', this.returnToImageMode);
    this.turnOnAutoAttachBtn?.removeEventListener(
      'click',
      this.onTurnOnAutoAttachClick,
    );
    this.qrCopyBtn?.removeEventListener('click', this.onQrCopyClick);
    this.qrOpenBtn?.removeEventListener('click', this.onQrOpenClick);

    this.selectTextBtn?.removeEventListener('click', this.onSelectTextClick);
    this.copyImageBtn?.removeEventListener('click', this.onCopyImageClick);
    this.readWithAiBtn?.removeEventListener('click', this.onReadWithAiClick);
    this.tryReadWithAiBtn?.removeEventListener(
      'click',
      this.onTryReadWithAiClick,
    );
    this.copyBtn?.removeEventListener('click', this.onCopyClick);
    this.wordTbCopyBtn?.removeEventListener('click', this.onCopyClick);
    this.wordTbChatgptBtn?.removeEventListener('click', this.onChatgptClick);
    this.wordTbClaudeBtn?.removeEventListener('click', this.onClaudeClick);
    this.wordTbGoogleBtn?.removeEventListener('click', this.onGoogleClick);
    this.wordTbSelectAllBtn?.removeEventListener('click', this.selectAllWords);
    this.copyMarkdownBtn?.removeEventListener(
      'click',
      this.onCopyMarkdownClick,
    );
    this.explainErrorBtn?.removeEventListener(
      'click',
      this.onExplainErrorClick,
    );
    this.googleBtn?.removeEventListener('click', this.onGoogleClick);
    this.claudeBtn?.removeEventListener('click', this.onClaudeClick);
    this.chatgptBtn?.removeEventListener('click', this.onChatgptClick);

    this.copyImageBtn?.removeEventListener('mouseenter', this.onCopyImageHover);
    this.copyImageBtn?.removeEventListener('focus', this.onCopyImageHover);
    this.copyImageBtn?.removeEventListener('mouseleave', this.onActionLeave);
    this.copyImageBtn?.removeEventListener('blur', this.onActionLeave);

    this.googleBtn?.removeEventListener('mouseenter', this.onGoogleHover);
    this.googleBtn?.removeEventListener('focus', this.onGoogleHover);
    this.googleBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.claudeBtn?.removeEventListener('mouseenter', this.onClaudeHover);
    this.claudeBtn?.removeEventListener('focus', this.onClaudeHover);
    this.claudeBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.chatgptBtn?.removeEventListener('mouseenter', this.onChatgptHover);
    this.chatgptBtn?.removeEventListener('focus', this.onChatgptHover);
    this.chatgptBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.readWithAiBtn?.removeEventListener('mouseenter', this.onReadWithAiHover);
    this.readWithAiBtn?.removeEventListener('focus', this.onReadWithAiHover);
    this.readWithAiBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.wordTbChatgptBtn?.removeEventListener('mouseenter', this.onChatgptHover);
    this.wordTbChatgptBtn?.removeEventListener('focus', this.onChatgptHover);
    this.wordTbChatgptBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.wordTbClaudeBtn?.removeEventListener('mouseenter', this.onClaudeHover);
    this.wordTbClaudeBtn?.removeEventListener('focus', this.onClaudeHover);
    this.wordTbClaudeBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.wordTbGoogleBtn?.removeEventListener('mouseenter', this.onGoogleHover);
    this.wordTbGoogleBtn?.removeEventListener('focus', this.onGoogleHover);
    this.wordTbGoogleBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.explainErrorBtn?.removeEventListener(
      'mouseenter',
      this.onExplainErrorHover,
    );
    this.explainErrorBtn?.removeEventListener(
      'focus',
      this.onExplainErrorHover,
    );
    this.explainErrorBtn?.removeEventListener('mouseleave', this.onActionLeave);

    window.removeEventListener('resize', this.resizeCanvas);
    window.removeEventListener('keydown', this.onKeyDown, { capture: true });
    window.removeEventListener('keyup', this.onKeyUp, { capture: true });
  }
}

const globalFlag = window as unknown as Record<string, unknown>;
if (!globalFlag[REGISTERED_FLAG]) {
  globalFlag[REGISTERED_FLAG] = true;

  const overlay = new DrawSearchOverlay();

  chrome.runtime.onMessage.addListener(
    (
      message: ExtensionMessage,
      _sender,
      sendResponse: (res: ToggleOffResponse | OpenCaptureResponse) => void,
    ) => {
      if (message.type === 'DRAWSEARCH_TOGGLE_OFF') {
        const wasOpen = overlay.isOpen();
        if (wasOpen) {
          overlay.close();
        }
        sendResponse({ wasOpen });
        return false;
      }

      if (message.type === 'DRAWSEARCH_OPEN_CAPTURE') {
        overlay.open(message.dataUrl);
        sendResponse({ ok: true });
        return false;
      }

      return false;
    },
  );
}
