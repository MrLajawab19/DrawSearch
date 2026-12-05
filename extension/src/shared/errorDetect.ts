/**
 * Error and stack-trace detection + Explain Error prompt builder.
 *
 * Implements:
 * - FR-AI-6: Explain error detection and prompt template.
 * - FR-ACB-4: Highlighted recommended action for detected errors.
 */

export interface DetectErrorResult {
  isError: boolean;
  kind: string | null;
  headline: string | null;
}

export const EXPLAIN_ERROR_PROMPT_TEMPLATE =
  'Explain the cause of this error and suggest a fix. Language/framework: {language}.\n\n{text}';

interface ErrorMatcher {
  kind: string;
  regex: RegExp;
}

const ERROR_MATCHERS: ErrorMatcher[] = [
  {
    kind: 'Python traceback',
    regex: /Traceback \(most recent call last\):|File "[^"]+", line \d+/m,
  },
  {
    kind: 'TypeScript compiler error',
    regex: /\berror TS\d{4,5}:/m,
  },
  {
    kind: 'JavaScript / Node error',
    regex:
      /\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError|UnhandledPromiseRejection)\b\s*:|\bat\s+(?:[^\s()]+\s+)?\(?[^()\s]+:\d+:\d+\)?/m,
  },
  {
    kind: 'Java exception',
    regex:
      /Exception in thread "[^"]+"|\b(?:java|javax)\.[a-z.]+\w*Exception\b|\bat\s+[a-zA-Z0-9_$.]+\([^():]+\.java:\d+\)/m,
  },
  {
    kind: 'npm error',
    regex: /^npm\s+(?:ERR!|error\b)/im,
  },
  {
    kind: 'C/C++ compiler error',
    regex:
      /\b\S+\.(?:c|cc|cpp|cxx|h|hpp):\d+:\d+:\s*(?:fatal )?error:|undefined reference to\b|collect2:\s*error:/m,
  },
  {
    kind: 'SQL error',
    regex:
      /\b(?:SQLSTATE\[|ORA-\d{5}:|ERROR\s+\d{4}\s*\(|PSQLException|OperationalError:|syntax error at or near\b)/im,
  },
  {
    kind: 'HTTP status error',
    regex:
      /\bHTTP\/\d(?:\.\d)?\s+[45]\d\d\b|\b(?:400 Bad Request|401 Unauthorized|403 Forbidden|404 Not Found|429 Too Many Requests|500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)\b|\bstatus code [45]\d\d\b/i,
  },
  {
    kind: 'pip / compiler error',
    regex:
      /^(?:ERROR:|fatal error:|error:)\s+.+/m,
  },
];

/**
 * FR-AI-6, FR-ACB-4: Detects common programming errors, tracebacks, compiler diagnostics, and HTTP failures.
 */
export function detectError(text: string): DetectErrorResult {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) {
    return { isError: false, kind: null, headline: null };
  }

  for (const matcher of ERROR_MATCHERS) {
    if (matcher.regex.test(text)) {
      const matchingLine =
        lines.find((line) => matcher.regex.test(line)) ?? lines[0];
      return {
        isError: true,
        kind: matcher.kind,
        headline: matchingLine,
      };
    }
  }

  return { isError: false, kind: null, headline: null };
}

/**
 * FR-AI-6: Builds the Explain Error prompt from the constant template.
 */
export function buildExplainErrorPrompt(
  errorText: string,
  language?: string,
): string {
  const langLabel =
    language && language.trim() && language !== 'unknown'
      ? language.trim()
      : 'unknown';

  return EXPLAIN_ERROR_PROMPT_TEMPLATE.replace('{language}', langLabel).replace(
    '{text}',
    errorText.trim(),
  );
}
