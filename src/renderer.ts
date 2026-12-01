import './index.css';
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
} from './geometry/geometry';
import type { CapturePayload } from './platform/types';

export interface CaptureDimensions {
  physicalWidth: number;
  physicalHeight: number;
  scaleFactor: number;
  devicePixelRatio: number;
  displayWidth: number;
  displayHeight: number;
}

export interface SelectionState {
  active: boolean;
  polygon: Point[];
  physicalPolygon: Point[];
  cssBoundingBox: BoundingBox;
  physicalBoundingBox: BoundingBox;
  expandedPhysicalBox: BoundingBox;
}

const captureImage = document.getElementById(
  'capture-image',
) as HTMLImageElement | null;
const selectionCanvas = document.getElementById(
  'selection-canvas',
) as HTMLCanvasElement | null;
const resultPanel = document.getElementById('result-panel');
const cropPreviewCanvas = document.getElementById(
  'crop-preview-canvas',
) as HTMLCanvasElement | null;
const ocrStatusText = document.getElementById('ocr-status-text');
const ocrTimingText = document.getElementById('ocr-timing-text');
const copyBtn = document.getElementById('copy-btn') as HTMLButtonElement | null;
const copyBtnText = document.getElementById('copy-btn-text');
const extractedTextArea = document.getElementById(
  'extracted-text-area',
) as HTMLTextAreaElement | null;
const badgeKeys = document.getElementById('badge-keys');

let ctx: CanvasRenderingContext2D | null = null;
if (selectionCanvas) {
  ctx = selectionCanvas.getContext('2d');
}

// Global state
let captureDimensions: CaptureDimensions = {
  physicalWidth: 0,
  physicalHeight: 0,
  scaleFactor: 1,
  devicePixelRatio: window.devicePixelRatio || 1,
  displayWidth: window.innerWidth,
  displayHeight: window.innerHeight,
};

let selectionState: SelectionState = {
  active: false,
  polygon: [],
  physicalPolygon: [],
  cssBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
  physicalBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
  expandedPhysicalBox: { x: 0, y: 0, width: 0, height: 0 },
};

// Drawing state
let isDrawing = false;
let currentPoints: Point[] = [];
let isShiftMode = false;
let activePointerId: number | null = null;
let animFrameId: number | null = null;

// Expose on window for testing and subsequent pipeline stages
(window as unknown as { captureDimensions: CaptureDimensions }).captureDimensions =
  captureDimensions;
(window as unknown as { selectionState: SelectionState }).selectionState =
  selectionState;

/**
 * Sizes the selection canvas to window dimensions scaled with devicePixelRatio.
 */
function resizeCanvas(): void {
  if (!selectionCanvas || !ctx) {
    return;
  }
  const dpr = window.devicePixelRatio || 1;
  const width = window.innerWidth;
  const height = window.innerHeight;

  selectionCanvas.width = Math.round(width * dpr);
  selectionCanvas.height = Math.round(height * dpr);
  ctx.setTransform(1, 0, 0, 1, 0, 0); // Reset transform
  ctx.scale(dpr, dpr);
}

window.addEventListener('resize', () => {
  resizeCanvas();
  if (selectionState.active) {
    renderFinalSelection();
  }
});

/**
 * FR-CAP-2: Display the frozen screen capture in the overlay.
 */
function displayCapture(payload: CapturePayload): void {
  if (!captureImage) {
    return;
  }

  captureDimensions = {
    physicalWidth: payload.display.physicalWidth,
    physicalHeight: payload.display.physicalHeight,
    scaleFactor: payload.display.scaleFactor,
    devicePixelRatio: window.devicePixelRatio || 1,
    displayWidth: payload.display.bounds.width,
    displayHeight: payload.display.bounds.height,
  };
  (window as unknown as { captureDimensions: CaptureDimensions }).captureDimensions =
    captureDimensions;

  captureImage.src = payload.dataUrl;
  captureImage.style.display = 'block';

  if (badgeKeys) {
    if (payload.activeHotkey) {
      badgeKeys.innerHTML = `Draw a shape around anything · Hold <kbd>Shift</kbd> for rect · <kbd>${payload.activeHotkey}</kbd> or <kbd>Esc</kbd> to exit`;
    } else {
      badgeKeys.innerHTML = `Draw a shape around anything · Hold <kbd>Shift</kbd> for rect · <kbd>Esc</kbd> to exit`;
    }
  }

  resizeCanvas();
}

