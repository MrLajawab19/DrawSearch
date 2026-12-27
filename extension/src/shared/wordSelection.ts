/**
 * Pure word-level selection logic for Text mode (zero DOM dependencies).
 * Reuses line grouping and layout reconstruction from ./layout.
 */

import type { BoundingBox, Point } from './geometry';
import {
  estimateCharWidth,
  groupWordsIntoLines,
  reconstructVisualLayout,
  type OcrWord,
  type WordBbox,
} from './layout';
import { WORD_LOW_CONFIDENCE_THRESHOLD } from './selectionStyle';

export interface IndexedWord extends OcrWord {
  index: number;
  lineIndex: number;
  lowConfidence: boolean;
}

export interface WordSelectionRange {
  start: number;
  end: number;
}

export type WordHandleId = 'start' | 'end';

export interface WordHandleMoveResult {
  selection: WordSelectionRange;
  activeHandle: WordHandleId;
}

export interface WordHandlePositions {
  start: Point;
  end: Point;
}

/**
 * Maps OCR words into visual reading order reusing layout.ts line grouping,
 * assigning a stable word `index`, its `lineIndex`, and `lowConfidence` flag.
 */
export function orderWordsInReadingOrder(words: OcrWord[]): IndexedWord[] {
  if (words.length === 0) {
    return [];
  }

  const lines = groupWordsIntoLines(words);
  const ordered: IndexedWord[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const lineWords = lines[lineIndex].words;
    for (const word of lineWords) {
      ordered.push({
        text: word.text,
        confidence: word.confidence,
        bbox: { ...word.bbox },
        index: ordered.length,
        lineIndex,
        lowConfidence: word.confidence < WORD_LOW_CONFIDENCE_THRESHOLD,
      });
    }
  }

  return ordered;
}

function clampIndex(index: number, wordCount: number): number {
  if (wordCount <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(wordCount - 1, Math.round(index)));
}

export function selectWord(
  index: number,
  wordCount: number,
): WordSelectionRange | null {
  if (wordCount <= 0) {
    return null;
  }
  const clamped = clampIndex(index, wordCount);
  return { start: clamped, end: clamped };
}

export function selectAll(wordCount: number): WordSelectionRange | null {
  if (wordCount <= 0) {
    return null;
  }
  return { start: 0, end: wordCount - 1 };
}

export function selectLine(
  wordIndex: number,
  words: IndexedWord[],
): WordSelectionRange | null {
  if (words.length === 0) {
    return null;
  }
  const clamped = clampIndex(wordIndex, words.length);
  const targetLine = words[clamped].lineIndex;

  let start = clamped;
  while (start > 0 && words[start - 1].lineIndex === targetLine) {
    start -= 1;
  }

  let end = clamped;
  while (end + 1 < words.length && words[end + 1].lineIndex === targetLine) {
    end += 1;
  }

  return { start, end };
}

export function extendSelection(
  anchorIndex: number,
  targetIndex: number,
  wordCount: number,
): WordSelectionRange | null {
  if (wordCount <= 0) {
    return null;
  }
  const a = clampIndex(anchorIndex, wordCount);
  const b = clampIndex(targetIndex, wordCount);
  return {
    start: Math.min(a, b),
    end: Math.max(a, b),
  };
}

/**
 * Returns index of word containing `point` (with optional outward padding), or null.
 */
export function findWordIndexAtPoint(
  point: Point,
  words: IndexedWord[],
  padPx = 0,
): number | null {
  for (let i = 0; i < words.length; i++) {
    const b = words[i].bbox;
    if (
      point.x >= b.x0 - padPx &&
      point.x <= b.x1 + padPx &&
      point.y >= b.y0 - padPx &&
      point.y <= b.y1 + padPx
    ) {
      return i;
    }
  }
  return null;
}

function pointToBoxDistanceSq(point: Point, box: OcrWord['bbox']): number {
  const dx = Math.max(box.x0 - point.x, 0, point.x - box.x1);
  const dy = Math.max(box.y0 - point.y, 0, point.y - box.y1);
  return dx * dx + dy * dy;
}

