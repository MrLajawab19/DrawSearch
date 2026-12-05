import { describe, expect, it } from 'vitest';
import {
  buildExplainErrorPrompt,
  detectError,
  EXPLAIN_ERROR_PROMPT_TEMPLATE,
} from './errorDetect';

describe('errorDetect: detectError (FR-AI-6, FR-ACB-4)', () => {
  it('detects Python tracebacks', () => {
    const py = [
      'Traceback (most recent call last):',
      '  File "app.py", line 12, in <module>',
      '    print(items[5])',
      'IndexError: list index out of range',
    ].join('\n');
    const res = detectError(py);
    expect(res.isError).toBe(true);
    expect(res.kind).toBe('Python traceback');
  });

  it('detects JavaScript / Node errors and stack traces', () => {
    const js = [
      'TypeError: Cannot read properties of undefined (reading "map")',
      '    at renderList (App.tsx:42:15)',
    ].join('\n');
    const res = detectError(js);
    expect(res.isError).toBe(true);
    expect(res.kind).toBe('JavaScript / Node error');
    expect(res.headline).toContain('TypeError:');
  });

  it('detects TypeScript compiler errors', () => {
    const res = detectError('src/index.ts(10,5): error TS2322: Type string is not assignable.');
    expect(res.isError).toBe(true);
    expect(res.kind).toBe('TypeScript compiler error');
  });

  it('detects Java exceptions', () => {
    const java = [
      'Exception in thread "main" java.lang.NullPointerException',
      '    at com.example.Main.run(Main.java:21)',
    ].join('\n');
    const res = detectError(java);
    expect(res.isError).toBe(true);
    expect(res.kind).toBe('Java exception');
  });

  it('detects npm ERR!, C/C++ compiler errors, SQL errors, pip errors, and HTTP status errors', () => {
    expect(detectError('npm ERR! code ERESOLVE\nnpm ERR! Could not resolve dependency').kind).toBe('npm error');
    expect(detectError('main.cpp:14:9: error: expected ";" before "}" token').kind).toBe('C/C++ compiler error');
    expect(detectError('ERROR 1064 (42000): You have an error in your SQL syntax').kind).toBe('SQL error');
    expect(detectError('ERROR: Could not find a version that satisfies the requirement foo').kind).toBe('pip / compiler error');
    expect(detectError('GET /api/data returned 502 Bad Gateway').kind).toBe('HTTP status error');
  });

  it('does not flag ordinary prose or clean code as an error', () => {
    expect(detectError('The function returns the user name cleanly.').isError).toBe(false);
    expect(detectError('function add(a, b) {\n  return a + b;\n}').isError).toBe(false);
  });
});

describe('errorDetect: buildExplainErrorPrompt', () => {
  it('uses the constant template with language fallback', () => {
    expect(EXPLAIN_ERROR_PROMPT_TEMPLATE).toContain(
      'Explain the cause of this error and suggest a fix.',
    );
    expect(buildExplainErrorPrompt('TypeError: x', 'javascript')).toBe(
      'Explain the cause of this error and suggest a fix. Language/framework: javascript.\n\nTypeError: x',
    );
    expect(buildExplainErrorPrompt('TypeError: x', 'unknown')).toBe(
      'Explain the cause of this error and suggest a fix. Language/framework: unknown.\n\nTypeError: x',
    );
  });
});
