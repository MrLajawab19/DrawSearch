import {
  cleanText,
  detectCode,
  guessLanguage,
  type CleanTextResult,
} from '../shared/codeClean';
import {
  buildAiDestinationLink,
  buildGoogleSearchUrl,
  DEFAULT_AI_DESTINATION,
  getDestinationLabel,
  type ActionDestinationId,
  type AiDestinationId,
} from '../shared/destinations';
import {
  buildExplainErrorPrompt,
  detectError,
  type DetectErrorResult,
} from '../shared/errorDetect';
import {
  autoClosePolygon,
  computeBoundingBox,
  createRectanglePolygon,
  cssToImageBoundingBox,
  cssToImagePolygon,
  expandBoundingBox,
  isTinyShape,
  smoothPath,
  type BoundingBox,
  type Point,
} from '../shared/geometry';
import {
  filterWordsByPolygon,
  reconstructVisualLayout,
  type OcrWord,
} from '../shared/layout';
import type {
  ExtensionMessage,
  OcrMessageResponse,
  OpenCaptureResponse,
  OpenTabResponse,
  ToggleOffResponse,
} from '../shared/messages';
import overlayCss from './overlay.css?inline';

interface SelectionState {
  active: boolean;
  polygon: Point[];
  physicalPolygon: Point[];
  cssBoundingBox: BoundingBox;
  physicalBoundingBox: BoundingBox;
  expandedPhysicalBox: BoundingBox;
}

const HOST_ID = 'drawsearch-overlay-host';
const REGISTERED_FLAG = '__drawsearchExtensionLoaded';

class DrawSearchOverlay {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private captureImage: HTMLImageElement | null = null;
  private selectionCanvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  private resultPanel: HTMLDivElement | null = null;
  private cropPreviewCanvas: HTMLCanvasElement | null = null;
  private ocrStatusText: HTMLDivElement | null = null;
  private ocrTimingText: HTMLDivElement | null = null;
  private codeControlsRow: HTMLDivElement | null = null;
  private codeBadgeEl: HTMLSpanElement | null = null;
  private codeChangesEl: HTMLSpanElement | null = null;
  private cleanupToggle: HTMLInputElement | null = null;
  private showOriginalBtn: HTMLButtonElement | null = null;
  private bracketWarningEl: HTMLDivElement | null = null;
  private extractedTextArea: HTMLTextAreaElement | null = null;
  private questionInput: HTMLInputElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private copyBtnText: HTMLSpanElement | null = null;
  private copyMarkdownBtn: HTMLButtonElement | null = null;
  private copyMarkdownBtnText: HTMLSpanElement | null = null;
  private googleBtn: HTMLButtonElement | null = null;
  private claudeBtn: HTMLButtonElement | null = null;
  private chatgptBtn: HTMLButtonElement | null = null;
  private explainErrorBtn: HTMLButtonElement | null = null;
  private copyImageBtn: HTMLButtonElement | null = null;
  private copyImageBtnText: HTMLSpanElement | null = null;
  private disclosureDestinationEl: HTMLElement | null = null;

  private isDrawing = false;
  private isShiftMode = false;
  private activePointerId: number | null = null;
  private currentPoints: Point[] = [];
  private animFrameId: number | null = null;
  private activeOcrSessionId = 0;

  private rawOcrText = '';
  private latestCleanResult: CleanTextResult | null = null;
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
      polygon: [],
      physicalPolygon: [],
      cssBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
      physicalBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
      expandedPhysicalBox: { x: 0, y: 0, width: 0, height: 0 },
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

    const defaultLabel = getDestinationLabel(DEFAULT_AI_DESTINATION);

