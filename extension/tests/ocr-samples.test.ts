import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanText, detectCode } from '../src/shared/codeClean';
import { detectError } from '../src/shared/errorDetect';

const samplesDir = path.resolve(
  import.meta.dirname,
  'fixtures',
  'ocr-samples',
);

function collectSamplePairs(dir: string): Array<{
  name: string;
  inputPath: string;
  expectedPath: string;
}> {
  const pairs: Array<{ name: string; inputPath: string; expectedPath: string }> =
    [];
  if (!fs.existsSync(dir)) {
    return pairs;
  }

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      pairs.push(...collectSamplePairs(full));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.txt') &&
      !entry.name.endsWith('.expected.txt')
    ) {
      const expectedPath = full.replace(/\.txt$/, '.expected.txt');
      if (fs.existsSync(expectedPath)) {
        pairs.push({
          name: path.relative(samplesDir, full),
          inputPath: full,
          expectedPath,
        });
      }
    }
  }
  return pairs;
}

describe('OCR Sample Fixtures: cleanText & detectError', () => {
  const pairs = collectSamplePairs(samplesDir);

  it('has sample fixture pairs present', () => {
    expect(pairs.length).toBeGreaterThanOrEqual(7);
  });

  for (const pair of pairs) {
    it(`matches expected cleaned output for ${pair.name}`, () => {
      const raw = fs.readFileSync(pair.inputPath, 'utf8').replace(/\r\n/g, '\n');
      const expected = fs
        .readFileSync(pair.expectedPath, 'utf8')
        .replace(/\r\n/g, '\n');

      const result = cleanText(raw);
      expect(result.cleaned).toBe(expected);
    });
  }

  it('keeps 07-prose-paragraph untouched with isCode=false', () => {
    const prose = fs.readFileSync(
      path.join(samplesDir, '07-prose-paragraph.txt'),
      'utf8',
    );
    expect(detectCode(prose).isCode).toBe(false);
    expect(cleanText(prose).changes).toHaveLength(0);
  });

  it('detects traceback and stack trace fixture files as errors', () => {
    const py = fs.readFileSync(
      path.join(samplesDir, '05-python-traceback.txt'),
      'utf8',
    );
    const js = fs.readFileSync(
      path.join(samplesDir, '06-js-stacktrace.txt'),
      'utf8',
    );
    expect(detectError(py)).toMatchObject({
      isError: true,
      kind: 'Python traceback',
    });
    expect(detectError(js)).toMatchObject({
      isError: true,
      kind: 'JavaScript / Node error',
    });
  });
});
