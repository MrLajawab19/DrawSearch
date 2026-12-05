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
  private copyBtn: HTMLButtonElement | null = null;
  private copyBtnText: HTMLSpanElement | null = null;
  private extractedTextArea: HTMLTextAreaElement | null = null;

  private isDrawing = false;
  private isShiftMode = false;
  private activePointerId: number | null = null;
  private currentPoints: Point[] = [];
  private animFrameId: number | null = null;
  private activeOcrSessionId = 0;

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
      <div id="result-panel" class="hidden" role="region" aria-label="OCR Results">
        <div class="panel-header">
          <div class="header-left">
            <canvas id="crop-preview-canvas" width="44" height="44" title="Selection preview"></canvas>
            <div class="status-group">
              <div id="ocr-status-text" class="status-text">Reading text...</div>
              <div id="ocr-timing-text" class="timing-text"></div>
            </div>
          </div>
          <div class="header-right">
            <button id="copy-btn" class="copy-button" type="button" title="Copy text (Enter or Ctrl+C)">
              <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
              <span id="copy-btn-text">Copy</span>
            </button>
          </div>
        </div>
        <div class="panel-body">
          <textarea
            id="extracted-text-area"
            class="ocr-textarea"
            placeholder="Reading text..."
            spellcheck="false"
            rows="5"
          ></textarea>
        </div>
        <div class="panel-footer">
          <span class="footer-hint"><kbd>Enter</kbd> or <kbd>Ctrl+C</kbd> to copy &amp; close · <kbd>Esc</kbd> to clear</span>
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
    this.copyBtn = shadow.getElementById(
      'copy-btn',
    ) as HTMLButtonElement | null;
    this.copyBtnText = shadow.getElementById(
      'copy-btn-text',
    ) as HTMLSpanElement | null;
    this.extractedTextArea = shadow.getElementById(
      'extracted-text-area',
    ) as HTMLTextAreaElement | null;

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
    this.copyBtn = null;
    this.copyBtnText = null;
    this.extractedTextArea = null;
    this.isDrawing = false;
    this.activePointerId = null;
    this.currentPoints = [];
  }

  /**
   * FR-CAP-3: Computes actual CSS-to-physical-image ratios directly from captured bitmap
   * dimensions and overlay layout size so both devicePixelRatio and browser zoom align 1:1.
   */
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
    if (this.extractedTextArea) {
      this.extractedTextArea.value = '';
    }
  }

  /**
   * FR-SEL-2: Renders active freehand or rectangle preview at 60 fps.
   */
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

    // Dim exterior outside the drawn shape using evenodd fill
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

    // Glowing cyan outline around selected region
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

  private renderCropThumbnail(): void {
    if (
      !this.cropPreviewCanvas ||
      !this.captureImage ||
      this.selectionState.polygon.length < 3 ||
      this.captureImage.naturalWidth <= 0
    ) {
      return;
    }

    const { cssBoundingBox, polygon, physicalBoundingBox } = this.selectionState;
    const pCtx = this.cropPreviewCanvas.getContext('2d');
    if (!pCtx || physicalBoundingBox.width <= 0 || physicalBoundingBox.height <= 0) {
      return;
    }

    const targetW = this.cropPreviewCanvas.width;
    const targetH = this.cropPreviewCanvas.height;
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
  }

  /**
   * FR-ACB-1: Positions the result panel beside the selection, clamped within viewport.
   */
  private positionResultPanel(cssBox: BoundingBox): void {
    if (!this.resultPanel) {
      return;
    }

    const panelWidth = 360;
    const panelHeight = 230;
    const margin = 14;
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

  /**
   * FR-OCR-1..4, NFR-PR-1: Crops in memory, upscales small text, converts to grayscale,
   * relays to offscreen Tesseract worker, maps words back, filters by polygon, and formats layout.
   */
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
      this.copyBtn.disabled = true;
      this.copyBtn.classList.remove('copied');
      this.copyBtnText.textContent = 'Copy';
    }

    this.resultPanel.classList.remove('hidden');

    try {
      const cropWidth = Math.max(1, Math.round(expandedPhysicalBox.width));
      const cropHeight = Math.max(1, Math.round(expandedPhysicalBox.height));

      // Upscale 2x-3x when selection height/width is small so Tesseract reads crisp glyphs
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

      // Convert crop to grayscale in memory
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
        return;
      }

      console.debug(`[DrawSearch] OCR completed in ${response.durationMs}ms`);

      // Map word boxes from upscaled crop back to physical screenshot pixels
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

      // FR-OCR-2: Keep only words whose center falls inside physical polygon
      const filteredWords = filterWordsByPolygon(mappedWords, physicalPolygon);

      // FR-OCR-3: Reconstruct visual layout with indentation
      const text = reconstructVisualLayout(filteredWords).trim();

      this.extractedTextArea.disabled = false;
      this.extractedTextArea.value = text;

      if (this.ocrTimingText) {
        this.ocrTimingText.textContent = `${response.durationMs}ms`;
      }

      if (text.length > 0) {
        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = `Found ${filteredWords.length} word${filteredWords.length === 1 ? '' : 's'}`;
        }
        if (this.copyBtn) {
          this.copyBtn.disabled = false;
        }
        this.extractedTextArea.focus();
        this.extractedTextArea.select();
      } else {
        if (this.ocrStatusText) {
          this.ocrStatusText.textContent = 'No text found';
        }
        this.extractedTextArea.placeholder = 'No text detected in selection';
        if (this.copyBtn) {
          this.copyBtn.disabled = true;
        }
      }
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
    }
  }

  /**
   * FR-CPY-1: Places extracted plain text onto system clipboard using Clipboard API
   * with textarea + execCommand fallback, shows confirmation, and closes overlay.
   */
  private copyExtractedText = async (): Promise<void> => {
    if (!this.extractedTextArea) {
      return;
    }
    const text = this.extractedTextArea.value;
    if (!text) {
      return;
    }

    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // Fallback for restricted contexts where navigator.clipboard rejects
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.setAttribute('readonly', 'true');
      helper.style.position = 'fixed';
      helper.style.left = '-9999px';
      document.body.appendChild(helper);
      helper.select();
      try {
        copied = document.execCommand('copy');
      } finally {
        helper.remove();
      }
    }

    if (copied && this.copyBtn && this.copyBtnText) {
      this.copyBtn.classList.add('copied');
      this.copyBtnText.textContent = '✓ Copied!';
      setTimeout(() => {
        this.close();
      }, 320);
    }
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

    // FR-SEL-10: 16px margin clamped to physical image boundaries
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

  private isTextareaFocused(event: KeyboardEvent): boolean {
    if (!this.extractedTextArea) {
      return false;
    }
    return (
      event.composedPath()[0] === this.extractedTextArea ||
      this.shadow?.activeElement === this.extractedTextArea
    );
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

    // Allow browser/extension shortcut Alt+Shift+S to reach Chrome commands
    if (event.altKey && event.shiftKey && event.key.toLowerCase() === 's') {
      return;
    }

    const isPanelActive =
      this.selectionState.active &&
      this.resultPanel !== null &&
      !this.resultPanel.classList.contains('hidden');

    if (isPanelActive) {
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

      if (this.isTextareaFocused(event)) {
        event.stopPropagation();
        return;
      }
    }

    // Prevent other keys from leaking to the underlying webpage
    event.preventDefault();
    event.stopPropagation();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    if (event.altKey && event.shiftKey && event.key.toLowerCase() === 's') {
      return;
    }
    if (this.isTextareaFocused(event)) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private onCopyClick = (): void => {
    void this.copyExtractedText();
  };

  private bindEvents(): void {
    this.selectionCanvas?.addEventListener('pointerdown', this.onPointerDown);
    this.selectionCanvas?.addEventListener('pointermove', this.onPointerMove);
    this.selectionCanvas?.addEventListener('pointerup', this.onPointerEnd);
    this.selectionCanvas?.addEventListener('pointercancel', this.onPointerEnd);
    this.copyBtn?.addEventListener('click', this.onCopyClick);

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
    this.copyBtn?.removeEventListener('click', this.onCopyClick);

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