    const root = document.createElement('div');
    root.id = 'overlay-root';
    root.innerHTML = `
      <img id="capture-image" alt="Frozen Tab Capture" draggable="false" />
      <div id="dimmed-layer"></div>
      <canvas id="selection-canvas"></canvas>
      <div id="status-hint">
        <span class="badge-dot"></span>
        <span>DrawSearch · Frozen page</span>
        <span class="badge-keys">Draw a shape · Hold <kbd>Shift</kbd> for rect · <kbd>Alt+Shift+S</kbd> or <kbd>Esc</kbd> to cancel</span>
      </div>
      <div id="result-panel" class="hidden" role="region" aria-label="OCR Results and Actions">
        <div class="panel-header">
          <div class="header-left">
            <canvas id="crop-preview-canvas" width="44" height="44" title="Selection preview"></canvas>
            <div class="status-group">
              <div id="ocr-status-text" class="status-text">Reading text...</div>
              <div id="ocr-timing-text" class="timing-text"></div>
            </div>
          </div>
        </div>
        <div id="code-controls-row" class="code-controls-row hidden">
          <div class="code-meta-left">
            <span id="code-badge" class="code-badge hidden">Code detected</span>
            <span id="code-changes-count" class="code-changes-count"></span>
          </div>
          <div class="code-meta-right">
            <label class="cleanup-toggle-label">
              <input id="cleanup-toggle" type="checkbox" />
              <span>Clean up code</span>
            </label>
            <button id="show-original-btn" class="link-btn hidden" type="button">Show original</button>
          </div>
        </div>
        <div id="bracket-warning" class="bracket-warning hidden"></div>
        <div class="panel-body">
          <textarea
            id="extracted-text-area"
            class="ocr-textarea"
            placeholder="Reading text..."
            spellcheck="false"
            rows="4"
          ></textarea>
          <input
            id="question-input"
            class="question-input"
            type="text"
            placeholder="Optional question (Enter → Ask ${defaultLabel})..."
            autocomplete="off"
          />
        </div>
        <div class="action-bar" role="toolbar" aria-label="Selection actions">
          <button id="copy-btn" class="action-btn primary" type="button" title="Copy text (Enter or Ctrl+C)">
            <span id="copy-btn-text">Copy</span>
          </button>
          <button id="copy-markdown-btn" class="action-btn" type="button" title="Copy as fenced Markdown code block">
            <span id="copy-markdown-btn-text">Copy Markdown</span>
          </button>
          <button id="explain-error-btn" class="action-btn explain-highlight hidden" type="button">Explain error</button>
          <button id="google-btn" class="action-btn" type="button" data-dest="google">Search Google</button>
          <button id="claude-btn" class="action-btn" type="button" data-dest="claude">Ask Claude</button>
          <button id="chatgpt-btn" class="action-btn" type="button" data-dest="chatgpt">Ask ChatGPT</button>
          <button id="copy-image-btn" class="action-btn" type="button">
            <span id="copy-image-btn-text">Copy image</span>
          </button>
        </div>
        <div class="disclosure-line">
          Sends this text to <strong id="disclosure-destination">${defaultLabel}</strong> only when you click.
        </div>
        <div class="panel-footer">
          <span class="footer-hint"><kbd>Enter</kbd> / <kbd>Ctrl+C</kbd> copy · <kbd>Enter</kbd> in question asks ${defaultLabel} · <kbd>Esc</kbd> clears</span>
        </div>
      </div>
    `;
    shadow.appendChild(root);

    this.host = host;
    this.shadow = shadow;
    this.captureImage = shadow.getElementById(
      'capture-image',
    ) as HTMLImageElement | null;
    this.selectionCanvas = shadow.getElementById(
      'selection-canvas',
    ) as HTMLCanvasElement | null;
    this.ctx = this.selectionCanvas?.getContext('2d') ?? null;

    this.resultPanel = shadow.getElementById(
      'result-panel',
    ) as HTMLDivElement | null;
    this.cropPreviewCanvas = shadow.getElementById(
      'crop-preview-canvas',
    ) as HTMLCanvasElement | null;
    this.ocrStatusText = shadow.getElementById(
      'ocr-status-text',
    ) as HTMLDivElement | null;
    this.ocrTimingText = shadow.getElementById(
      'ocr-timing-text',
    ) as HTMLDivElement | null;
    this.codeControlsRow = shadow.getElementById(
      'code-controls-row',
    ) as HTMLDivElement | null;
    this.codeBadgeEl = shadow.getElementById(
      'code-badge',
    ) as HTMLSpanElement | null;
    this.codeChangesEl = shadow.getElementById(
      'code-changes-count',
    ) as HTMLSpanElement | null;
    this.cleanupToggle = shadow.getElementById(
      'cleanup-toggle',
    ) as HTMLInputElement | null;
    this.showOriginalBtn = shadow.getElementById(
      'show-original-btn',
    ) as HTMLButtonElement | null;
    this.bracketWarningEl = shadow.getElementById(
      'bracket-warning',
    ) as HTMLDivElement | null;
    this.extractedTextArea = shadow.getElementById(
      'extracted-text-area',
    ) as HTMLTextAreaElement | null;
    this.questionInput = shadow.getElementById(
      'question-input',
    ) as HTMLInputElement | null;
    this.copyBtn = shadow.getElementById(
      'copy-btn',
    ) as HTMLButtonElement | null;
    this.copyBtnText = shadow.getElementById(
      'copy-btn-text',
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
    this.googleBtn = shadow.getElementById(
      'google-btn',
    ) as HTMLButtonElement | null;
    this.claudeBtn = shadow.getElementById(
      'claude-btn',
    ) as HTMLButtonElement | null;
    this.chatgptBtn = shadow.getElementById(
      'chatgpt-btn',
    ) as HTMLButtonElement | null;
    this.copyImageBtn = shadow.getElementById(
      'copy-image-btn',
    ) as HTMLButtonElement | null;
    this.copyImageBtnText = shadow.getElementById(
      'copy-image-btn-text',
    ) as HTMLSpanElement | null;
    this.disclosureDestinationEl = shadow.getElementById(
      'disclosure-destination',
    );

    if (this.captureImage) {
      this.captureImage.src = dataUrl;
    }

    document.documentElement.appendChild(host);

    this.resizeCanvas();
    this.bindEvents();
  }

