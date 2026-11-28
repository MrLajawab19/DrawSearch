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
const testPreviewPanel = document.getElementById('test-preview-panel');
const previewCanvas = document.getElementById(
  'preview-canvas',
) as HTMLCanvasElement | null;
const previewPoints = document.getElementById('preview-points');
const previewBoxCss = document.getElementById('preview-box-css');
const previewBoxImg = document.getElementById('preview-box-img');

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

/**
 * Clears active selection, canvas overlay, and test preview.
 */
function clearSelection(): void {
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

  if (testPreviewPanel) {
    testPreviewPanel.classList.add('hidden');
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
 * Requirement 6: Displays test preview panel in corner with cropped selection
 * where pixels outside the shape are rendered transparent.
 */
function renderTestPreview(): void {
  if (
    !previewCanvas ||
    !testPreviewPanel ||
    !captureImage ||
    selectionState.polygon.length < 3
  ) {
    return;
  }

  const { cssBoundingBox, polygon, physicalBoundingBox, expandedPhysicalBox } =
    selectionState;

  if (cssBoundingBox.width <= 0 || cssBoundingBox.height <= 0) {
    return;
  }

  // Size preview canvas to CSS bounding box
  const pw = Math.max(1, Math.round(cssBoundingBox.width));
  const ph = Math.max(1, Math.round(cssBoundingBox.height));
  previewCanvas.width = pw;
  previewCanvas.height = ph;

  const pCtx = previewCanvas.getContext('2d');
  if (!pCtx) {
    return;
  }

  pCtx.clearRect(0, 0, pw, ph);

  // Clip preview to polygon relative to the bounding box origin
  pCtx.save();
  pCtx.beginPath();
  pCtx.moveTo(polygon[0].x - cssBoundingBox.x, polygon[0].y - cssBoundingBox.y);
  for (let i = 1; i < polygon.length; i++) {
    pCtx.lineTo(
      polygon[i].x - cssBoundingBox.x,
      polygon[i].y - cssBoundingBox.y,
    );
  }
  pCtx.closePath();
  pCtx.clip();

  // Draw slice from the full frozen capture image
  if (captureImage.naturalWidth > 0 && captureImage.naturalHeight > 0) {
    pCtx.drawImage(
      captureImage,
      physicalBoundingBox.x,
      physicalBoundingBox.y,
      physicalBoundingBox.width,
      physicalBoundingBox.height,
      0,
      0,
      pw,
      ph,
    );
  }
  pCtx.restore();

  // Update metadata labels
  if (previewPoints) {
    previewPoints.textContent = `Points: ${polygon.length}`;
  }
  if (previewBoxCss) {
    previewBoxCss.textContent = `Box (CSS): ${Math.round(cssBoundingBox.width)} × ${Math.round(cssBoundingBox.height)}`;
  }
  if (previewBoxImg) {
    previewBoxImg.textContent = `Box (Image): ${Math.round(expandedPhysicalBox.width)} × ${Math.round(expandedPhysicalBox.height)} (+16px margin)`;
  }

  testPreviewPanel.classList.remove('hidden');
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
  renderTestPreview();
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

/**
 * FR-ACT-6: Keyboard handling
 * - Requirement 7: Esc first clears active selection; second Esc closes overlay.
 * - Call event.preventDefault() so no keystrokes leak to apps underneath.
 */
window.addEventListener(
  'keydown',
  (event: KeyboardEvent) => {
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
    // Prevent unhandled keys from propagating
    event.preventDefault();
  },
  { capture: true },
);

window.addEventListener(
  'keyup',
  (event: KeyboardEvent) => {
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