/**
 * FR-CAP-4: Discard capture from renderer memory.
 */
function clearCapture(): void {
  clearSelection();
  if (!captureImage) {
    return;
  }
  captureImage.src = '';
  captureImage.style.display = 'none';
}

let activeOcrSessionId = 0;

/**
 * Clears active selection, canvas overlay, and OCR result panel.
 */
function clearSelection(): void {
  activeOcrSessionId++;
  selectionState = {
    active: false,
    polygon: [],
    physicalPolygon: [],
    cssBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
    physicalBoundingBox: { x: 0, y: 0, width: 0, height: 0 },
    expandedPhysicalBox: { x: 0, y: 0, width: 0, height: 0 },
  };
  (window as unknown as { selectionState: SelectionState }).selectionState =
    selectionState;

  if (ctx && selectionCanvas) {
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  }

  if (resultPanel) {
    resultPanel.classList.add('hidden');
  }
  if (extractedTextArea) {
    extractedTextArea.value = '';
  }
}

/**
 * FR-SEL-2: Draws the in-progress stroke with smooth outline and soft cyan glow.
 * Runs at 60 fps via requestAnimationFrame.
 */
function renderActiveStroke(): void {
  if (!ctx || currentPoints.length === 0) {
    return;
  }

  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = '#00f0ff';
  ctx.shadowBlur = 12;

  ctx.beginPath();

  if (isShiftMode && currentPoints.length >= 2) {
    // FR-SEL-6: Rectangle mode preview
    const start = currentPoints[0];
    const current = currentPoints[currentPoints.length - 1];
    const minX = Math.min(start.x, current.x);
    const minY = Math.min(start.y, current.y);
    const width = Math.abs(current.x - start.x);
    const height = Math.abs(current.y - start.y);
    ctx.strokeRect(minX, minY, width, height);
  } else {
    // FR-SEL-2: Freehand outline preview
    ctx.moveTo(currentPoints[0].x, currentPoints[0].y);
    for (let i = 1; i < currentPoints.length; i++) {
      ctx.lineTo(currentPoints[i].x, currentPoints[i].y);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function requestActiveStrokeRender(): void {
  if (animFrameId !== null) {
    return;
  }
  animFrameId = requestAnimationFrame(() => {
    animFrameId = null;
    renderActiveStroke();
  });
}

/**
 * FR-SEL-5, FR-SEL-10: Renders the completed selection:
 * - Dims the area outside the shape a bit more using 'evenodd' rule.
 * - Draws glowing outline around the selected shape.
 */
function renderFinalSelection(): void {
  if (!ctx || selectionState.polygon.length < 3) {
    return;
  }

  const polygon = selectionState.polygon;
  const width = window.innerWidth;
  const height = window.innerHeight;

  ctx.clearRect(0, 0, width, height);

  // 1. Dim the area outside the shape a bit more (evenodd cutout)
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height); // Outer screen rect
  ctx.moveTo(polygon[0].x, polygon[0].y); // Inner polygon
  for (let i = 1; i < polygon.length; i++) {
    ctx.lineTo(polygon[i].x, polygon[i].y);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.35)'; // Additional darkening for exterior
  ctx.fill('evenodd');
  ctx.restore();

  // 2. Stroke the polygon outline with a soft cyan glow
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = '#00f0ff';
  ctx.shadowBlur = 14;

  ctx.beginPath();
  ctx.moveTo(polygon[0].x, polygon[0].y);
  for (let i = 1; i < polygon.length; i++) {
    ctx.lineTo(polygon[i].x, polygon[i].y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

/**
 * Requirement 6: Displays thumbnail of selection cropped to polygon with transparent exterior.
 */
function renderCropThumbnail(): void {
  if (
    !cropPreviewCanvas ||
    !captureImage ||
    selectionState.polygon.length < 3 ||
    captureImage.naturalWidth <= 0
  ) {
    return;
  }

  const { cssBoundingBox, polygon, physicalBoundingBox } = selectionState;
  const pCtx = cropPreviewCanvas.getContext('2d');
  if (!pCtx) {
    return;
  }

  const targetW = cropPreviewCanvas.width;
  const targetH = cropPreviewCanvas.height;
  pCtx.clearRect(0, 0, targetW, targetH);

  const srcW = Math.max(1, physicalBoundingBox.width);
  const srcH = Math.max(1, physicalBoundingBox.height);
  const scale = Math.min(targetW / srcW, targetH / srcH);
  const destW = Math.max(1, srcW * scale);
  const destH = Math.max(1, srcH * scale);
  const destX = (targetW - destW) / 2;
  const destY = (targetH - destH) / 2;

  pCtx.save();
  pCtx.beginPath();
  const scaleFactor = captureDimensions.scaleFactor || 1;
  const startX = destX + (polygon[0].x - cssBoundingBox.x) * scaleFactor * scale;
  const startY = destY + (polygon[0].y - cssBoundingBox.y) * scaleFactor * scale;
  pCtx.moveTo(startX, startY);
  for (let i = 1; i < polygon.length; i++) {
    const px = destX + (polygon[i].x - cssBoundingBox.x) * scaleFactor * scale;
    const py = destY + (polygon[i].y - cssBoundingBox.y) * scaleFactor * scale;
    pCtx.lineTo(px, py);
  }
  pCtx.closePath();
  pCtx.clip();

  pCtx.drawImage(
    captureImage,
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
 * Requirement 6: Positions result panel next to selection, clamped inside viewport.
 */
function positionResultPanel(cssBox: BoundingBox): void {
  if (!resultPanel) {
    return;
  }

  const panelWidth = 360;
  const panelHeight = 220;
  const margin = 14;
  const screenWidth = window.innerWidth;
  const screenHeight = window.innerHeight;

  // Try placing to the right of the selection
  let x = cssBox.x + cssBox.width + margin;
  let y = cssBox.y;

  // If overflows right side, try placing to the left
  if (x + panelWidth > screenWidth - margin) {
    x = cssBox.x - panelWidth - margin;
  }

  // If overflows left as well, place below or above
  if (x < margin) {
    x = Math.max(margin, Math.min(screenWidth - panelWidth - margin, cssBox.x));
    y = cssBox.y + cssBox.height + margin;
    if (y + panelHeight > screenHeight - margin) {
      y = cssBox.y - panelHeight - margin;
    }
  }

  // Final viewport clamping: never off-screen
  x = Math.max(margin, Math.min(screenWidth - panelWidth - margin, x));
  y = Math.max(margin, Math.min(screenHeight - panelHeight - margin, y));

  resultPanel.style.left = `${Math.round(x)}px`;
  resultPanel.style.top = `${Math.round(y)}px`;
}

/**
 * FR-OCR-1..4, NFR-PR-1: Executes local OCR off UI thread with in-memory crop.
 */
async function executeOcrForSelection(): Promise<void> {
  if (
    !captureImage ||
    !resultPanel ||
    !extractedTextArea ||
    selectionState.polygon.length < 3 ||
    captureImage.naturalWidth <= 0
  ) {
    return;
  }

  const sessionId = ++activeOcrSessionId;
  const { cssBoundingBox, expandedPhysicalBox, physicalPolygon } = selectionState;

  positionResultPanel(cssBoundingBox);
  renderCropThumbnail();

  if (ocrStatusText) {
    ocrStatusText.textContent = 'Reading text...';
  }
  if (ocrTimingText) {
    ocrTimingText.textContent = '';
  }
  extractedTextArea.value = '';
  extractedTextArea.placeholder = 'Reading text...';
  extractedTextArea.disabled = true;

  if (copyBtn && copyBtnText) {
    copyBtn.disabled = true;
    copyBtn.classList.remove('copied');
    copyBtnText.textContent = 'Copy';
  }

  resultPanel.classList.remove('hidden');

  try {
    const cropWidth = Math.max(1, Math.round(expandedPhysicalBox.width));
    const cropHeight = Math.max(1, Math.round(expandedPhysicalBox.height));

    // FR-OCR-3: If crop is small (text height under ~30px), upscale 2x to 3x before OCR
    let ocrScale = 1;
    if (cropHeight < 35 || cropWidth < 50) {
      ocrScale = 3;
    } else if (cropHeight < 70) {
      ocrScale = 2;
    }

    const canvasW = cropWidth * ocrScale;
    const canvasH = cropHeight * ocrScale;

    // In-memory offscreen canvas (zero disk I/O)
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = canvasW;
    cropCanvas.height = canvasH;
    const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
    if (!cropCtx) {
      throw new Error('Failed to get offscreen 2D canvas context.');
    }

    cropCtx.imageSmoothingEnabled = true;
    cropCtx.imageSmoothingQuality = 'high';
    cropCtx.drawImage(
      captureImage,
      expandedPhysicalBox.x,
      expandedPhysicalBox.y,
      cropWidth,
      cropHeight,
      0,
      0,
      canvasW,
      canvasH,
    );

    // FR-OCR-3: Convert to grayscale
    const imgData = cropCtx.getImageData(0, 0, canvasW, canvasH);
    const d = imgData.data;
    for (let i = 0; i < d.length; i += 4) {
      const gray = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      d[i] = gray;
      d[i + 1] = gray;
      d[i + 2] = gray;
    }
    cropCtx.putImageData(imgData, 0, 0);

    const cropDataUrl = cropCanvas.toDataURL('image/png');

    // Run OCR via IPC off the UI thread
    const result = await window.electronAPI.recognizeText({
      cropDataUrl,
      physicalPolygon,
      cropOffset: { x: expandedPhysicalBox.x, y: expandedPhysicalBox.y },
      scale: ocrScale,
    });

    // Discard stale result if user cleared or drew another selection
    if (sessionId !== activeOcrSessionId || !selectionState.active) {
      return;
    }

    extractedTextArea.disabled = false;
    extractedTextArea.value = result.text;

    if (result.text.length > 0) {
      if (ocrStatusText) {
        ocrStatusText.textContent = `Found ${result.wordCount} word${result.wordCount === 1 ? '' : 's'}`;
      }
      if (ocrTimingText) {
        ocrTimingText.textContent = `${result.durationMs}ms`;
      }
      if (copyBtn) {
        copyBtn.disabled = false;
      }
      // Focus textarea and select text so user can easily edit or copy
      extractedTextArea.focus();
      extractedTextArea.select();
    } else {
      if (ocrStatusText) {
        ocrStatusText.textContent = 'No text found';
      }
      if (ocrTimingText) {
        ocrTimingText.textContent = `${result.durationMs}ms`;
      }
      extractedTextArea.placeholder = 'No text detected in selection';
      if (copyBtn) {
        copyBtn.disabled = true;
      }
    }
  } catch (error) {
    if (sessionId !== activeOcrSessionId) {
      return;
    }
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error('[DrawSearch] OCR failed:', errorMsg);

    if (errorMsg.includes('OCR engine failed to start')) {
      if (ocrStatusText) {
        ocrStatusText.textContent = 'OCR engine failed to start';
      }
      extractedTextArea.placeholder = 'OCR engine failed to start';
    } else {
      if (ocrStatusText) {
        ocrStatusText.textContent = 'OCR error';
      }
      extractedTextArea.placeholder = 'Failed to recognize text';
    }
    extractedTextArea.disabled = false;
  }
}

/**
 * FR-CPY-1: Copies extracted text to clipboard and closes overlay.
 */
async function copyExtractedText(): Promise<void> {
  if (!extractedTextArea) {
    return;
  }
  const text = extractedTextArea.value;
  if (!text) {
    return;
  }

  try {
    if (window.electronAPI?.copyToClipboard) {
      await window.electronAPI.copyToClipboard(text);
    } else {
      await navigator.clipboard.writeText(text);
    }

    if (copyBtn && copyBtnText) {
      copyBtn.classList.add('copied');
      copyBtnText.textContent = '✓ Copied!';
    }

    // Small delay so user sees feedback, then close overlay
    setTimeout(() => {
      clearCapture();
      window.electronAPI?.closeOverlay();
    }, 320);
  } catch (err) {
    console.error('[DrawSearch] Copy failed:', err);
  }
}

/**
 * Finalizes drawn shape into polygon and bounding box.
 */
function finalizeSelection(rawPolygon: Point[]): void {
  const cssBoundingBox = computeBoundingBox(rawPolygon);
  const scaleFactor = captureDimensions.scaleFactor || 1;

  // Convert to physical image pixels
  const physicalBoundingBox = cssToImageBoundingBox(
    cssBoundingBox,
    scaleFactor,
  );

  // FR-SEL-10: Add 16px margin clamped to image boundaries
  const expandedPhysicalBox = expandBoundingBox(
    physicalBoundingBox,
    16,
    captureDimensions.physicalWidth,
    captureDimensions.physicalHeight,
  );

  selectionState = {
    active: true,
    polygon: rawPolygon,
    physicalPolygon: cssToImagePolygon(rawPolygon, scaleFactor),
    cssBoundingBox,
    physicalBoundingBox,
    expandedPhysicalBox,
  };
  (window as unknown as { selectionState: SelectionState }).selectionState =
    selectionState;

  renderFinalSelection();
  void executeOcrForSelection();
}

/**
 * Setup Pointer Events on selection canvas.
 * Supports mouse, pen, touch seamlessly (FR-SEL-1).
 */
function setupPointerEvents(): void {
  if (!selectionCanvas) {
    return;
  }

  selectionCanvas.addEventListener('pointerdown', (e: PointerEvent) => {
    // Left button or primary touch/pen
    if (e.button !== 0) {
      return;
    }

    // Requirement 7: Starting a new drag clears previous selection
    if (selectionState.active) {
      clearSelection();
    }

    isDrawing = true;
    activePointerId = e.pointerId;
    isShiftMode = e.shiftKey;
    currentPoints = [{ x: e.clientX, y: e.clientY }];

    try {
      selectionCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if capture fails
    }

    requestActiveStrokeRender();
  });

  selectionCanvas.addEventListener('pointermove', (e: PointerEvent) => {
    if (!isDrawing || activePointerId !== e.pointerId) {
      return;
    }

    isShiftMode = e.shiftKey;
    currentPoints.push({ x: e.clientX, y: e.clientY });
    requestActiveStrokeRender();
  });

  const onPointerEnd = (e: PointerEvent) => {
    if (!isDrawing || activePointerId !== e.pointerId) {
      return;
    }

    isDrawing = false;
    activePointerId = null;

    try {
      selectionCanvas.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    // FR-SEL-3: Ignore accidental tiny shapes under 10px
    if (isTinyShape(currentPoints, 10)) {
      clearSelection();
      currentPoints = [];
      return;
    }

    let finalPolygon: Point[];

    if (isShiftMode && currentPoints.length >= 2) {
      // FR-SEL-6: Rectangle mode
      finalPolygon = createRectanglePolygon(
        currentPoints[0],
        currentPoints[currentPoints.length - 1],
      );
    } else {
      // FR-SEL-3: Smooth path with Chaikin algorithm and auto-close
      finalPolygon = autoClosePolygon(smoothPath(currentPoints, 2));
    }

    currentPoints = [];
    finalizeSelection(finalPolygon);
  };

  selectionCanvas.addEventListener('pointerup', onPointerEnd);
  selectionCanvas.addEventListener('pointercancel', onPointerEnd);
}

setupPointerEvents();

if (copyBtn) {
  copyBtn.addEventListener('click', () => {
    void copyExtractedText();
  });
}

/**
 * FR-ACT-6, FR-ACB-3: Keyboard handling
 * - Requirement 7: Enter or Ctrl+C in the panel copies the text, then closes the overlay.
 * - Requirement 7: Esc first clears active selection, then closes the overlay.
 * - Call event.preventDefault() so no keystrokes leak to apps underneath.
 */
window.addEventListener(
  'keydown',
  (event: KeyboardEvent) => {
    // Esc: first clears selection, then closes overlay
    if (event.key === 'Escape') {
      event.preventDefault();
      if (selectionState.active) {
        clearSelection();
      } else {
        clearCapture();
        window.electronAPI?.closeOverlay();
      }
      return;
    }

    const isPanelActive =
      selectionState.active &&
      resultPanel &&
      !resultPanel.classList.contains('hidden');

    if (isPanelActive) {
      // Enter in panel copies text and closes overlay (Shift+Enter inserts newline in textarea)
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void copyExtractedText();
        return;
      }

      // Ctrl+C / Cmd+C in panel copies text and closes overlay
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        event.preventDefault();
        void copyExtractedText();
        return;
      }

      // Allow typing and editing inside the textarea
      if (event.target === extractedTextArea) {
        return;
      }
    }

    // Prevent unhandled keys from propagating
    event.preventDefault();
  },
  { capture: true },
);

window.addEventListener(
  'keyup',
  (event: KeyboardEvent) => {
    if (event.target === extractedTextArea) {
      return;
    }
    event.preventDefault();
  },
  { capture: true },
);

// Setup IPC event listeners
if (window.electronAPI) {
  window.electronAPI.onDisplayCapture((payload) => {
    displayCapture(payload);
  });

  window.electronAPI.onClearCapture(() => {
    clearCapture();
  });

  window.electronAPI
    .getCurrentCapture()
    .then((payload) => {
      if (payload) {
        displayCapture(payload);
      }
    })
    .catch((err) => {
      console.error('[DrawSearch] Error fetching initial capture:', err);
    });
}