  /**
   * FR-ACT-6, FR-CAP-4, NFR-PR-1: Closes overlay, removes event listeners, and discards capture from RAM.
   */
  public close(): void {
    this.activeOcrSessionId++;

    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    this.unbindEvents();
    this.clearSelection();

    if (this.captureImage) {
      this.captureImage.src = '';
      this.captureImage.removeAttribute('src');
    }

    if (this.selectionCanvas) {
      this.selectionCanvas.width = 0;
      this.selectionCanvas.height = 0;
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
    this.captureImage = null;
    this.selectionCanvas = null;
    this.ctx = null;
    this.resultPanel = null;
    this.cropPreviewCanvas = null;
    this.ocrStatusText = null;
    this.ocrTimingText = null;
    this.codeControlsRow = null;
    this.codeBadgeEl = null;
    this.codeChangesEl = null;
    this.cleanupToggle = null;
    this.showOriginalBtn = null;
    this.bracketWarningEl = null;
    this.extractedTextArea = null;
    this.questionInput = null;
    this.copyBtn = null;
    this.copyBtnText = null;
    this.copyMarkdownBtn = null;
    this.copyMarkdownBtnText = null;
    this.explainErrorBtn = null;
    this.googleBtn = null;
    this.claudeBtn = null;
    this.chatgptBtn = null;
    this.copyImageBtn = null;
    this.copyImageBtnText = null;
    this.disclosureDestinationEl = null;
    this.isDrawing = false;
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
    const rect = this.selectionCanvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const cssWidth = rect.width || window.innerWidth;
    const cssHeight = rect.height || window.innerHeight;

    this.selectionCanvas.width = Math.round(cssWidth * dpr);
    this.selectionCanvas.height = Math.round(cssHeight * dpr);
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.scale(dpr, dpr);

    if (this.selectionState.active) {
      this.renderFinalSelection();
      this.positionResultPanel(this.selectionState.cssBoundingBox);
    }
  };

  private clearSelection(): void {
    this.activeOcrSessionId++;
    this.selectionState = this.createEmptySelection();
    this.rawOcrText = '';
    this.latestCleanResult = null;
    this.detectedLanguage = 'unknown';
    this.detectedError = { isError: false, kind: null, headline: null };

    if (this.ctx && this.selectionCanvas) {
      const rect = this.selectionCanvas.getBoundingClientRect();
      this.ctx.clearRect(
        0,
        0,
        rect.width || window.innerWidth,
        rect.height || window.innerHeight,
      );
    }

    if (this.resultPanel) {
      this.resultPanel.classList.add('hidden');
    }
    if (this.codeControlsRow) {
      this.codeControlsRow.classList.add('hidden');
    }
    if (this.bracketWarningEl) {
      this.bracketWarningEl.classList.add('hidden');
    }
    if (this.explainErrorBtn) {
      this.explainErrorBtn.classList.add('hidden');
    }
    if (this.extractedTextArea) {
      this.extractedTextArea.value = '';
    }
    if (this.questionInput) {
      this.questionInput.value = '';
    }
    this.setDisclosureDestination(DEFAULT_AI_DESTINATION);
  }

  private renderActiveStroke(): void {
    if (!this.ctx || !this.selectionCanvas || this.currentPoints.length === 0) {
      return;
    }

    const rect = this.selectionCanvas.getBoundingClientRect();
    const width = rect.width || window.innerWidth;
    const height = rect.height || window.innerHeight;

    this.ctx.clearRect(0, 0, width, height);

    this.ctx.save();
    this.ctx.strokeStyle = '#ffffff';
    this.ctx.lineWidth = 2.5;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.shadowColor = '#00f0ff';
    this.ctx.shadowBlur = 12;

    this.ctx.beginPath();
    if (this.isShiftMode && this.currentPoints.length >= 2) {
      const start = this.currentPoints[0];
      const end = this.currentPoints[this.currentPoints.length - 1];
      this.ctx.strokeRect(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.abs(end.x - start.x),
        Math.abs(end.y - start.y),
      );
    } else {
      this.ctx.moveTo(this.currentPoints[0].x, this.currentPoints[0].y);
      for (let i = 1; i < this.currentPoints.length; i++) {
        this.ctx.lineTo(this.currentPoints[i].x, this.currentPoints[i].y);
      }
      this.ctx.stroke();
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

  private renderFinalSelection(): void {
    if (
      !this.ctx ||
      !this.selectionCanvas ||
      this.selectionState.polygon.length < 3
    ) {
      return;
    }

    const polygon = this.selectionState.polygon;
    const rect = this.selectionCanvas.getBoundingClientRect();
    const width = rect.width || window.innerWidth;
    const height = rect.height || window.innerHeight;

    this.ctx.clearRect(0, 0, width, height);

    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.rect(0, 0, width, height);
    this.ctx.moveTo(polygon[0].x, polygon[0].y);
    for (let i = 1; i < polygon.length; i++) {
      this.ctx.lineTo(polygon[i].x, polygon[i].y);
    }
    this.ctx.closePath();
    this.ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    this.ctx.fill('evenodd');
    this.ctx.restore();

    this.ctx.save();
    this.ctx.strokeStyle = '#ffffff';
    this.ctx.lineWidth = 2.5;
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.shadowColor = '#00f0ff';
    this.ctx.shadowBlur = 14;

    this.ctx.beginPath();
    this.ctx.moveTo(polygon[0].x, polygon[0].y);
    for (let i = 1; i < polygon.length; i++) {
      this.ctx.lineTo(polygon[i].x, polygon[i].y);
    }
    this.ctx.closePath();
    this.ctx.stroke();
    this.ctx.restore();
  }

  private drawMaskedSelectionToCanvas(targetCanvas: HTMLCanvasElement): boolean {
    if (
      !this.captureImage ||
      this.selectionState.polygon.length < 3 ||
      this.captureImage.naturalWidth <= 0
    ) {
      return false;
    }

    const { cssBoundingBox, polygon, physicalBoundingBox } = this.selectionState;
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

    const { scaleX, scaleY } = this.getImageScaleRatios();

    pCtx.save();
    pCtx.beginPath();
    pCtx.moveTo(
      destX + (polygon[0].x - cssBoundingBox.x) * scaleX * scale,
      destY + (polygon[0].y - cssBoundingBox.y) * scaleY * scale,
    );
    for (let i = 1; i < polygon.length; i++) {
      pCtx.lineTo(
        destX + (polygon[i].x - cssBoundingBox.x) * scaleX * scale,
        destY + (polygon[i].y - cssBoundingBox.y) * scaleY * scale,
      );
    }
    pCtx.closePath();
    pCtx.clip();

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
    pCtx.restore();
    return true;
  }

  private renderCropThumbnail(): void {
    if (!this.cropPreviewCanvas) {
      return;
    }
    this.drawMaskedSelectionToCanvas(this.cropPreviewCanvas);
  }

  private positionResultPanel(cssBox: BoundingBox): void {
    if (!this.resultPanel) {
      return;
    }

    const panelWidth = Math.min(440, window.innerWidth - 24);
    const panelHeight = 360;
    const margin = 12;
    const screenWidth = window.innerWidth;
    const screenHeight = window.innerHeight;

    let x = cssBox.x + cssBox.width + margin;
    let y = cssBox.y;

    if (x + panelWidth > screenWidth - margin) {
      x = cssBox.x - panelWidth - margin;
    }

    if (x < margin) {
      x = Math.max(margin, Math.min(screenWidth - panelWidth - margin, cssBox.x));
      y = cssBox.y + cssBox.height + margin;
      if (y + panelHeight > screenHeight - margin) {
        y = cssBox.y - panelHeight - margin;
      }
    }

    x = Math.max(margin, Math.min(screenWidth - panelWidth - margin, x));
    y = Math.max(margin, Math.min(screenHeight - panelHeight - margin, y));

    this.resultPanel.style.left = `${Math.round(x)}px`;
    this.resultPanel.style.top = `${Math.round(y)}px`;
  }

  private refreshErrorIndicator(): void {
    const activeText = this.extractedTextArea?.value ?? '';
    this.detectedError = detectError(activeText);

    if (this.explainErrorBtn) {
      if (this.detectedError.isError) {
        this.explainErrorBtn.classList.remove('hidden');
        this.explainErrorBtn.title = this.detectedError.kind
          ? `Explain ${this.detectedError.kind}`
          : 'Explain error';
      } else {
        this.explainErrorBtn.classList.add('hidden');
      }
    }
  }

  private updateCodeUiControls(isCodeConfident: boolean): void {
    if (!this.codeControlsRow || !this.cleanupToggle) {
      return;
    }

    if (!this.rawOcrText.trim()) {
      this.codeControlsRow.classList.add('hidden');
      this.bracketWarningEl?.classList.add('hidden');
      return;
    }

    this.codeControlsRow.classList.remove('hidden');

    if (this.codeBadgeEl) {
      if (isCodeConfident) {
        this.codeBadgeEl.textContent = `Code detected: ${this.detectedLanguage}`;
        this.codeBadgeEl.classList.remove('hidden');
      } else {
        this.codeBadgeEl.classList.add('hidden');
      }
    }

    const isCleanedActive = this.cleanupToggle.checked;
    const changeCount = this.latestCleanResult?.changes.length ?? 0;

    if (this.codeChangesEl) {
      if (isCleanedActive && changeCount > 0) {
        this.codeChangesEl.textContent = `${changeCount} fix${changeCount === 1 ? '' : 'es'}`;
      } else if (isCleanedActive && isCodeConfident) {
        this.codeChangesEl.textContent = '0 fixes';
      } else {
        this.codeChangesEl.textContent = '';
      }
    }

    if (this.showOriginalBtn) {
      if (isCleanedActive && this.extractedTextArea?.value !== this.rawOcrText) {
        this.showOriginalBtn.classList.remove('hidden');
      } else {
        this.showOriginalBtn.classList.add('hidden');
      }
    }

    if (this.bracketWarningEl) {
      const warnings = this.latestCleanResult?.warnings ?? [];
      if (isCodeConfident && warnings.length > 0) {
        this.bracketWarningEl.textContent = `Unbalanced brackets/quotes: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ''}`;
        this.bracketWarningEl.classList.remove('hidden');
      } else {
        this.bracketWarningEl.classList.add('hidden');
      }
    }
  }

  private updateActionButtonsState = (): void => {
    const hasText = (this.extractedTextArea?.value.trim().length ?? 0) > 0;
    const hasQuestion = (this.questionInput?.value.trim().length ?? 0) > 0;
    const hasAiContent = hasText || hasQuestion;

    if (this.copyBtn) {
      this.copyBtn.disabled = !hasText;
    }
    if (this.copyMarkdownBtn) {
      this.copyMarkdownBtn.disabled = !hasText;
    }
    if (this.googleBtn) {
      this.googleBtn.disabled = !hasText;
    }
    if (this.claudeBtn) {
      this.claudeBtn.disabled = !hasAiContent;
    }
    if (this.chatgptBtn) {
      this.chatgptBtn.disabled = !hasAiContent;
    }
    if (this.copyImageBtn) {
      this.copyImageBtn.disabled = !this.selectionState.active;
    }
  };

  private setDisclosureDestination(dest: ActionDestinationId): void {
    if (this.disclosureDestinationEl) {
      this.disclosureDestinationEl.textContent = getDestinationLabel(dest);
    }
  }

  private async executeOcrForSelection(): Promise<void> {
    if (
      !this.captureImage ||
      !this.resultPanel ||
      !this.extractedTextArea ||
      this.selectionState.polygon.length < 3 ||
      this.captureImage.naturalWidth <= 0
    ) {
      return;
    }

    const sessionId = ++this.activeOcrSessionId;
    const { cssBoundingBox, expandedPhysicalBox, physicalPolygon } =
      this.selectionState;

    this.positionResultPanel(cssBoundingBox);
    this.renderCropThumbnail();

    this.rawOcrText = '';
    this.latestCleanResult = null;
    this.detectedLanguage = 'unknown';
    this.detectedError = { isError: false, kind: null, headline: null };

    this.codeControlsRow?.classList.add('hidden');
    this.bracketWarningEl?.classList.add('hidden');
    this.explainErrorBtn?.classList.add('hidden');

    if (this.ocrStatusText) {
      this.ocrStatusText.textContent = 'Reading text...';
    }
    if (this.ocrTimingText) {
      this.ocrTimingText.textContent = '';
    }
    this.extractedTextArea.value = '';
    this.extractedTextArea.placeholder = 'Reading text...';
    this.extractedTextArea.disabled = true;

    if (this.copyBtn && this.copyBtnText) {
      this.copyBtn.classList.remove('copied');
      this.copyBtnText.textContent = 'Copy';
    }
    if (this.copyMarkdownBtn && this.copyMarkdownBtnText) {
      this.copyMarkdownBtn.classList.remove('copied');
      this.copyMarkdownBtnText.textContent = 'Copy Markdown';
    }
    if (this.copyImageBtn && this.copyImageBtnText) {
      this.copyImageBtn.classList.remove('copied');
      this.copyImageBtnText.textContent = 'Copy image';
    }
    this.updateActionButtonsState();

    this.resultPanel.classList.remove('hidden');

    try {
      const cropWidth = Math.max(1, Math.round(expandedPhysicalBox.width));
      const cropHeight = Math.max(1, Math.round(expandedPhysicalBox.height));

      let ocrScale = 1;
      if (cropHeight < 35 || cropWidth < 50) {
        ocrScale = 3;
      } else if (cropHeight < 70) {
        ocrScale = 2;
      }

      const canvasW = cropWidth * ocrScale;
      const canvasH = cropHeight * ocrScale;

      const cropCanvas = document.createElement('canvas');
      cropCanvas.width = canvasW;
      cropCanvas.height = canvasH;
      const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
      if (!cropCtx) {
        throw new Error('Failed to create offscreen crop canvas context.');
      }

      cropCtx.imageSmoothingEnabled = true;
      cropCtx.imageSmoothingQuality = 'high';
      cropCtx.drawImage(
        this.captureImage,
        expandedPhysicalBox.x,
        expandedPhysicalBox.y,
        cropWidth,
        cropHeight,
        0,
        0,
        canvasW,
        canvasH,
      );

      const imgData = cropCtx.getImageData(0, 0, canvasW, canvasH);
      const data = imgData.data;
      for (let i = 0; i < data.length; i += 4) {
        const gray = Math.round(
          0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2],
        );
        data[i] = gray;
        data[i + 1] = gray;
        data[i + 2] = gray;
      }
      cropCtx.putImageData(imgData, 0, 0);

      const cropDataUrl = cropCanvas.toDataURL('image/png');
      cropCanvas.width = 0;
      cropCanvas.height = 0;

      const response = await chrome.runtime.sendMessage<
        ExtensionMessage,
        OcrMessageResponse
      >({
        target: 'background',
        type: 'DRAWSEARCH_OCR_REQUEST',
        cropDataUrl,
      });

      if (sessionId !== this.activeOcrSessionId || !this.selectionState.active) {
        return;
      }

      if (!response || !response.ok) {
        const reason = response?.error || 'Unknown OCR failure';
        if (response?.initFailed) {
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
        this.updateActionButtonsState();
        return;
      }

      console.debug(`[DrawSearch] OCR completed in ${response.durationMs}ms`);

      const mappedWords: OcrWord[] = response.words.map((w) => ({
        text: w.text,
        confidence: w.confidence,
        bbox: {
          x0: expandedPhysicalBox.x + w.bbox.x0 / ocrScale,
          y0: expandedPhysicalBox.y + w.bbox.y0 / ocrScale,
          x1: expandedPhysicalBox.x + w.bbox.x1 / ocrScale,
          y1: expandedPhysicalBox.y + w.bbox.y1 / ocrScale,
        },
      }));

      const filteredWords = filterWordsByPolygon(mappedWords, physicalPolygon);
      const rawText = reconstructVisualLayout(filteredWords).trim();

      this.rawOcrText = rawText;
      this.extractedTextArea.disabled = false;

      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = `${response.durationMs}ms`;
      }

      if (rawText.length > 0) {
        const codeCheck = detectCode(rawText);
        this.latestCleanResult = cleanText(rawText, {
          forceCode: codeCheck.isCode,
        });
        this.detectedLanguage = codeCheck.isCode
          ? this.latestCleanResult.language
          : guessLanguage(rawText);

        // Toggle ON by default for confident code, OFF for prose
        if (this.cleanupToggle) {
          this.cleanupToggle.checked = codeCheck.isCode;
        }

        this.extractedTextArea.value = codeCheck.isCode
          ? this.latestCleanResult.cleaned
          : rawText;

        this.updateCodeUiControls(codeCheck.isCode);
        this.refreshErrorIndicator();

        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = `Found ${filteredWords.length} word${filteredWords.length === 1 ? '' : 's'}`;
        }
        this.extractedTextArea.focus();
        this.extractedTextArea.select();
      } else {
        this.extractedTextArea.value = '';
        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = 'No text found';
        }
        this.extractedTextArea.placeholder = 'No text detected in selection';
      }

      this.updateActionButtonsState();
    } catch (err) {
      if (sessionId !== this.activeOcrSessionId) {
        return;
      }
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
      this.updateActionButtonsState();
    }
  }

