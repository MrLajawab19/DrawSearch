import { app } from 'electron';
import path from 'node:path';
import { createWorker, type Worker } from 'tesseract.js';
import type { Point } from '../geometry/geometry';
import {
  filterWordsByPolygon,
  reconstructVisualLayout,
  type OcrWord,
} from './layout';

let ocrWorker: Worker | null = null;
let isInitializing = false;

/**
 * Returns offline Tesseract bundle paths based on whether app is packaged or in dev.
 */
function getTesseractAssetsPaths() {
  const isPackaged = typeof app !== 'undefined' && app?.isPackaged;
  const baseDir = isPackaged
    ? path.join(process.resourcesPath, 'assets', 'tesseract')
    : path.join(process.cwd(), 'assets', 'tesseract');

  return {
    workerPath: path.join(baseDir, 'src', 'worker-script', 'node', 'index.js'),
    corePath: path.join(baseDir, 'tesseract-core.wasm.js'),
    langPath: path.join(baseDir, 'tessdata'),
  };
}

/**
 * FR-OCR-1, FR-OCR-4: Initializes the offline OCR worker once at app startup and reuses it.
 */
export async function initOcrWorker(): Promise<void> {
  if (ocrWorker || isInitializing) {
    return;
  }
  isInitializing = true;
  try {
    const paths = getTesseractAssetsPaths();
    console.log('[DrawSearch] Initializing local OCR worker (offline)...');
    const start = Date.now();

    ocrWorker = await createWorker('eng', 1, {
      workerPath: paths.workerPath,
      corePath: paths.corePath,
      langPath: paths.langPath,
      cacheMethod: 'none',
      gzip: false,
    });

    console.log(
      `[DrawSearch] Local OCR worker initialized in ${Date.now() - start}ms`,
    );
  } catch (err) {
    console.error('[DrawSearch] Failed to initialize OCR worker:', err);
  } finally {
    isInitializing = false;
  }
}

export interface OcrRequestPayload {
  cropDataUrl: string; // in-memory data URL of the cropped area
  physicalPolygon: Point[];
  cropOffset: { x: number; y: number };
  scale: number; // e.g. 1, 2, or 3 if upscaled
}

export interface OcrResult {
  text: string;
  wordCount: number;
  durationMs: number;
}

/**
 * Executes OCR on the cropped selection off the UI thread and reconstructs visual text.
 *
 * Implements:
 * - FR-OCR-1: Local OCR returning per-word bounding boxes and confidence.
 * - FR-OCR-2: Polygon center-point filtering.
 * - FR-OCR-3: Visual layout reconstruction and code indentation.
 * - NFR-PR-1: Zero disk I/O, zero network calls. Logs OCR duration in ms.
 */
export async function recognizeSelection(
  payload: OcrRequestPayload,
): Promise<OcrResult> {
  if (!ocrWorker) {
    await initOcrWorker();
  }
  if (!ocrWorker) {
    throw new Error('OCR worker could not be initialized.');
  }

  const startTime = Date.now();

  // Convert in-memory base64 Data URL to Buffer (no disk write)
  const base64Data = payload.cropDataUrl.replace(/^data:image\/\w+;base64,/, '');
  const imageBuffer = Buffer.from(base64Data, 'base64');

  // Run recognition in worker thread
  const result = await ocrWorker.recognize(imageBuffer);
  const durationMs = Date.now() - startTime;

  // Requirement 8: Add log line showing OCR time in milliseconds
  console.log(`[DrawSearch] OCR completed in ${durationMs}ms`);

  // Map words back to physical image pixels if upscaled
  const scale = payload.scale || 1;
  const rawWords = result.data.words || [];

  const mappedWords: OcrWord[] = rawWords.map((w) => {
    const x0 = w.bbox.x0 / scale;
    const y0 = w.bbox.y0 / scale;
    const x1 = w.bbox.x1 / scale;
    const y1 = w.bbox.y1 / scale;

    return {
      text: w.text,
      confidence: w.confidence,
      bbox: {
        x0: payload.cropOffset.x + x0,
        y0: payload.cropOffset.y + y0,
        x1: payload.cropOffset.x + x1,
        y1: payload.cropOffset.y + y1,
      },
    };
  });

  // FR-OCR-2: Keep only words whose center point is inside the physical polygon
  const filteredWords = filterWordsByPolygon(
    mappedWords,
    payload.physicalPolygon,
  );

  // FR-OCR-3: Visual layout ordering
  const text = reconstructVisualLayout(filteredWords);

  return {
    text: text.trim(),
    wordCount: filteredWords.length,
    durationMs,
  };
}

/**
 * Cleanly terminates the OCR worker on application quit.
 */
export async function terminateOcrWorker(): Promise<void> {
  if (ocrWorker) {
    try {
      await ocrWorker.terminate();
    } catch {
      // Ignore
    }
    ocrWorker = null;
  }
}