/**
 * Finds the nearest word by distance to its bounding box, strongly preferring
 * words whose visual line vertically spans the pointer's Y coordinate.
 */
export function nearestWordIndex(
  point: Point,
  words: IndexedWord[],
): number | null {
  if (words.length === 0) {
    return null;
  }

  const lineBounds = new Map<number, { minY: number; maxY: number }>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const cur = lineBounds.get(w.lineIndex);
    if (!cur) {
      lineBounds.set(w.lineIndex, { minY: w.bbox.y0, maxY: w.bbox.y1 });
    } else {
      if (w.bbox.y0 < cur.minY) cur.minY = w.bbox.y0;
      if (w.bbox.y1 > cur.maxY) cur.maxY = w.bbox.y1;
    }
  }

  let bestSameLineIdx: number | null = null;
  let bestSameLineDist = Infinity;
  let bestAnyIdx = 0;
  let bestAnyDist = Infinity;

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const dist = pointToBoxDistanceSq(point, w.bbox);

    if (dist < bestAnyDist) {
      bestAnyDist = dist;
      bestAnyIdx = i;
    }

    const bounds = lineBounds.get(w.lineIndex);
    if (bounds && point.y >= bounds.minY && point.y <= bounds.maxY) {
      if (dist < bestSameLineDist) {
        bestSameLineDist = dist;
        bestSameLineIdx = i;
      }
    }
  }

  return bestSameLineIdx !== null ? bestSameLineIdx : bestAnyIdx;
}

/**
 * Moves the `'start'` or `'end'` handle toward `point`, clamping within `[0, words.length - 1]`
 * and flipping smoothly if start passes end (returning the new active handle identity).
 */
export function moveHandle(
  selection: WordSelectionRange,
  handle: WordHandleId,
  point: Point,
  words: IndexedWord[],
): WordHandleMoveResult {
  if (words.length === 0) {
    return {
      selection: { start: 0, end: 0 },
      activeHandle: handle,
    };
  }

  const start = clampIndex(selection.start, words.length);
  const end = clampIndex(Math.max(start, selection.end), words.length);
  const target = nearestWordIndex(point, words) ?? (handle === 'start' ? start : end);

  if (handle === 'start') {
    if (target <= end) {
      return {
        selection: { start: target, end },
        activeHandle: 'start',
      };
    }
    return {
      selection: { start: end, end: target },
      activeHandle: 'end',
    };
  }

  if (target >= start) {
    return {
      selection: { start, end: target },
      activeHandle: 'end',
    };
  }
  return {
    selection: { start: target, end: start },
    activeHandle: 'start',
  };
}

/**
 * Merges contiguous selected words sharing the same `lineIndex` into one
 * continuous highlight box per visual line run, filling inter-word gaps.
 */
export function computeSelectedLineHighlightRects(
  words: IndexedWord[],
  selection: WordSelectionRange | null,
): WordBbox[] {
  if (!selection || words.length === 0) {
    return [];
  }

  const start = clampIndex(selection.start, words.length);
  const end = clampIndex(selection.end, words.length);
  if (end < start) {
    return [];
  }

  const rects: WordBbox[] = [];
  let currentLine = -1;
  let currentBox: WordBbox | null = null;

  for (let i = start; i <= end; i++) {
    const word = words[i];
    const b = word.bbox;
    if (!currentBox || word.lineIndex !== currentLine) {
      if (currentBox) {
        rects.push(currentBox);
      }
      currentLine = word.lineIndex;
      currentBox = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 };
    } else {
      if (b.x0 < currentBox.x0) currentBox.x0 = b.x0;
      if (b.y0 < currentBox.y0) currentBox.y0 = b.y0;
      if (b.x1 > currentBox.x1) currentBox.x1 = b.x1;
      if (b.y1 > currentBox.y1) currentBox.y1 = b.y1;
    }
  }

  if (currentBox) {
    rects.push(currentBox);
  }

  return rects;
}

/**
 * Extracts text for the selected `[start..end]` word subset reusing layout.ts's
 * visual layout builder (line breaks + horizontal gaps).
 */