  private onCleanupToggleChange = (): void => {
    if (!this.cleanupToggle || !this.extractedTextArea || !this.rawOcrText) {
      return;
    }

    const isCodeConfident = detectCode(this.rawOcrText).isCode;

    if (this.cleanupToggle.checked) {
      this.latestCleanResult = cleanText(this.rawOcrText, { forceCode: true });
      this.detectedLanguage = this.latestCleanResult.language;
      this.extractedTextArea.value = this.latestCleanResult.cleaned;
    } else {
      this.extractedTextArea.value = this.rawOcrText;
    }

    this.updateCodeUiControls(isCodeConfident);
    this.refreshErrorIndicator();
    this.updateActionButtonsState();
  };

  private onShowOriginalClick = (): void => {
    if (!this.cleanupToggle || !this.extractedTextArea) {
      return;
    }
    this.cleanupToggle.checked = false;
    this.extractedTextArea.value = this.rawOcrText;
    const isCodeConfident = detectCode(this.rawOcrText).isCode;
    this.updateCodeUiControls(isCodeConfident);
    this.refreshErrorIndicator();
    this.updateActionButtonsState();
  };

  private onTextAreaInput = (): void => {
    this.refreshErrorIndicator();
    this.updateActionButtonsState();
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

  private copyExtractedText = async (): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    if (!text) {
      return;
    }

    const copied = await this.writePlainTextToClipboard(text);
    if (copied && this.copyBtn && this.copyBtnText) {
      this.copyBtn.classList.add('copied');
      this.copyBtnText.textContent = '✓ Copied!';
      setTimeout(() => {
        this.close();
      }, 320);
    }
  };

