import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { createWorker, type Worker } from 'tesseract.js';
import type { Point } from '../geometry/geometry';
import {
  filterWordsByPolygon,
  reconstructVisualLayout,
  type OcrWord,
} from './layout';

let ocrWorker: Worker | null = null;
let isOcrAvailable = false;
let ocrInitError: string | null = null;
let initFailedPermanently = false;
let initPromise: Promise<boolean> | null = null;

/**
 * Returns offline Tesseract bundle paths based on whether app is packaged or in dev.
 */
export function getTesseractAssetsPaths() {
  const isPackaged = typeof app !== 'undefined' && app?.isPackaged;
  const baseDir = isPackaged
    ? path.join(process.resourcesPath, 'assets', 'tesseract')
    : path.join(process.cwd(), 'assets', 'tesseract');

  return {
    workerPath: path.resolve(baseDir, 'src', 'worker-script', 'node', 'index.js'),
    corePath: path.resolve(baseDir, 'tesseract-core.wasm.js'),
    langPath: path.resolve(baseDir, 'tessdata'),
  };
}

async function attemptCreateWorker(): Promise<Worker> {
  const paths = getTesseractAssetsPaths();
  const workerExists = fs.existsSync(paths.workerPath);
  const coreExists = fs.existsSync(paths.corePath);
  const langExists = fs.existsSync(paths.langPath);
  const langFileExists = fs.existsSync(
    path.join(paths.langPath, 'eng.traineddata'),
  );

  let rejectInit: ((err: Error) => void) | null = null;
  let earlyErrorMsg: string | null = null;

  const workerOptions = {
    workerPath: paths.workerPath,
    corePath: paths.corePath,
    langPath: paths.langPath,
    cacheMethod: 'none' as const,
    gzip: false,
    errorHandler: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[DrawSearch] Worker internal error:', err);
      if (rejectInit) {
        rejectInit(new Error(msg));
        rejectInit = null;
      } else {
        earlyErrorMsg = msg;
      }
    },
  };

  // Requirement 1: Log exact values, types, options, and existence
  console.log('[DrawSearch] OCR worker init configuration:');
  console.log(
    `  workerPath: "${paths.workerPath}" (type: ${typeof paths.workerPath}, exists: ${workerExists})`,
  );
  console.log(
    `  corePath:   "${paths.corePath}" (type: ${typeof paths.corePath}, exists: ${coreExists})`,
  );
  console.log(
    `  langPath:   "${paths.langPath}" (type: ${typeof paths.langPath}, exists: ${langExists}, eng.traineddata: ${langFileExists})`,
  );
  console.log(
    `  options:    ${JSON.stringify(
      {
        workerPath: paths.workerPath,
        corePath: paths.corePath,
        langPath: paths.langPath,
        cacheMethod: workerOptions.cacheMethod,
        gzip: workerOptions.gzip,
      },
      null,
      2,
    )}`,
  );

  if (!workerExists || !coreExists || !langFileExists) {
    throw new Error(
      `Missing OCR asset files (worker: ${workerExists}, core: ${coreExists}, eng.traineddata: ${langFileExists})`,
    );
  }

  const initFailurePromise = new Promise<never>((_resolve, reject) => {
    rejectInit = reject;
  });

  if (earlyErrorMsg) {
    throw new Error(earlyErrorMsg);
  }

  const worker = await Promise.race([
    createWorker('eng', 1, workerOptions),
    initFailurePromise,
  ]);
  rejectInit = null;

  // Requirement 3: Listen for worker error events
  const underlyingWorker = (
    worker as unknown as {
      worker?: { on?: (event: string, cb: (err: unknown) => void) => void };
    }
  ).worker;
  if (underlyingWorker && typeof underlyingWorker.on === 'function') {
    underlyingWorker.on('error', (err: unknown) => {
      console.error('[DrawSearch] OCR worker thread emitted error event:', err);
      isOcrAvailable = false;
      ocrInitError = err instanceof Error ? err.message : String(err);
    });
  }

  return worker;
}

/**
 * FR-OCR-1, FR-OCR-4: Initializes the offline OCR worker once at app startup and reuses it.
 * Implements single-retry fallback and marks OCR availability gracefully.
 */
export async function initOcrWorker(): Promise<boolean> {
  if (ocrWorker && isOcrAvailable) {
    return true;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    console.log('[DrawSearch] Initializing local OCR worker (offline)...');
    const start = Date.now();

    // Attempt 1
    try {
      ocrWorker = await attemptCreateWorker();
      isOcrAvailable = true;
      ocrInitError = null;
      initFailedPermanently = false;
      console.log(
        `[DrawSearch] Local OCR worker initialized in ${Date.now() - start}ms`,
      );
      return true;
    } catch (err1) {
      console.warn(
        '[DrawSearch] First OCR worker init attempt failed, retrying once...',
        err1,
      );
      if (ocrWorker) {
        try {
          await ocrWorker.terminate();
        } catch {
          // Ignore termination error on failed worker
        }
        ocrWorker = null;
      }
    }

    // Attempt 2 (retry once)
    try {
      ocrWorker = await attemptCreateWorker();
      isOcrAvailable = true;
      ocrInitError = null;
      initFailedPermanently = false;
      console.log(
        `[DrawSearch] Local OCR worker initialized on retry in ${Date.now() - start}ms`,
      );
      return true;
    } catch (err2) {
      isOcrAvailable = false;
      initFailedPermanently = true;
      ocrInitError = err2 instanceof Error ? err2.message : String(err2);
      console.error(
        '[DrawSearch] OCR worker initialization failed after retry:',
        err2,
      );
      if (ocrWorker) {
        try {
          await ocrWorker.terminate();
        } catch {
          // Ignore
        }
        ocrWorker = null;
      }
      return false;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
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
  if (initPromise) {
    await initPromise;
  } else if (!ocrWorker && !initFailedPermanently) {
    await initOcrWorker();
  }
  if (!ocrWorker || !isOcrAvailable) {
    const errorMsg = `OCR engine failed to start: ${ocrInitError || 'Initialization failed'}`;
    console.error(`[DrawSearch] ${errorMsg}`);
    throw new Error(errorMsg);
  }

  const startTime = Date.now();

  // Convert in-memory base64 Data URL to Buffer (no disk write)
  const base64Data = payload.cropDataUrl.replace(/^data:image\/\w+;base64,/, '');
  const imageBuffer = Buffer.from(base64Data, 'base64');

  // Run recognition in worker thread
  let result;
  try {
    result = await ocrWorker.recognize(imageBuffer);
  } catch (recogErr) {
    console.error('[DrawSearch] Tesseract recognize() failed:', recogErr);
    throw recogErr;
  }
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
