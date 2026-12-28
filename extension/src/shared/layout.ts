/**
 * Visual layout reconstruction and polygon filtering for OCR words.
 *
 * Implements:
 * - FR-OCR-2: Polygon center-point filtering.
 * - FR-OCR-3: Visual ordering, line grouping, and indentation preservation.
 */

import { pointInPolygon, type Point } from './geometry';

export interface WordBbox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface OcrWord {
  text: string;
  confidence: number;
  bbox: WordBbox;
}

export interface LayoutOptions {
  // Approximate space width in pixels (auto-calculated if omitted)
  spaceWidth?: number;
}

/**
 * Calculates the center point of a bounding box.
 */
export function getWordCenter(bbox: WordBbox): Point {
  return {
    x: (bbox.x0 + bbox.x1) / 2,
    y: (bbox.y0 + bbox.y1) / 2,
  };
}

/**
 * FR-OCR-2: Filters words keeping only those whose center point falls inside the polygon.
 */
export function filterWordsByPolygon(
  words: OcrWord[],
  polygon: Point[],
): OcrWord[] {
  if (polygon.length < 3) {
    return [...words];
  }

  return words.filter((word) => {
    const center = getWordCenter(word.bbox);
    return pointInPolygon(center, polygon);
  });
}

/**
 * Estimates the average character width from a list of words.
 */
export function estimateCharWidth(words: OcrWord[]): number {
  let totalWidth = 0;
  let totalChars = 0;

  for (const word of words) {
    const len = word.text.trim().length;
    const w = word.bbox.x1 - word.bbox.x0;
    if (len > 0 && w > 0) {
      totalWidth += w;
      totalChars += len;
    }
  }

  if (totalChars === 0) {
    return 8; // Sensible default
  }

  const avg = totalWidth / totalChars;
  return Math.max(4, Math.min(avg, 30));
}

export interface VisualLineGroup {
  minY: number;
  maxY: number;
  words: OcrWord[];
}

/**
 * Tests whether a word vertically overlaps with an existing line.
 */
function isSameVisualLine(word: OcrWord, line: VisualLineGroup): boolean {
  const wordHeight = word.bbox.y1 - word.bbox.y0;
  const lineHeight = line.maxY - line.minY;
  const overlap =
    Math.min(word.bbox.y1, line.maxY) - Math.max(word.bbox.y0, line.minY);

  if (overlap > 0) {
    // At least 40% vertical overlap with the shorter height
    const minH = Math.min(wordHeight, lineHeight);
    if (overlap >= minH * 0.4) {
      return true;
    }
  }

  // Keep thin baseline punctuation (e.g. '_' or '.' sitting at line bottom) attached to its visual line
  if (
    lineHeight >= 6 &&
    wordHeight <= Math.max(4, lineHeight * 0.35) &&
    word.bbox.y0 >= line.minY &&
    word.bbox.y0 <= line.maxY + Math.max(2, lineHeight * 0.2) &&
    word.bbox.y1 <= line.maxY + Math.max(3, lineHeight * 0.25)
  ) {
    return true;
  }

  return false;
}

/**
 * Groups words into top-to-bottom visual lines with each line sorted left to right.
 */
export function groupWordsIntoLines(words: OcrWord[]): VisualLineGroup[] {
  if (words.length === 0) {
    return [];
  }

  const lines: VisualLineGroup[] = [];
  const sortedByY = [...words].sort((a, b) => a.bbox.y0 - b.bbox.y0);

  for (const word of sortedByY) {
    let matchedLine = lines.find((line) => isSameVisualLine(word, line));

    if (!matchedLine) {
      matchedLine = {
        minY: word.bbox.y0,
        maxY: word.bbox.y1,
        words: [],
      };
      lines.push(matchedLine);
    } else {
      matchedLine.minY = Math.min(matchedLine.minY, word.bbox.y0);
      matchedLine.maxY = Math.max(matchedLine.maxY, word.bbox.y1);
    }

    matchedLine.words.push(word);
  }

  lines.sort((a, b) => (a.minY + a.maxY) / 2 - (b.minY + b.maxY) / 2);

  for (const line of lines) {
    line.words.sort((a, b) => a.bbox.x0 - b.bbox.x0);
  }

  return lines;
}

/**
 * FR-OCR-3: Groups words into visual lines by vertical position,
 * sorts each line left to right, and preserves indentation and horizontal spacing.
 */
export function reconstructVisualLayout(
  words: OcrWord[],
  options: LayoutOptions = {},
): string {
  if (words.length === 0) {
    return '';
  }

  const lines = groupWordsIntoLines(words);

  // 2. Determine global left margin and character/space width
  let minLeft = Infinity;
  for (const word of words) {
    if (word.bbox.x0 < minLeft) {
      minLeft = word.bbox.x0;
    }
  }

  const spaceWidth = options.spaceWidth || estimateCharWidth(words);

  // 3. Render lines preserving indentation and horizontal gaps
  const renderedLines: string[] = [];

  for (const line of lines) {
    let lineText = '';
    let currentX = minLeft;

    for (let i = 0; i < line.words.length; i++) {
      const word = line.words[i];
      const gap = word.bbox.x0 - currentX;

      if (i === 0) {
        // Leading indentation spaces
        if (gap > spaceWidth * 0.75) {
          const indentSpaces = Math.max(1, Math.round(gap / spaceWidth));
          lineText += ' '.repeat(indentSpaces);
        }
      } else {
        // Gap between words on the same line: tolerate up to ~2.1x spaceWidth as a
        // normal single space (Tesseract boxes omit punctuation/cell bearings).
        if (gap >= spaceWidth * 2.15) {
          const numSpaces = Math.max(2, Math.round(gap / spaceWidth));
          lineText += ' '.repeat(numSpaces);
        } else {
          // Normal single word gap, touching, or slight overlap
          lineText += ' ';
        }
      }

      lineText += word.text;
      currentX = word.bbox.x1;
    }

    renderedLines.push(lineText);
  }

  return renderedLines.join('\n');
}
