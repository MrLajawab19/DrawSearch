import { describe, expect, it } from 'vitest';
import {
  checkBrackets,
  classifyCode,
  cleanMixedText,
  cleanText,
  computeCodeLineDiffs,
  detectCode,
  fixIndentation,
  fixLookalikes,
  fixSyntaxGlitches,
  formatMixedAsMarkdown,
  guessLanguage,
  normalizeQuotes,
  stripLineNumbers,
  stripPrompts,
} from './codeClean';

describe('codeClean: detectCode (FR-COD-1)', () => {
  it('detects TypeScript/JavaScript code with high confidence', () => {
    const code = [
      'export function sum(a: number, b: number): number {',
      '  const total = a + b;',
      '  return total;',
      '}',
    ].join('\n');
    const res = detectCode(code);
    expect(res.isCode).toBe(true);
    expect(res.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it('errs on the side of NOT treating prose paragraphs as code', () => {
    const prose = [
      'The browser extension architecture isolates the overlay UI inside a Shadow DOM.',
      'This ensures host website stylesheets cannot interfere with the dialog layout.',
      'When you select a paragraph of text, OCR reads the words and preserves formatting.',
    ].join('\n');
    const res = detectCode(prose);
    expect(res.isCode).toBe(false);
  });
});

describe('codeClean: stripLineNumbers (FR-COD-6)', () => {
  it('removes increasing line number columns while keeping code indentation', () => {
    const input = [
      '1 function greet(name) {',
      '2   const msg = "hi";',
      '3   return msg;',
      '4 }',
    ].join('\n');
    expect(stripLineNumbers(input)).toBe(
      ['function greet(name) {', '  const msg = "hi";', '  return msg;', '}'].join(
        '\n',
      ),
    );
  });

  it('leaves non-sequential numbers untouched', () => {
    const input = ['100 apples', '20 oranges', '500 bananas'].join('\n');
    expect(stripLineNumbers(input)).toBe(input);
  });
});

describe('codeClean: stripPrompts (FR-COD-6)', () => {
  it('strips "$ ", "> ", ">>> ", and "PS C:\\...>" prefixes', () => {
    const input = [
      '$ npm install',
      '> console.log(1)',
      '>>> print("hi")',
      'PS C:\\Users\\dev\\repo> git status',
    ].join('\n');
    expect(stripPrompts(input)).toBe(
      ['npm install', 'console.log(1)', 'print("hi")', 'git status'].join('\n'),
    );
  });
});

describe('codeClean: normalizeQuotes (FR-COD-3)', () => {
  it('replaces smart double and single quotes with straight quotes', () => {
    expect(normalizeQuotes('const msg = \u201Chello\u201D; const c = \u2018a\u2019;')).toBe(
      'const msg = "hello"; const c = \'a\';',
    );
  });
});

describe('codeClean: fixIndentation (FR-COD-2)', () => {
  it('snaps drifted 4-space indentation while keeping nesting', () => {
    const input = [
      'def run():',
      '   x = 1',
      '       if x > 0:',
      '           return x',
    ].join('\n');
    expect(fixIndentation(input)).toBe(
      ['def run():', '    x = 1', '        if x > 0:', '            return x'].join(
        '\n',
      ),
    );
  });

  it('detects 2-space indentation when code uses 2-space unit', () => {
    const input = [
      'function a() {',
      '  if (true) {',
      '   return 1;',
      '  }',
      '}',
    ].join('\n');
    expect(fixIndentation(input)).toBe(
      ['function a() {', '  if (true) {', '    return 1;', '  }', '}'].join('\n'),
    );
  });
});

describe('codeClean: fixLookalikes (FR-COD-3)', () => {
  it('repairs 0/O, 1/l/I in numeric literals and rn/m in keywords without touching string literals', () => {
    const input = [
      'irnport fs frorn "fs";',
      'c0nst limit = 2OO;',
      'const ratio = 3.l4;',
      'const label = "2OO items frorn irnport";',
    ].join('\n');

    const res = fixLookalikes(input);
    expect(res.text).toBe(
      [
        'import fs from "fs";',
        'const limit = 200;',
        'const ratio = 3.14;',
        // "2OO" inside string literal stays untouched; "frorn"/"irnport" are known keywords
        'const label = "2OO items from import";',
      ].join('\n'),
    );
    expect(res.changes.length).toBeGreaterThanOrEqual(4);
  });
});

describe('codeClean: checkBrackets (FR-COD-5)', () => {
  it('returns empty array for balanced code and ignores brackets inside strings', () => {
    const valid = 'function f() { const s = "(unclosed"; return [1, 2]; }';
    expect(checkBrackets(valid)).toEqual([]);
  });

  it('reports unbalanced brackets and unclosed quotes with line numbers', () => {
    const broken = ['function test() {', '  const x = [1, 2;', '  const s = "abc;', '}'].join('\n');
    const warnings = checkBrackets(broken);
    expect(warnings.some((w) => w.includes('Line 2'))).toBe(true);
    expect(warnings.some((w) => w.includes('Line 3'))).toBe(true);
  });
});

describe('codeClean: guessLanguage (FR-COD-4)', () => {
  it('identifies supported languages and returns unknown when unsure', () => {
    expect(guessLanguage('def hello():\n    print("hi")')).toBe('python');
    expect(guessLanguage('const fn = (x: number): string => String(x);')).toBe('typescript');
    expect(guessLanguage('const fn = (x) => { console.log(x); };')).toBe('javascript');
    expect(guessLanguage('public class App { public static void main(String[] a) {} }')).toBe('java');
    expect(guessLanguage('#include <iostream>\nint main() { std::cout << 1; }')).toBe('cpp');
    expect(guessLanguage('<div class="box"><span>Hi</span></div>')).toBe('html');
    expect(guessLanguage('SELECT id, name FROM users WHERE active = 1;')).toBe('sql');
    expect(guessLanguage('{\n  "name": "drawsearch",\n  "version": "0.1.0"\n}')).toBe('json');
    expect(guessLanguage('#!/bin/bash\necho "ok"')).toBe('shell');
    expect(
      guessLanguage('package main\nimport "fmt"\nfunc add(a int, b int) int {\n  return a + b\n}'),
    ).toBe('go');
    expect(
      guessLanguage('fn find_item(items: &[i32]) -> Option<i32> {\n  None\n}'),
    ).toBe('rust');
    expect(
      guessLanguage('.btn {\n  display: inline-flex;\n  padding: 6px 12px;\n}'),
    ).toBe('css');
    expect(
      guessLanguage('name: build\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test'),
    ).toBe('yaml');
    expect(
      guessLanguage('for num in range(2, 10):\n  if num % 2 == 0:\n    pass'),
    ).toBe('python');
    expect(guessLanguage('Just some random notes with no syntax.')).toBe('unknown');
  });
});

describe('codeClean: cleanText integration', () => {
  it('does not modify prose paragraphs', () => {
    const prose = 'This is an ordinary sentence with curly quotes like \u201Chello\u201D.';
    const res = cleanText(prose);
    expect(res.cleaned).toBe(prose);
    expect(res.changes).toEqual([]);
    expect(res.language).toBe('unknown');
  });
});

describe('codeClean: classifyCode false-positive guard', () => {
  it('flags code only when detectCode is confident and guessLanguage is known', () => {
    const tsCode = [
      'export function add(a: number, b: number): number {',
      '  return a + b;',
      '}',
    ].join('\n');
    const res = classifyCode(tsCode);
    expect(res.isCode).toBe(true);
    expect(res.language).toBe('typescript');
  });

  it('does not flag noisy OCR from a video thumbnail or ad as code', () => {
    const noisyThumbnailOcr = [
      '5 INSANE TRICKS!! (2026) | {FULL GUIDE}',
      '> WATCH NOW -> 14:28 | 4K UHD',
      '$1,299 SETUP?! #fyp [NEW] ==> CLICK!',
    ].join('\n');
    const noisyAdOcr = [
      'LIMITED SALE {50% OFF} -> TODAY ONLY!',
      '1. Free shipping on orders > $49 (terms apply)',
      '2. Use code: SAVE50 == Get yours now!',
    ].join('\n');

    expect(classifyCode(noisyThumbnailOcr).isCode).toBe(false);
    expect(classifyCode(noisyThumbnailOcr).language).toBe('unknown');
    expect(classifyCode(noisyAdOcr).isCode).toBe(false);
    expect(classifyCode(noisyAdOcr).language).toBe('unknown');
  });
});

describe('codeClean: fixSyntaxGlitches & computeCodeLineDiffs', () => {
  it('fixes #("/#( f-strings, @/® -> 0, =-[] / [(] / {), and missing Python colon without breaking comments or emails', () => {
    const input = [
      '# header comment: email "dev@example.com"',
      'def demo(n):',
      '    if n == @:',
      '        print(#(1))',
      '        print(#"val={n}")',
      '    L=-[]',
      '    M=[(]',
      '    x =-l',
      '    if n > ®',
      '        return @',
    ].join('\n');

    const res = fixSyntaxGlitches(input, 'python');
    const finalRes = cleanText(input, { forceCode: true });

    expect(finalRes.cleaned).toBe(
      [
        '# header comment: email "dev@example.com"',
        'def demo(n):',
        '    if n == 0:',
        '        print(f(1))',
        '        print(f"val={n}")',
        '    L=[]',
        '    M=[]',
        '    x =-1',
        '    if n > 0:',
        '        return 0',
      ].join('\n'),
    );
    expect(res.changes.length).toBeGreaterThanOrEqual(6);
    expect(finalRes.lineDiffs.length).toBeGreaterThanOrEqual(6);
    expect(computeCodeLineDiffs('a\nb', 'a\nc')).toEqual([
      { line: 2, original: 'b', cleaned: 'c' },
    ]);
  });

  it('fixes Java inc{) and Go/Rust f{ headers while leaving decorators and unary -1 untouched', () => {
    const goInput = 'func add(a int, b int) int f{\n    x = -1\n    return x\n}';
    expect(fixSyntaxGlitches(goInput, 'go').text).toBe(
      'func add(a int, b int) int {\n    x = -1\n    return x\n}',
    );
    expect(fixSyntaxGlitches('public void inc{) {\n}', 'java').text).toBe(
      'public void inc() {\n}',
    );
    const decorator = '@staticmethod\ndef foo():\n    pass';
    expect(cleanText(decorator).cleaned).toBe(decorator);
  });
});

describe('codeClean: cleanMixedText & multi-block segmentation', () => {
  it('extracts prose and two independent code blocks without corrupting prose', () => {
    const mixed = [
      'Use this Python helper first:',
      'def greet(name):',
      '    print(#"Hi {name}")',
      'Then run the test suite from your shell:',
      'npm test && npm run build',
    ].join('\n');

    const res = cleanMixedText(mixed);
    expect(res.codeBlockCount).toBe(2);
    expect(res.languages).toEqual(['python', 'shell']);
    expect(res.blocks.map((b) => [b.kind, b.language])).toEqual([
      ['prose', 'unknown'],
      ['code', 'python'],
      ['prose', 'unknown'],
      ['code', 'shell'],
    ]);
    expect(res.blocks[0].cleaned).toBe('Use this Python helper first:');
    expect(res.blocks[1].cleaned).toBe('def greet(name):\n    print(f"Hi {name}")');
    expect(res.blocks[2].cleaned).toBe('Then run the test suite from your shell:');
    expect(res.blocks[3].cleaned).toBe('npm test && npm run build');
    expect(formatMixedAsMarkdown(res)).toBe(
      [
        'Use this Python helper first:',
        '',
        '```python',
        'def greet(name):',
        '    print(f"Hi {name}")',
        '```',
        '',
        'Then run the test suite from your shell:',
        '',
        '```shell',
        'npm test && npm run build',
        '```',
      ].join('\n'),
    );
  });

  it('keeps homogeneous multi-function Python files with blank lines as 1 code block', () => {
    const singleFile = [
      'def first():',
      '    return 1',
      '',
      'def second():',
      '    return 2',
    ].join('\n');

    const res = cleanMixedText(singleFile);
    expect(res.codeBlockCount).toBe(1);
    expect(res.language).toBe('python');
    expect(res.cleaned).toBe(singleFile);
  });

  it('leaves pure prose untouched unless forceCode is requested', () => {
    const prose = [
      'Artificial intelligence (AI) models run offline inside the browser.',
      'In 2026, Al tested version 1.0 of DrawSearch on 10 pages.',
    ].join('\n');

    const res = cleanMixedText(prose);
    expect(res.codeBlockCount).toBe(0);
    expect(res.cleaned).toBe(prose);
  });

  it('detects standalone Go func/switch and TypeScript typeof import(), strips line gutters, and repairs useState(@)', () => {
    const goFn = [
      'func unhex(c byte) byte {',
      '    switch {',
      "    case '0' <= c && c <= '9':",
      "        return c - '0'",
      '    }',
      '}',
    ].join('\n');
    expect(guessLanguage(goFn)).toBe('go');

    const tsDiff =
      "ListItem: typeof import('./components/ListItem.vue')['default']\nOldDocument: typeof import('./Old.vue')['default']";
    expect(guessLanguage(tsDiff)).toBe('typescript');

    expect(cleanText('useState(@);', { forceCode: true }).cleaned).toBe('useState(0);');
    expect(stripLineNumbers('1      {\n2        "name": "a"\n3      }')).toBe(
      '{\n  "name": "a"\n}',
    );
    expect(fixIndentation('jobs:\n  test:\n    steps:\n       - run: npm test')).toBe(
      'jobs:\n  test:\n    steps:\n      - run: npm test',
    );

    const flatMixed = [
      'First review the service retry configuration:',
      ' service: drawsearch-ocr',
      ' retries: 2',
      ' timeout_ms: 1500',
      'Then verify local offline assets:',
      'npm run check:ocr-assets && npm test',
    ].join('\n');
    const flatRes = cleanMixedText(flatMixed);
    expect(flatRes.codeBlockCount).toBe(2);
    expect(flatRes.languages).toEqual(['yaml', 'shell']);
  });
});