export function selectedText(
  words: IndexedWord[],
  selection: WordSelectionRange | null,
  spaceWidth?: number,
): string {
  if (!selection || words.length === 0) {
    return '';
  }
  const start = clampIndex(selection.start, words.length);
  const end = clampIndex(selection.end, words.length);
  if (end < start) {
    return '';
  }

  const subset = words.slice(start, end + 1);
  const resolvedSpaceWidth = spaceWidth ?? estimateCharWidth(words);
  return reconstructVisualLayout(subset, { spaceWidth: resolvedSpaceWidth }).trim();
}

export function getWordHandlePositions(
  words: IndexedWord[],
  selection: WordSelectionRange | null,
  offsetY = 6,
): WordHandlePositions | null {
  if (!selection || words.length === 0) {
    return null;
  }
  const start = clampIndex(selection.start, words.length);
  const end = clampIndex(selection.end, words.length);
  if (end < start) {
    return null;
  }

  const first = words[start].bbox;
  const last = words[end].bbox;
  return {
    start: { x: first.x0, y: first.y1 + offsetY },
    end: { x: last.x1, y: last.y1 + offsetY },
  };
}

export function hitTestWordHandles(
  point: Point,
  handles: WordHandlePositions | null,
  hitSizePx: number,
): WordHandleId | null {
  if (!handles) {
    return null;
  }
  const radius = hitSizePx / 2;
  const distStart = Math.hypot(point.x - handles.start.x, point.y - handles.start.y);
  const distEnd = Math.hypot(point.x - handles.end.x, point.y - handles.end.y);

  const hitStart = distStart <= radius;
  const hitEnd = distEnd <= radius;

  if (hitStart && hitEnd) {
    return distEnd < distStart ? 'end' : 'start';
  }
  if (hitStart) return 'start';
  if (hitEnd) return 'end';
  return null;
}

/**
 * Places a floating pill toolbar centered above `anchorBox` (falling back below
 * if there is insufficient room above) and clamped inside viewport bounds.
 */
export function computeFloatingToolbarPosition(
  anchorBox: BoundingBox,
  toolbarWidth: number,
  toolbarHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 10,
): Point {
  const safeW = Math.min(toolbarWidth, Math.max(40, viewportWidth - margin * 2));
  const centeredX = anchorBox.x + anchorBox.width / 2 - safeW / 2;
  const x = Math.max(
    margin,
    Math.min(viewportWidth - safeW - margin, centeredX),
  );

  const aboveY = anchorBox.y - toolbarHeight - margin;
  const belowY = anchorBox.y + anchorBox.height + margin;

  let y = aboveY;
  if (aboveY < margin && belowY + toolbarHeight <= viewportHeight - margin) {
    y = belowY;
  }
  y = Math.max(margin, Math.min(viewportHeight - toolbarHeight - margin, y));

  return { x: Math.round(x), y: Math.round(y) };
}

export interface UncertainWordInfo {
  line: number;
  text: string;
  confidence: number;
}

export interface OcrConfidenceSummary {
  meanConfidence: number;
  uncertainWords: UncertainWordInfo[];
  uncertainLines: number[];
}

/**
 * Summarizes per-word and per-line OCR confidence for UI badges and explicit
 * verification hints instead of letting uncertain tokens pass silently.
 */
export function analyzeOcrConfidence(
  words: IndexedWord[],
  threshold = 60,
): OcrConfidenceSummary {
  if (words.length === 0) {
    return {
      meanConfidence: 0,
      uncertainWords: [],
      uncertainLines: [],
    };
  }

  let confSum = 0;
  const uncertainWords: UncertainWordInfo[] = [];
  const lineSet = new Set<number>();

  for (const w of words) {
    confSum += w.confidence;
    if (w.confidence < threshold) {
      const line = w.lineIndex + 1;
      lineSet.add(line);
      uncertainWords.push({
        line,
        text: w.text,
        confidence: Math.round(w.confidence),
      });
    }
  }

  return {
    meanConfidence: Math.round(confSum / words.length),
    uncertainWords,
    uncertainLines: Array.from(lineSet).sort((a, b) => a - b),
  };
}
