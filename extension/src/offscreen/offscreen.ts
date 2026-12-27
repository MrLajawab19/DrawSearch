import { createWorker, PSM, type Worker } from 'tesseract.js';
import type { OcrWord } from '../shared/layout';
import type { ExtensionMessage, OcrMessageResponse } from '../shared/messages';

let ocrWorker: Worker | null = null;
let isOcrAvailable = false;
let initFailedPermanently = false;
let initErrorReason: string | null = null;
let initPromise: Promise<boolean> | null = null;
let currentWorkerParamKey = '3:0';

const DEFAULT_USER_DEFINED_DPI = '300';

async function attemptCreateWorker(): Promise<Worker> {
  const workerPath = chrome.runtime.getURL('ocr/worker.min.js');
  const corePath = chrome.runtime.getURL('ocr');
  const langPath = chrome.runtime.getURL('ocr/tessdata');

  let rejectInit: ((err: Error) => void) | null = null;
  let earlyErrorMsg: string | null = null;

  const initFailurePromise = new Promise<never>((_resolve, reject) => {
    rejectInit = reject;
  });

  const workerOptions = {
    workerPath,
    corePath,
    langPath,
    gzip: false,
    cacheMethod: 'none' as const,
    workerBlobURL: false,
    errorHandler: (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[DrawSearch Offscreen] Tesseract errorHandler:', msg);
      if (rejectInit) {
        rejectInit(new Error(msg));
        rejectInit = null;
      } else {
        earlyErrorMsg = msg;
      }
    },
  };

  if (earlyErrorMsg) {
    throw new Error(earlyErrorMsg);
  }

  const worker = await Promise.race([
    createWorker('eng', 1, workerOptions),
    initFailurePromise,
  ]);
  rejectInit = null;

  await worker.setParameters({
    tessedit_pageseg_mode: PSM.AUTO,
    user_defined_dpi: DEFAULT_USER_DEFINED_DPI,
  });

  return worker;
}

/**
 * FR-OCR-1, FR-OCR-4: Lazily initializes and reuses a single local offline Tesseract worker.
 * Retries once on failure before marking OCR unavailable.
 */
async function ensureOcrWorker(): Promise<boolean> {
  if (ocrWorker && isOcrAvailable) {
    return true;
  }
  if (initFailedPermanently) {
    return false;
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    const start = performance.now();

    // Attempt 1
    try {
      ocrWorker = await attemptCreateWorker();
      currentWorkerParamKey = '3:0';
      isOcrAvailable = true;
      initFailedPermanently = false;
      initErrorReason = null;
      console.debug(
        `[DrawSearch Offscreen] OCR worker initialized in ${Math.round(performance.now() - start)}ms`,
      );
      return true;
    } catch (err1) {
      console.warn(
        '[DrawSearch Offscreen] First OCR init attempt failed, retrying once:',
        err1,
      );
      if (ocrWorker) {
        try {
          await ocrWorker.terminate();
        } catch {
          // Ignore termination error
        }
        ocrWorker = null;
      }
    }

    // Attempt 2 (retry once)
    try {
      ocrWorker = await attemptCreateWorker();
      currentWorkerParamKey = '3:0';
      isOcrAvailable = true;
      initFailedPermanently = false;
      initErrorReason = null;
      console.debug(
        `[DrawSearch Offscreen] OCR worker initialized on retry in ${Math.round(performance.now() - start)}ms`,
      );
      return true;
    } catch (err2) {
      isOcrAvailable = false;
      initFailedPermanently = true;
      initErrorReason = err2 instanceof Error ? err2.message : String(err2);
      console.error(
        '[DrawSearch Offscreen] OCR worker init failed after retry:',
        initErrorReason,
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

async function runOcr(
  cropDataUrl: string,
  psm: 3 | 6 | 11 = 3,
  preserveInterwordSpaces = false,
): Promise<OcrMessageResponse> {
  const ready = await ensureOcrWorker();
  if (!ready || !ocrWorker) {
    return {
      ok: false,
      initFailed: true,
      error: initErrorReason || 'Unknown initialization error',
    };
  }

  const start = performance.now();
  try {
    const paramKey = `${psm}:${preserveInterwordSpaces ? '1' : '0'}`;
    if (paramKey !== currentWorkerParamKey) {
      await ocrWorker.setParameters({
        tessedit_pageseg_mode:
          psm === 11
            ? PSM.SPARSE_TEXT
            : psm === 6
              ? PSM.SINGLE_BLOCK
              : PSM.AUTO,
        user_defined_dpi: DEFAULT_USER_DEFINED_DPI,
        preserve_interword_spaces: preserveInterwordSpaces ? '1' : '0',
      });
      currentWorkerParamKey = paramKey;
    }

    const result = await ocrWorker.recognize(cropDataUrl);
    const durationMs = Math.round(performance.now() - start);
    console.debug(
      `[DrawSearch] OCR (PSM ${psm}, keepSpaces=${preserveInterwordSpaces}) completed in ${durationMs}ms`,
    );

    const words: OcrWord[] = (result.data.words || []).map((w) => ({
      text: w.text,
      confidence: w.confidence,
      bbox: {
        x0: w.bbox.x0,
        y0: w.bbox.y0,
        x1: w.bbox.x1,
        y1: w.bbox.y1,
      },
    }));

    return {
      ok: true,
      words,
      durationMs,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[DrawSearch Offscreen] OCR recognize() failed:', message);
    return {
      ok: false,
      initFailed: false,
      error: message,
    };
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: ExtensionMessage,
    _sender,
    sendResponse: (response: OcrMessageResponse) => void,
  ) => {
    if (!('target' in message) || message.target !== 'offscreen') {
      return false;
    }

    if (message.type === 'DRAWSEARCH_OFFSCREEN_OCR') {
      void runOcr(
        message.cropDataUrl,
        message.psm ?? 3,
        Boolean(message.preserveInterwordSpaces),
      ).then(sendResponse);
      return true;
    }

    return false;
  },
);
