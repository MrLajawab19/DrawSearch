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
import type {
  ExtensionMessage,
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
  private previewPanel: HTMLDivElement | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private previewPointsEl: HTMLDivElement | null = null;
  private previewBoxCssEl: HTMLDivElement | null = null;
  private previewBoxImgEl: HTMLDivElement | null = null;
  private previewScaleEl: HTMLDivElement | null = null;

  private isDrawing = false;
  private isShiftMode = false;
  private activePointerId: number | null = null;
  private currentPoints: Point[] = [];
  private animFrameId: number | null = null;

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
      <div id="test-preview-panel" class="hidden">
        <div class="preview-header">Selection Preview</div>
        <canvas id="preview-canvas"></canvas>
        <div class="preview-meta">
          <div id="preview-points">Points: 0</div>
          <div id="preview-box-css">Box (CSS): 0 × 0</div>
          <div id="preview-box-img">Box (Image): 0 × 0 (+16px margin)</div>
          <div id="preview-scale">Scale: 1.00× (DPR: 1.00)</div>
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
    this.previewPanel = shadow.getElementById(
      'test-preview-panel',
    ) as HTMLDivElement | null;
    this.previewCanvas = shadow.getElementById(
      'preview-canvas',
    ) as HTMLCanvasElement | null;
    this.previewPointsEl = shadow.getElementById(
      'preview-points',
    ) as HTMLDivElement | null;
    this.previewBoxCssEl = shadow.getElementById(
      'preview-box-css',
    ) as HTMLDivElement | null;
    this.previewBoxImgEl = shadow.getElementById(
      'preview-box-img',
    ) as HTMLDivElement | null;
    this.previewScaleEl = shadow.getElementById(
      'preview-scale',
    ) as HTMLDivElement | null;

    if (this.captureImage) {
      this.captureImage.src = dataUrl;
    }

    document.documentElement.appendChild(host);

    this.resizeCanvas();
    this.bindEvents();
  }

  /**
   * FR-ACT-6, FR-CAP-4: Closes overlay, removes event listeners, and releases capture from RAM.
   */
  public close(): void {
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
    if (this.previewCanvas) {
      this.previewCanvas.width = 0;
      this.previewCanvas.height = 0;
    }

    if (this.host) {
      this.host.remove();
      this.host = null;
    }

    this.shadow = null;
    this.captureImage = null;
    this.selectionCanvas = null;
    this.ctx = null;
    this.previewPanel = null;
    this.previewCanvas = null;
    this.previewPointsEl = null;
    this.previewBoxCssEl = null;
    this.previewBoxImgEl = null;
    this.previewScaleEl = null;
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
    }
  };

  private clearSelection(): void {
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
    if (this.previewPanel) {
      this.previewPanel.classList.add('hidden');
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
      // FR-SEL-6: Rectangle mode
      const start = this.currentPoints[0];
      const end = this.currentPoints[this.currentPoints.length - 1];
      this.ctx.strokeRect(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.abs(end.x - start.x),
        Math.abs(end.y - start.y),
      );
    } else {
      // FR-SEL-2: Freehand outline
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

  private renderTestPreview(): void {
    if (
      !this.previewCanvas ||
      !this.previewPanel ||
      !this.captureImage ||
      this.selectionState.polygon.length < 3
    ) {
      return;
    }

    const { cssBoundingBox, polygon, physicalBoundingBox, expandedPhysicalBox } =
      this.selectionState;

    if (
      cssBoundingBox.width <= 0 ||
      cssBoundingBox.height <= 0 ||
      physicalBoundingBox.width <= 0 ||
      physicalBoundingBox.height <= 0
    ) {
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(1, Math.round(cssBoundingBox.width));
    const cssH = Math.max(1, Math.round(cssBoundingBox.height));

    // Render preview bitmap at physical resolution (scaled up to DPR) for crispness
    this.previewCanvas.width = Math.max(1, Math.round(physicalBoundingBox.width));
    this.previewCanvas.height = Math.max(
      1,
      Math.round(physicalBoundingBox.height),
    );
    this.previewCanvas.style.width = `${Math.min(280, cssW)}px`;
    this.previewCanvas.style.height = 'auto';

    const pCtx = this.previewCanvas.getContext('2d');
    if (!pCtx) {
      return;
    }

    const { scaleX, scaleY } = this.getImageScaleRatios();
    pCtx.clearRect(0, 0, this.previewCanvas.width, this.previewCanvas.height);

    // Clip preview strictly to the polygon in physical coordinates relative to box origin
    pCtx.save();
    pCtx.beginPath();
    pCtx.moveTo(
      (polygon[0].x - cssBoundingBox.x) * scaleX,
      (polygon[0].y - cssBoundingBox.y) * scaleY,
    );
    for (let i = 1; i < polygon.length; i++) {
      pCtx.lineTo(
        (polygon[i].x - cssBoundingBox.x) * scaleX,
        (polygon[i].y - cssBoundingBox.y) * scaleY,
      );
    }
    pCtx.closePath();
    pCtx.clip();

    if (this.captureImage.naturalWidth > 0 && this.captureImage.naturalHeight > 0) {
      pCtx.drawImage(
        this.captureImage,
        physicalBoundingBox.x,
        physicalBoundingBox.y,
        physicalBoundingBox.width,
        physicalBoundingBox.height,
        0,
        0,
        this.previewCanvas.width,
        this.previewCanvas.height,
      );
    }
    pCtx.restore();

    if (this.previewPointsEl) {
      this.previewPointsEl.textContent = `Points: ${polygon.length}`;
    }
    if (this.previewBoxCssEl) {
      this.previewBoxCssEl.textContent = `Box (CSS): ${cssW} × ${cssH}`;
    }
    if (this.previewBoxImgEl) {
      this.previewBoxImgEl.textContent = `Box (Image): ${Math.round(expandedPhysicalBox.width)} × ${Math.round(expandedPhysicalBox.height)} (+16px margin)`;
    }
    if (this.previewScaleEl) {
      this.previewScaleEl.textContent = `Scale: ${scaleX.toFixed(2)}× (DPR: ${dpr.toFixed(2)})`;
    }

    this.previewPanel.classList.remove('hidden');
  }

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
    this.renderTestPreview();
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

    // Prevent other keys from leaking to the underlying webpage (e.g. YouTube Space)
    event.preventDefault();
    event.stopPropagation();
  };

  private onKeyUp = (event: KeyboardEvent): void => {
    if (event.altKey && event.shiftKey && event.key.toLowerCase() === 's') {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  private bindEvents(): void {
    this.selectionCanvas?.addEventListener('pointerdown', this.onPointerDown);
    this.selectionCanvas?.addEventListener('pointermove', this.onPointerMove);
    this.selectionCanvas?.addEventListener('pointerup', this.onPointerEnd);
    this.selectionCanvas?.addEventListener('pointercancel', this.onPointerEnd);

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