  /**
   * FR-CPY-2, FR-ACB-5: Copies extracted text wrapped in a fenced Markdown code block
   * using the detected language, shows confirmation, and closes overlay.
   */
  private copyAsMarkdown = async (): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    if (!text) {
      return;
    }

    const fenceLang =
      this.detectedLanguage && this.detectedLanguage !== 'unknown'
        ? this.detectedLanguage
        : '';
    const markdown = `\`\`\`${fenceLang}\n${text}\n\`\`\``;

    const copied = await this.writePlainTextToClipboard(markdown);
    if (copied && this.copyMarkdownBtn && this.copyMarkdownBtnText) {
      this.copyMarkdownBtn.classList.add('copied');
      this.copyMarkdownBtnText.textContent = '✓ Copied MD';
      setTimeout(() => {
        this.close();
      }, 320);
    }
  };

  private copySelectionImage = async (): Promise<void> => {
    const { physicalBoundingBox } = this.selectionState;
    if (
      !this.selectionState.active ||
      physicalBoundingBox.width <= 0 ||
      physicalBoundingBox.height <= 0
    ) {
      return;
    }

    const imgCanvas = document.createElement('canvas');
    imgCanvas.width = Math.max(1, Math.round(physicalBoundingBox.width));
    imgCanvas.height = Math.max(1, Math.round(physicalBoundingBox.height));

    if (!this.drawMaskedSelectionToCanvas(imgCanvas)) {
      imgCanvas.width = 0;
      imgCanvas.height = 0;
      return;
    }

    try {
      const blobPromise = new Promise<Blob>((resolve, reject) => {
        imgCanvas.toBlob((blob) => {
          imgCanvas.width = 0;
          imgCanvas.height = 0;
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Failed to encode masked selection as PNG.'));
          }
        }, 'image/png');
      });

      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blobPromise }),
      ]);

      if (this.copyImageBtn && this.copyImageBtnText) {
        this.copyImageBtn.classList.add('copied');
        this.copyImageBtnText.textContent = '✓ Copied image';
      }
      setTimeout(() => {
        this.close();
      }, 350);
    } catch (err) {
      imgCanvas.width = 0;
      imgCanvas.height = 0;
      const message = err instanceof Error ? err.message : String(err);
      console.error('[DrawSearch] Copy image failed:', message);
      if (this.ocrStatusText) {
        this.ocrStatusText.textContent = 'Copy image failed';
      }
      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = message;
      }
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

  private handleSearchGoogle = async (): Promise<void> => {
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
      setTimeout(() => {
        this.close();
      }, 900);
    } else {
      this.close();
    }
  }

  private handleAskAi = async (destinationId: AiDestinationId): Promise<void> => {
    const text = this.extractedTextArea?.value ?? '';
    const question = this.questionInput?.value ?? '';
    await this.sendPromptToAiDestination(destinationId, text, question);
  };

  /**
   * FR-AI-6, FR-ACB-4: Builds Explain Error prompt and sends via existing link-mode AI flow.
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
    await this.sendPromptToAiDestination(DEFAULT_AI_DESTINATION, prompt);
  };

  private finalizeSelection(rawPolygon: Point[]): void {
    const cssBoundingBox = computeBoundingBox(rawPolygon);
    const { scaleX, scaleY } = this.getImageScaleRatios();

    const physicalWidth =
      this.captureImage?.naturalWidth || Math.round(window.innerWidth * scaleX);
    const physicalHeight =
      this.captureImage?.naturalHeight ||
      Math.round(window.innerHeight * scaleY);

    const physicalBoundingBox = cssToImageBoundingBox(
      cssBoundingBox,
      scaleX,
      scaleY,
    );

    const expandedPhysicalBox = expandBoundingBox(
      physicalBoundingBox,
      16,
      physicalWidth,
      physicalHeight,
    );

    this.selectionState = {
      active: true,
      polygon: rawPolygon,
      physicalPolygon: cssToImagePolygon(rawPolygon, scaleX, scaleY),
      cssBoundingBox,
      physicalBoundingBox,
      expandedPhysicalBox,
    };

    this.renderFinalSelection();
    void this.executeOcrForSelection();
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 || !this.selectionCanvas) {
      return;
    }

    if (this.selectionState.active) {
      this.clearSelection();
    }

    this.isDrawing = true;
    this.activePointerId = e.pointerId;
    this.isShiftMode = e.shiftKey;
    this.currentPoints = [this.getCanvasPoint(e)];

    try {
      this.selectionCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors
    }

    this.requestActiveStrokeRender();
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.isDrawing || this.activePointerId !== e.pointerId) {
      return;
    }

    this.isShiftMode = e.shiftKey;
    this.currentPoints.push(this.getCanvasPoint(e));
    this.requestActiveStrokeRender();
  };

  private onPointerEnd = (e: PointerEvent): void => {
    if (!this.isDrawing || this.activePointerId !== e.pointerId) {
      return;
    }

    this.isDrawing = false;
    this.activePointerId = null;

    if (this.selectionCanvas) {
      try {
        this.selectionCanvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
    }

    if (isTinyShape(this.currentPoints, 10)) {
      this.clearSelection();
      this.currentPoints = [];
      return;
    }

    const finalPolygon =
      this.isShiftMode && this.currentPoints.length >= 2
        ? createRectanglePolygon(
            this.currentPoints[0],
            this.currentPoints[this.currentPoints.length - 1],
          )
        : autoClosePolygon(smoothPath(this.currentPoints, 2));

    this.currentPoints = [];
    this.finalizeSelection(finalPolygon);
  };

  private getFocusedPanelControl(event: KeyboardEvent): HTMLElement | null {
    const target = event.composedPath()[0];
    if (target === this.questionInput || this.shadow?.activeElement === this.questionInput) {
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
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (this.selectionState.active) {
        this.clearSelection();
      } else {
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
        void this.handleAskAi(DEFAULT_AI_DESTINATION);
        return;
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void this.copyExtractedText();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        event.stopPropagation();
        void this.copyExtractedText();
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

  private onCopyClick = (): void => {
    void this.copyExtractedText();
  };

  private onCopyMarkdownClick = (): void => {
    void this.copyAsMarkdown();
  };

  private onExplainErrorClick = (): void => {
    void this.handleExplainError();
  };

  private onCopyImageClick = (): void => {
    void this.copySelectionImage();
  };

  private onGoogleClick = (): void => {
    void this.handleSearchGoogle();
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
    this.setDisclosureDestination(DEFAULT_AI_DESTINATION);
  private onActionLeave = (): void =>
    this.setDisclosureDestination(DEFAULT_AI_DESTINATION);

  private bindEvents(): void {
    this.selectionCanvas?.addEventListener('pointerdown', this.onPointerDown);
    this.selectionCanvas?.addEventListener('pointermove', this.onPointerMove);
    this.selectionCanvas?.addEventListener('pointerup', this.onPointerEnd);
    this.selectionCanvas?.addEventListener('pointercancel', this.onPointerEnd);

    this.extractedTextArea?.addEventListener('input', this.onTextAreaInput);
    this.questionInput?.addEventListener('input', this.updateActionButtonsState);
    this.cleanupToggle?.addEventListener('change', this.onCleanupToggleChange);
    this.showOriginalBtn?.addEventListener('click', this.onShowOriginalClick);

    this.copyBtn?.addEventListener('click', this.onCopyClick);
    this.copyMarkdownBtn?.addEventListener('click', this.onCopyMarkdownClick);
    this.explainErrorBtn?.addEventListener('click', this.onExplainErrorClick);
    this.copyImageBtn?.addEventListener('click', this.onCopyImageClick);
    this.googleBtn?.addEventListener('click', this.onGoogleClick);
    this.claudeBtn?.addEventListener('click', this.onClaudeClick);
    this.chatgptBtn?.addEventListener('click', this.onChatgptClick);

    this.googleBtn?.addEventListener('mouseenter', this.onGoogleHover);
    this.googleBtn?.addEventListener('focus', this.onGoogleHover);
    this.googleBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.claudeBtn?.addEventListener('mouseenter', this.onClaudeHover);
    this.claudeBtn?.addEventListener('focus', this.onClaudeHover);
    this.claudeBtn?.addEventListener('mouseleave', this.onActionLeave);

    this.chatgptBtn?.addEventListener('mouseenter', this.onChatgptHover);
    this.chatgptBtn?.addEventListener('focus', this.onChatgptHover);
    this.chatgptBtn?.addEventListener('mouseleave', this.onActionLeave);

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
    this.selectionCanvas?.removeEventListener('pointerdown', this.onPointerDown);
    this.selectionCanvas?.removeEventListener('pointermove', this.onPointerMove);
    this.selectionCanvas?.removeEventListener('pointerup', this.onPointerEnd);
    this.selectionCanvas?.removeEventListener(
      'pointercancel',
      this.onPointerEnd,
    );

    this.extractedTextArea?.removeEventListener('input', this.onTextAreaInput);
    this.questionInput?.removeEventListener('input', this.updateActionButtonsState);
    this.cleanupToggle?.removeEventListener(
      'change',
      this.onCleanupToggleChange,
    );
    this.showOriginalBtn?.removeEventListener(
      'click',
      this.onShowOriginalClick,
    );

    this.copyBtn?.removeEventListener('click', this.onCopyClick);
    this.copyMarkdownBtn?.removeEventListener(
      'click',
      this.onCopyMarkdownClick,
    );
    this.explainErrorBtn?.removeEventListener(
      'click',
      this.onExplainErrorClick,
    );
    this.copyImageBtn?.removeEventListener('click', this.onCopyImageClick);
    this.googleBtn?.removeEventListener('click', this.onGoogleClick);
    this.claudeBtn?.removeEventListener('click', this.onClaudeClick);
    this.chatgptBtn?.removeEventListener('click', this.onChatgptClick);

    this.googleBtn?.removeEventListener('mouseenter', this.onGoogleHover);
    this.googleBtn?.removeEventListener('focus', this.onGoogleHover);
    this.googleBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.claudeBtn?.removeEventListener('mouseenter', this.onClaudeHover);
    this.claudeBtn?.removeEventListener('focus', this.onClaudeHover);
    this.claudeBtn?.removeEventListener('mouseleave', this.onActionLeave);

    this.chatgptBtn?.removeEventListener('mouseenter', this.onChatgptHover);
    this.chatgptBtn?.removeEventListener('focus', this.onChatgptHover);
    this.chatgptBtn?.removeEventListener('mouseleave', this.onActionLeave);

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
