/**
 * Code-aware OCR cleanup, language guessing, and bracket checking.
 *
 * Implements:
 * - FR-COD-1: Score-based code detection (erring on the side of prose).
 * - FR-COD-2: Indentation detection (2 or 4 spaces) and relative nesting preservation.
 * - FR-COD-3: Smart quote normalization and context-aware lookalike repair.
 * - FR-COD-4: Programming language heuristic detection.
 * - FR-COD-5: Unbalanced bracket and quote warnings.
 * - FR-COD-6: Sequential line number and shell/REPL prompt stripping.
 */

export interface DetectCodeResult {
  isCode: boolean;
  confidence: number;
}

export interface CodeClassification {
  isCode: boolean;
  confidence: number;
  language: string;
}

/**
 * Classifies text as code only when detectCode is confident AND a known
 * programming language is identified (avoiding false positives on noisy OCR).
 */
export function classifyCode(text: string): CodeClassification {
  const detection = detectCode(text);
  if (!detection.isCode) {
    return {
      isCode: false,
      confidence: detection.confidence,
      language: 'unknown',
    };
  }

  const language = guessLanguage(text);
  return {
    isCode: language !== 'unknown',
    confidence: detection.confidence,
    language,
  };
}

export interface CodeChange {
  step:
    | 'line-numbers'
    | 'prompts'
    | 'quotes'
    | 'indentation'
    | 'lookalikes'
    | 'syntax';
  line: number;
  description: string;
}

export interface CodeLineDiff {
  line: number;
  original: string;
  cleaned: string;
}

export interface CleanTextOptions {
  /** Force running cleanup even if detectCode considers the input prose. */
  forceCode?: boolean;
}

export interface ExtractedBlock {
  kind: 'code' | 'prose';
  language: string;
  startLine: number;
  endLine: number;
  raw: string;
  cleaned: string;
  changes: CodeChange[];
  lineDiffs: CodeLineDiff[];
  warnings: string[];
}

export interface CleanMixedResult extends CleanTextResult {
  blocks: ExtractedBlock[];
  codeBlockCount: number;
  languages: string[];
}

export interface CleanTextResult {
  cleaned: string;
  changes: CodeChange[];
  lineDiffs: CodeLineDiff[];
  language: string;
  warnings: string[];
}

const CODE_KEYWORDS = new Set([
  'function',
  'const',
  'let',
  'var',
  'return',
  'import',
  'export',
  'from',
  'async',
  'await',
  'class',
  'interface',
  'type',
  'extends',
  'implements',
  'def',
  'elif',
  'lambda',
  'except',
  'finally',
  'public',
  'private',
  'protected',
  'static',
  'void',
  'println',
  'Println',
  'printf',
  'sizeof',
  'struct',
  'enum',
  'switch',
  'case',
  'break',
  'continue',
  'throw',
  'catch',
  'try',
  'func',
  'package',
  'fn',
  'impl',
  'match',
  'mut',
  'nullptr',
  'SELECT',
  'FROM',
  'WHERE',
  'INSERT',
  'UPDATE',
  'DELETE',
  'CREATE',
]);

/**
 * FR-COD-1: Score-based code detector. Errs on the side of NOT treating prose as code.
 */
export function detectCode(text: string): DetectCodeResult {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    return { isCode: false, confidence: 0 };
  }

  let score = 0;
  let proseSignals = 0;

  const fullText = lines.join('\n');

  // 1. Line-number column or shell/REPL prompts
  if (hasSequentialLineNumbers(lines)) {
    score += 3;
  }
  const promptMatches = lines.filter((l) =>
    /^\s*(PS\s+[A-Za-z]:[^>]*>\s*|>>>\s*|\$\s+|>\s+)/.test(l),
  ).length;
  if (promptMatches >= 1) {
    score += 2.5;
  }
  if (
    /^\s*(?:npm|npx|pip|git|curl|docker|pytest|cargo)\s+[a-z0-9._-]+(?:\s|$)/m.test(
      fullText,
    )
  ) {
    score += 1.5;
  }

  // 2. Strong structural syntax symbols
  if (/[{};]/.test(fullText)) {
    const bracesAndSemis = (fullText.match(/[{};]/g) || []).length;
    score += Math.min(4, bracesAndSemis * 0.9);
  }
  if (/=>|->|::|!==|===|!=|==|&&|\|\|/.test(fullText)) {
    score += 2.5;
  }
  if (/\w+\s*\([^)\n]*\)\s*[{:;]?/m.test(fullText)) {
    score += 1.5;
  }
  if (/^\s*#include\b|^\s*<\/?[a-zA-Z][\w-]*(\s|>)|^\s*#!/m.test(fullText)) {
    score += 2.5;
  }
  // Python block headers (for/if/elif/while/def/class ending in colon) or assignments
  if (
    /^\s*(?:for\s+\w+\s+in\b|(?:if|elif|while)\s+.+(?:==|!=|<=|>=|<|>|%|\bin\b)|def\s+\w+|class\s+\w+|else|try|finally)\b.*:\s*$/m.test(
      fullText,
    )
  ) {
    score += 2.5;
  }
  // YAML / structured key-value lines (nested/list OR >=2 flat key: value lines without prose periods)
  const yamlKeyLines = lines.filter((l) =>
    /^\s*(?:-\s+)?[a-zA-Z0-9_.-]+\s*:(?:\s+\S.*|\s*$)/.test(l),
  ).length;
  const isFlatYamlBlock =
    yamlKeyLines >= 2 &&
    yamlKeyLines === lines.length &&
    lines.every(
      (l) =>
        /^\s*(?:-\s+)?[a-z0-9_.-]+\s*:/i.test(l) &&
        !/[.?!]$/.test(l.trim()),
    );
  if (
    (yamlKeyLines >= 2 &&
      lines.some((l) => /^\s{2,}(?:-\s+)?[a-zA-Z0-9_.-]+\s*:/.test(l))) ||
    isFlatYamlBlock
  ) {
    score += 3;
  }
  // Variable/field assignment patterns (= value, := value, "key": value)
  if (
    /^\s*(?:[a-zA-Z_]\w*\s*(?::?=)\s*(?:\[|\{|\d|["'])|["'\u201C\u201D][^"'\u201C\u201D]+["'\u201C\u201D]\s*:)/m.test(
      fullText,
    )
  ) {
    score += 2.0;
  }

  // 3. Programming keywords at token boundaries
  const tokens = fullText.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) || [];
  let kwCount = 0;
  for (const tok of tokens) {
    if (CODE_KEYWORDS.has(tok)) {
      kwCount++;
    }
  }
  if (kwCount > 0) {
    score += Math.min(4, kwCount * 1.1);
  }

  // 4. Consistent indentation across lines
  const indentedLines = lines.filter((l) => /^( {2,}|\t+)\S/.test(l)).length;
  if (lines.length >= 2 && indentedLines >= 1 && indentedLines < lines.length) {
    score += 1.5;
  }

  // 5. JSON-like key/value shape (allowing optional leading line numbers like "1  {")
  if (/^\s*(?:\d+\s+)?[{[]/.test(lines[0]) && /["\u201C\u201D][^"\u201C\u201D]+["\u201C\u201D]\s*:/.test(fullText)) {
    score += 3;
  }

  // 6. Prose penalties (prevent ordinary sentences from tripping thresholds)
  for (const line of lines) {
    const trimmed = line.trim();
    const wordCount = trimmed.split(/\s+/).length;
    const endsWithSentencePunct = /[.!?]$/.test(trimmed);
    const hasCodePunct = /[{};=<>[\]()$`\\]/.test(trimmed);

    if (wordCount >= 7 && endsWithSentencePunct && !hasCodePunct) {
      proseSignals += 2;
    } else if (wordCount >= 9 && !hasCodePunct) {
      proseSignals += 1.5;
    }
  }

  const netScore = Math.max(0, score - proseSignals);
  const confidence = Math.min(1, Number((netScore / 6).toFixed(2)));
  return {
    isCode: confidence >= 0.5,
    confidence,
  };
}

function parseLineNumberPrefix(line: string): {
  leadingSpaces: number;
  num: number;
  numEndIndex: number;
  delimLen: number;
  rest: string;
} | null {
  const match = line.match(/^(\s*)(\d{1,5})([:.|)]?\s)(.*)$/);
  if (!match) {
    return null;
  }
  const leadingSpaces = match[1].length;
  const num = Number.parseInt(match[2], 10);
  const numEndIndex = leadingSpaces + match[2].length;
  const delimLen = match[3].length;
  return {
    leadingSpaces,
    num,
    numEndIndex,
    delimLen,
    rest: match[4],
  };
}

function hasSequentialLineNumbers(lines: string[]): boolean {
  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  if (nonEmpty.length < 2) {
    return false;
  }

  const parsed: number[] = [];
  for (const line of nonEmpty) {
    const info = parseLineNumberPrefix(line);
    if (info) {
      parsed.push(info.num);
    }
  }

  if (parsed.length < Math.ceil(nonEmpty.length * 0.6)) {
    return false;
  }

  let increasing = 0;
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i] > parsed[i - 1] && parsed[i] - parsed[i - 1] <= 5) {
      increasing++;
    }
  }
  return increasing >= parsed.length - 1;
}

/**
 * FR-COD-6: Removes leading line number column only when most lines form an increasing sequence.
 */
export function stripLineNumbers(text: string): string {
  const lines = text.split(/\r?\n/);
  if (!hasSequentialLineNumbers(lines)) {
    return text;
  }

  // Detect right-aligned number column alignment (e.g., " 9 ..." vs "10 ...")
  let commonNumEnd = -1;
  let uniformNumEnd = true;
  let minPostDelimSpaces = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const info = parseLineNumberPrefix(line);
    if (!info) continue;
    if (commonNumEnd === -1) {
      commonNumEnd = info.numEndIndex;
    } else if (commonNumEnd !== info.numEndIndex) {
      uniformNumEnd = false;
    }
    const postMatch = info.rest.match(/^( +)/);
    minPostDelimSpaces = Math.min(
      minPostDelimSpaces,
      postMatch ? postMatch[1].length : 0,
    );
  }
  const gutterStripSpaces =
    Number.isFinite(minPostDelimSpaces) && minPostDelimSpaces >= 2
      ? minPostDelimSpaces
      : 0;

  return lines
    .map((line) => {
      if (line.trim().length === 0) {
        return line;
      }
      const info = parseLineNumberPrefix(line);
      if (!info) {
        return line;
      }
      let stripped = info.rest;
      // Check if right-aligned digits share a uniform column end
      if (uniformNumEnd) {
        const afterDigits = line.slice(info.numEndIndex);
        const delim = afterDigits.match(/^[:.|)]?\s/);
        if (delim) {
          stripped = afterDigits.slice(delim[0].length);
        }
      }
      if (gutterStripSpaces > 0) {
        const leading = (stripped.match(/^( *)/) || ['', ''])[1].length;
        stripped = stripped.slice(Math.min(gutterStripSpaces, leading));
      }
      return stripped;
    })
    .join('\n');
}

/**
 * FR-COD-6: Strips leading shell and REPL prompts ("$ ", "> ", ">>> ", "PS C:\...>").
 */
export function stripPrompts(text: string): string {
  const lines = text.split(/\r?\n/);
  const promptRegex =
    /^\s*(?:PS\s+[A-Za-z]:[^>]*>\s*|>>>\s?|(?:\$|>)\s+)(.*)$/;

  return lines
    .map((line) => {
      const match = line.match(promptRegex);
      return match ? match[1] : line;
    })
    .join('\n');
}

/**
 * FR-COD-3: Replaces smart curly quotes with straight ASCII quotes.
 */
export function normalizeQuotes(text: string): string {
  return text
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'");
}

/**
 * FR-COD-2: Detects the indent unit (2 or 4 spaces) and snaps drifted indents
 * to the nearest multiple while preserving relative nesting.
 */
export function fixIndentation(text: string): string {
  const rawLines = text.split(/\r?\n/);
  const nonEmptyIndents: number[] = [];

  for (const line of rawLines) {
    if (line.trim().length === 0) continue;
    const expanded = line.replace(/^\t+/, (tabs) => '    '.repeat(tabs.length));
    const leadingMatch = expanded.match(/^( +)/);
    if (leadingMatch) {
      nonEmptyIndents.push(leadingMatch[1].length);
    }
  }

  if (nonEmptyIndents.length === 0) {
    return text;
  }

  // Score unit=2 vs unit=4: choose 2 if any small indent (~2) or odd non-multiple-of-4 pattern favors 2
  let fit2 = 0;
  let fit4 = 0;
  let hasSmallTwo = false;

  for (const ind of nonEmptyIndents) {
    if (ind === 2) hasSmallTwo = true;
    if (ind % 2 === 0) fit2++;
    if (ind % 4 === 0) fit4++;
  }

  const unit = hasSmallTwo || (fit4 < nonEmptyIndents.length * 0.5 && fit2 >= fit4)
    ? 2
    : 4;

  // Map distinct positive indent values cleanly while preserving relative nesting
  const sortedUnique = Array.from(new Set(nonEmptyIndents)).sort((a, b) => a - b);
  const levelMap = new Map<number, number>();
  let lastLevel = 0;

  for (let idx = 0; idx < sortedUnique.length; idx++) {
    const ind = sortedUnique[idx];
    let snappedLevel = Math.max(1, Math.round(ind / unit));
    if (idx > 0) {
      const prevInd = sortedUnique[idx - 1];
      const diff = ind - prevInd;
      if (diff >= unit - 1 && diff < Math.max(unit + 2, unit * 1.75)) {
        snappedLevel = lastLevel + 1;
      } else if (snappedLevel <= lastLevel && diff >= unit - 1) {
        snappedLevel = lastLevel + 1;
      }
    }
    lastLevel = snappedLevel;
    levelMap.set(ind, snappedLevel * unit);
  }

  return rawLines
    .map((line) => {
      if (line.trim().length === 0) {
        return '';
      }
      const expanded = line.replace(/^\t+/, (tabs) => '    '.repeat(tabs.length));
      const match = expanded.match(/^( +)(.*)$/);
      if (!match) {
        return expanded;
      }
      const targetSpaces = levelMap.get(match[1].length) ?? match[1].length;
      return ' '.repeat(targetSpaces) + match[2];
    })
    .join('\n');
}

const KEYWORD_LOOKALIKE_MAP: Record<string, string> = {
  irnport: 'import',
  '1mport': 'import',
  frorn: 'from',
  irnplements: 'implements',
  narnespace: 'namespace',
  enurn: 'enum',
  rnodule: 'module',
  rnatch: 'match',
  rnethod: 'method',
  c0nst: 'const',
  '1et': 'let',
  funct10n: 'function',
  funct1on: 'function',
  function0: 'function',
  retum: 'return',
  re1urn: 'return',
  f0r: 'for',
  wh1le: 'while',
  '1f': 'if',
  e1se: 'else',
  fa1se: 'false',
  nu11: 'null',
  v0id: 'void',
  str1ng: 'string',
  pr1nt: 'print',
  c1ass: 'class',
  pub1ic: 'public',
  pr1vate: 'private',
  stat1c: 'static',
  awa1t: 'await',
  b00lean: 'boolean',
  err0r: 'error',
};

/**
 * Checks whether replacing O->0 and l/I->1 turns a token into a valid numeric literal.
 */
function tryFixNumericToken(token: string): string | null {
  // Handle hex prefix Ox... -> 0x...
  if (/^[0O]x[0-9A-Fa-fIlO]+$/.test(token) && /[OIl]/.test(token)) {
    const fixedHex =
      '0x' +
      token
        .slice(2)
        .replace(/O/g, '0')
        .replace(/[Il]/g, '1');
    if (fixedHex !== token && /^0x[0-9a-fA-F]+$/.test(fixedHex)) {
      return fixedHex;
    }
  }

  // Must contain at least one actual digit (0-9) and only digits/O/I/l/dot,
  // preventing random identifiers like "O" or "Il" from being converted blindly.
  if (!/\d/.test(token)) {
    return null;
  }
  if (!/^[0-9OIl]+(?:\.[0-9OIl]+)?$/.test(token)) {
    return null;
  }
  if (!/[OIl]/.test(token)) {
    return null;
  }

  // Avoid touching clear version/suffix identifiers like "v1" (blocked above) or "1l" if ambiguous?
  // Wait: "1l" in C long literal? Usually OCR "l00" or "2OO" or "3.l4". Keeping general mixed-digit tokens:
  const fixed = token.replace(/O/g, '0').replace(/[Il]/g, '1');
  if (fixed !== token && /^\d+(?:\.\d+)?$/.test(fixed)) {
    return fixed;
  }
  return null;
}

export interface LookalikeResult {
  text: string;
  changes: CodeChange[];
}

/**
 * FR-COD-3: Context-aware OCR lookalike repair inside code only.
 * Repairs 0/O and 1/l/I inside numbers/assignments and rn->m / 0/1 inside known keywords.
 * Never mutates inside string literals unless a token repairs to a known keyword.
 */
export function fixLookalikes(text: string): LookalikeResult {
  const lines = text.split(/\r?\n/);
  const changes: CodeChange[] = [];
  const updatedLines: string[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineNumber = lineIdx + 1;
    let out = '';
    let i = 0;
    let quoteChar: string | null = null;

    while (i < line.length) {
      const ch = line[i];

      // Track string literal state
      if (quoteChar) {
        if (ch === '\\' && i + 1 < line.length) {
          out += ch + line[i + 1];
          i += 2;
          continue;
        }
        if (ch === quoteChar) {
          quoteChar = null;
          out += ch;
          i++;
          continue;
        }

        // Inside string literal: NEVER modify unless an exact token repairs to a known keyword
        if (/[A-Za-z0-9_]/.test(ch)) {
          let j = i + 1;
          while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) {
            j++;
          }
          const tok = line.slice(i, j);
          const kw = KEYWORD_LOOKALIKE_MAP[tok];
          if (kw) {
            changes.push({
              step: 'lookalikes',
              line: lineNumber,
              description: `Replaced "${tok}" with keyword "${kw}"`,
            });
            out += kw;
          } else {
            out += tok;
          }
          i = j;
          continue;
        }

        out += ch;
        i++;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        quoteChar = ch;
        out += ch;
        i++;
        continue;
      }

      // Skip single-line // or # comments outside strings
      if (
        (ch === '/' && line[i + 1] === '/') ||
        (ch === '#' && (i === 0 || /\s/.test(line[i - 1])))
      ) {
        out += line.slice(i);
        break;
      }

      // Token outside string literal
      if (/[A-Za-z0-9_]/.test(ch)) {
        let j = i + 1;
        while (j < line.length && /[A-Za-z0-9_.]/.test(line[j])) {
          // Stop before trailing dot at end of expression
          if (
            line[j] === '.' &&
            (j + 1 >= line.length || !/[A-Za-z0-9_]/.test(line[j + 1]))
          ) {
            break;
          }
          j++;
        }
        const tok = line.slice(i, j);

        const kw = KEYWORD_LOOKALIKE_MAP[tok];
        if (kw) {
          changes.push({
            step: 'lookalikes',
            line: lineNumber,
            description: `Replaced "${tok}" with "${kw}"`,
          });
          out += kw;
          i = j;
          continue;
        }

        const fixedNum = tryFixNumericToken(tok);
        if (fixedNum) {
          changes.push({
            step: 'lookalikes',
            line: lineNumber,
            description: `Fixed numeric lookalike "${tok}" -> "${fixedNum}"`,
          });
          out += fixedNum;
          i = j;
          continue;
        }

        // Handle clear standalone O -> 0 or l -> 1 in value positions (e.g. "= O;", "[O]", "return O;", "=-l")
        if (tok === 'O' || tok === 'l') {
          const trimmedOut = out.trimEnd();
          const prevNonSpace = trimmedOut.slice(-1);
          const beforeUnaryMinus =
            prevNonSpace === '-'
              ? trimmedOut.slice(0, -1).trimEnd().slice(-1)
              : '';
          const restTrimmed = line.slice(j).trimStart();
          const nextNonSpace = restTrimmed[0] ?? '';
          const precededByValueCtx =
            prevNonSpace === '=' ||
            prevNonSpace === '[' ||
            prevNonSpace === ',' ||
            /\b(?:return|case)\s+$/.test(out) ||
            (prevNonSpace === '-' &&
              (beforeUnaryMinus === '=' ||
                beforeUnaryMinus === '(' ||
                beforeUnaryMinus === '[' ||
                beforeUnaryMinus === ',' ||
                beforeUnaryMinus === ':' ||
                /\breturn\s+-$/.test(trimmedOut)));
          const followedByDelim =
            nextNonSpace === ';' ||
            nextNonSpace === ']' ||
            nextNonSpace === ',' ||
            nextNonSpace === ')' ||
            nextNonSpace === ':' ||
            nextNonSpace === '';

          if (precededByValueCtx && followedByDelim) {
            const replacement = tok === 'O' ? '0' : '1';
            changes.push({
              step: 'lookalikes',
              line: lineNumber,
              description: `Fixed standalone "${tok}" -> "${replacement}"`,
            });
            out += replacement;
            i = j;
            continue;
          }
        }

        out += tok;
        i = j;
        continue;
      }

      out += ch;
      i++;
    }

    updatedLines.push(out);
  }

  return {
    text: updatedLines.join('\n'),
    changes,
  };
}

/**
 * Conservative syntax-aware OCR glitch fixes (run only on confirmed code,
 * strictly outside strings & comments, recording every transformation).
 */
export function fixSyntaxGlitches(
  text: string,
  language: string,
): LookalikeResult {
  const lines = text.split(/\r?\n/);
  const changes: CodeChange[] = [];
  const updatedLines: string[] = [];

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    let line = lines[lineIdx];
    const lineNumber = lineIdx + 1;

    // Split non-comment code portion vs trailing comment outside quotes
    let out = '';
    let i = 0;
    let quoteChar: string | null = null;
    while (i < line.length) {
      const ch = line[i];

      if (quoteChar) {
        if (ch === '\\' && i + 1 < line.length) {
          out += ch + line[i + 1];
          i += 2;
          continue;
        }
        if (ch === quoteChar) {
          quoteChar = null;
        }
        out += ch;
        i++;
        continue;
      }

      if (ch === '"' || ch === "'" || ch === '`') {
        quoteChar = ch;
        out += ch;
        i++;
        continue;
      }

      // Preserve line comments verbatim (except '#(' or '#"' f-string prefixes inside calls/exprs)
      if (ch === '/' && line[i + 1] === '/') {
        out += line.slice(i);
        break;
      }

      if (ch === '#') {
        const nextCh = line[i + 1] ?? '';
        const isPythonOrUnknown = language === 'python' || language === 'unknown';
        const looksLikeFStringPrefix =
          isPythonOrUnknown &&
          (nextCh === '(' || nextCh === '"' || nextCh === "'") &&
          (/[=(,[]\s*$/.test(out) || /\b(?:print|return)\s*\(?\s*$/.test(out));

        if (looksLikeFStringPrefix) {
          out += 'f';
          changes.push({
            step: 'syntax',
            line: lineNumber,
            description: `Replaced "#${nextCh}" with "f${nextCh}"`,
          });
          i++;
          continue;
        }

        if (i === 0 || /\s/.test(line[i - 1])) {
          out += line.slice(i);
          break;
        }
      }

      // Slashed zero read as '@' or '®' in digits (e.g. 8@80) or delimited operator value contexts
      if (ch === '@' || ch === '\u00AE') {
        const prevChar = out.slice(-1);
        const nextChar = line[i + 1] ?? '';
        const insideDigits = /\d/.test(prevChar) && /\d/.test(nextChar);
        const prevTrim = out.trimEnd();
        const restTrim = line.slice(i + 1).trimStart();
        const nextNonSpace = restTrim[0] ?? '';
        const operatorValueCtx =
          (/(?:==|!=|<=|>=|[<>:[{=,]|\breturn|\bcase)$/.test(prevTrim) &&
            (nextNonSpace === '' ||
              /[,:;)\]=+\-*/%}]/.test(nextNonSpace) ||
              restTrim.startsWith('=>'))) ||
          (prevTrim.endsWith('(') && (nextNonSpace === ')' || nextNonSpace === ','));

        if (insideDigits || operatorValueCtx) {
          out += '0';
          changes.push({
            step: 'syntax',
            line: lineNumber,
            description: `Replaced misread "${ch}" with "0"`,
          });
          i++;
          continue;
        }
      }

      // Unbalanced empty parens/brackets misread as "[(]" or "{)" or "=-[...]"
      if (
        ch === '[' &&
        line.slice(i, i + 3) === '[(]' &&
        /[=,:([]\s*$|\breturn\s+$/.test(out)
      ) {
        out += '[]';
        changes.push({
          step: 'syntax',
          line: lineNumber,
          description: 'Repaired "[(]" to "[]"',
        });
        i += 3;
        continue;
      }

      if (
        ch === '{' &&
        line[i + 1] === ')' &&
        /[A-Za-z0-9_]$/.test(out)
      ) {
        out += '()';
        changes.push({
          step: 'syntax',
          line: lineNumber,
          description: 'Repaired "{)" to "()"',
        });
        i += 2;
        continue;
      }

      if (
        ch === '=' &&
        line[i + 1] === '-' &&
        (line[i + 2] === '[' || line[i + 2] === '{')
      ) {
        out += '=';
        changes.push({
          step: 'syntax',
          line: lineNumber,
          description: 'Removed stray "-" in "=-" before bracket',
        });
        i += 2;
        continue;
      }

      out += ch;
      i++;
    }

    line = out;

    // Repair Go/Rust function declaration trailing " f{" -> " {" when stray glyph precedes brace
    if (language === 'go' || language === 'rust') {
      const fBraceMatch = line.match(/^(\s*(?:func|fn)\b.+\))\s*(?:(\S.*?)\s+)?f\{(\s*)$/);
      if (fBraceMatch && fBraceMatch[2]) {
        line = `${fBraceMatch[1]} ${fBraceMatch[2]} {${fBraceMatch[3]}`;
        changes.push({
          step: 'syntax',
          line: lineNumber,
          description: 'Repaired trailing "f{" to "{" in function header',
        });
      }
    }

    // Repair missing Python block colon when next non-empty line indents deeper
    if (
      language === 'python' &&
      /^\s*(?:if\s+.+|elif\s+.+|else|for\s+\w+\s+in\s+.+|while\s+.+|def\s+\w+\s*\([^)]*\)|class\s+\w+(?:\([^)]*\))?)\s*$/.test(
        line,
      ) &&
      !/[:\\,([{]\s*$/.test(line)
    ) {
      const curIndent = (line.match(/^( *)/) || ['', ''])[1].length;
      let nextIndent: number | null = null;
      for (let k = lineIdx + 1; k < lines.length; k++) {
        if (lines[k].trim().length > 0) {
          nextIndent = (lines[k].match(/^( *)/) || ['', ''])[1].length;
          break;
        }
      }
      if (nextIndent !== null && nextIndent > curIndent) {
        line = `${line.trimEnd()}:`;
        changes.push({
          step: 'syntax',
          line: lineNumber,
          description: 'Restored missing ":" on indented Python block header',
        });
      }
    }

    updatedLines.push(line);
  }

  return {
    text: updatedLines.join('\n'),
    changes,
  };
}

/**
 * Computes per-line differences between original OCR text and cleaned output.
 */
export function computeCodeLineDiffs(
  originalText: string,
  cleanedText: string,
): CodeLineDiff[] {
  const origLines = originalText.split(/\r?\n/);
  const cleanLines = cleanedText.split(/\r?\n/);
  const maxLen = Math.max(origLines.length, cleanLines.length);
  const diffs: CodeLineDiff[] = [];

  for (let i = 0; i < maxLen; i++) {
    const orig = origLines[i] ?? '';
    const clean = cleanLines[i] ?? '';
    if (orig !== clean) {
      diffs.push({
        line: i + 1,
        original: orig,
        cleaned: clean,
      });
    }
  }
  return diffs;
}

/**
 * FR-COD-5: Checks for unbalanced brackets ((), [], {}) and unclosed quotes.
 */
export function checkBrackets(text: string): string[] {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);
  const stack: Array<{ char: string; expected: string; line: number }> = [];
  const pairs: Record<string, string> = {
    '(': ')',
    '[': ']',
    '{': '}',
  };
  const closers: Record<string, string> = {
    ')': '(',
    ']': '[',
    '}': '{',
  };

  let inTemplateLiteral = false;
  let templateStartLine = 0;

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx];
    const lineNum = lineIdx + 1;
    let quoteChar: '"' | "'" | null = null;
    let quoteStartLine = lineNum;

    for (let i = 0; i < line.length; i++) {
      const ch = line[i];

      if (quoteChar) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === quoteChar) {
          quoteChar = null;
        }
        continue;
      }

      if (inTemplateLiteral) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '`') {
          inTemplateLiteral = false;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        quoteChar = ch;
        quoteStartLine = lineNum;
        continue;
      }

      if (ch === '`') {
        inTemplateLiteral = true;
        templateStartLine = lineNum;
        continue;
      }

      // Skip line comments
      if (
        (ch === '/' && line[i + 1] === '/') ||
        (ch === '#' && (i === 0 || /\s/.test(line[i - 1])))
      ) {
        break;
      }

      if (ch in pairs) {
        stack.push({ char: ch, expected: pairs[ch], line: lineNum });
      } else if (ch in closers) {
        const hasMatchingOpener = stack.some((item) => item.expected === ch);
        if (!hasMatchingOpener) {
          warnings.push(`Line ${lineNum}: unexpected '${ch}'`);
        } else {
          while (stack.length > 0 && stack[stack.length - 1].expected !== ch) {
            const unclosed = stack.pop()!;
            warnings.push(`Line ${unclosed.line}: unclosed '${unclosed.char}'`);
          }
          stack.pop();
        }
      }
    }

    if (quoteChar) {
      warnings.push(`Line ${quoteStartLine}: unclosed quote ${quoteChar}`);
    }
  }

  if (inTemplateLiteral) {
    warnings.push(`Line ${templateStartLine}: unclosed template literal \``);
  }

  for (const unclosed of stack) {
    warnings.push(`Line ${unclosed.line}: unclosed '${unclosed.char}'`);
  }

  return warnings;
}

/**
 * FR-COD-4: Heuristic language classifier for detected code.
 * Supports: python, typescript, javascript, java, cpp, c, html, sql, json, shell, unknown.
 */
export function guessLanguage(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return 'unknown';
  }

  // JSON (complete or partial multi-line "key": value block, with optional leading line numbers)
  const unnumberedForJson = stripLineNumbers(trimmed).trim();
  if (
    (unnumberedForJson.startsWith('{') && unnumberedForJson.endsWith('}')) ||
    (unnumberedForJson.startsWith('[') && unnumberedForJson.endsWith(']'))
  ) {
    try {
      JSON.parse(unnumberedForJson);
      return 'json';
    } catch {
      if (/^\s*[{[]\s*\n?\s*["\u201C\u201D][^"\u201C\u201D]+["\u201C\u201D]\s*:/.test(unnumberedForJson)) {
        return 'json';
      }
    }
  }
  const jsonKeyValueLines = unnumberedForJson
    .split(/\r?\n/)
    .filter((l) =>
      /^\s*["\u201C\u201D][^"\u201C\u201D]+["\u201C\u201D]\s*:\s*\S+/.test(l),
    ).length;
  if (jsonKeyValueLines >= 2) {
    return 'json';
  }

  // HTML
  if (
    /<!DOCTYPE\s+html/i.test(trimmed) ||
    /<(html|div|span|body|head|script|style|button|input|h[1-6]|section|article|main)\b[^>]*>/i.test(
      trimmed,
    )
  ) {
    return 'html';
  }

  // CSS
  if (
    !/\b(function|const|let|var|def|func|fn|class|import|export)\b/.test(trimmed) &&
    ((/[.#]?[a-zA-Z_-][\w-]*\s*\{[^}]*[\w-]+\s*:\s*[^;{}]+;/s.test(trimmed)) ||
      (trimmed
        .split(/\r?\n/)
        .filter((l) =>
          /^\s*(?:display|padding|margin|border|border-radius|color|background(?:-color)?|font-(?:size|family|weight)|width|height|flex|grid|position|align-items|justify-content)\s*:\s*[^;]+;\s*$/i.test(
            l,
          ),
        ).length >= 2))
  ) {
    return 'css';
  }

  // SQL
  if (
    /\b(SELECT\s+.+\s+(?:FROM\b|$)|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE)\b/is.test(
      trimmed,
    )
  ) {
    return 'sql';
  }

  // C / C++
  if (/#include\s*<[^>]+>|#include\s*"[^"]+"/.test(trimmed)) {
    if (/\b(std::|cout|cin|vector|namespace|nullptr)\b/.test(trimmed)) {
      return 'cpp';
    }
    return 'c';
  }
  if (/\b(std::\w+|cout\s*<<)\b/.test(trimmed)) {
    return 'cpp';
  }
  if (
    /\bprintf\s*\(/.test(trimmed) &&
    (/\bint\s+main\s*\(/.test(trimmed) || /\bstruct\s+\w+/.test(trimmed))
  ) {
    return 'c';
  }

  // Java
  if (
    /\bpublic\s+class\s+\w+/.test(trimmed) ||
    /\bSystem\.out\.println\b/.test(trimmed) ||
    /\bimport\s+java\./.test(trimmed) ||
    /\bpublic\s+static\s+void\s+main\b/.test(trimmed)
  ) {
    return 'java';
  }

  // Rust
  if (
    /\bfn\s+\w+\s*\([^)]*\)\s*(?:->|\{)/.test(trimmed) ||
    /\blet\s+mut\s+\w+/.test(trimmed) ||
    /\b(?:println!|eprintln!|vec!|macro_rules!|Option<|Result<|Some\(|None\b)\b/.test(
      trimmed,
    ) &&
      (/\b(?:match|impl|trait|pub\s+fn|fn)\b/.test(trimmed) || /=>/.test(trimmed))
  ) {
    return 'rust';
  }

  // Go
  if (
    (/\bpackage\s+\w+/.test(trimmed) &&
      (/\bfunc\s+/.test(trimmed) || /\bfmt\.Print/.test(trimmed) || /:=/m.test(trimmed))) ||
    (/\bfunc\s+(?:\([^)]+\)\s*)?\w+\s*\([^)]*\)\s*(?:\([^)]*\)|[a-zA-Z0-9_*[\]]+)?\s*\{?/.test(
      trimmed,
    ) &&
      (/\bfmt\./.test(trimmed) ||
        /:=/m.test(trimmed) ||
        /\bpackage\s+\w+/.test(trimmed) ||
        /\bswitch\s*\{?/.test(trimmed) ||
        /\b(?:byte|rune)\b/.test(trimmed)))
  ) {
    return 'go';
  }

  // Python
  if (
    /\bdef\s+\w+\s*\([^)]*\)\s*:/.test(trimmed) ||
    /\belif\b.*:/.test(trimmed) ||
    /\bexcept\b.*:/.test(trimmed) ||
    /^\s*from\s+[\w.]+\s+import\s+/m.test(trimmed) ||
    /\bself\.\w+/.test(trimmed) ||
    /\bprint\s*\(/.test(trimmed) ||
    /^\s*(?:for\s+\w+\s+in\s+.+|(?:if|while)\s+.+(?:==|!=|<=|>=|<|>|%)\s*.*):\s*$/m.test(
      trimmed,
    )
  ) {
    if (!/;\s*$/m.test(trimmed) && !/\bfunction\s+\w+\s*\(/.test(trimmed)) {
      return 'python';
    }
  }

  // TypeScript vs JavaScript
  if (
    /\binterface\s+\w+\s*\{/.test(trimmed) ||
    /:\s*(?:string|number|boolean|unknown|never|void)\b/.test(trimmed) ||
    /\btypeof\s+import\s*\(/.test(trimmed) ||
    /^\s*[A-Za-z_]\w*\s*:\s*typeof\b/m.test(trimmed) ||
    /\btype\s+\w+\s*=/.test(trimmed) ||
    /\b(?:Record|Promise|Array|Partial|Readonly)<[^>]+>/.test(trimmed)
  ) {
    return 'typescript';
  }
  if (
    /\b(const|let|var)\s+\w+\s*=/.test(trimmed) ||
    /\b(?:async\s+)?function\s+\w+\s*\(/.test(trimmed) ||
    /(?:\([^)\n]*\)|[a-z_$][\w$]*)\s*(?<![=<>!])=>\s*(?:\{|\(|[a-z0-9_$"'`])/.test(
      trimmed,
    ) ||
    /\bconsole\.log\s*\(/.test(trimmed) ||
    /\bimport\s+.*\s+from\s+['"]/.test(trimmed)
  ) {
    return 'javascript';
  }

  // Shell / Bash
  if (
    /^#!\/(?:usr\/bin\/env\s+(?:ba)?sh|bin\/(?:ba)?sh)\b/i.test(trimmed) ||
    /^\s*(?:PS\s+[A-Za-z]:[^>]*>|\$)\s+/m.test(trimmed) ||
    /^\s*(?:npm|npx|pip|git|curl|docker|sudo|echo|export|set\s+-[euox]+)\s+/m.test(
      trimmed,
    ) ||
    (/^\s*if\s+\[/m.test(trimmed) && /\bfi\b/.test(trimmed))
  ) {
    return 'shell';
  }

  // YAML (multi-line unbraced key: value / list items without sentence periods)
  const trimmedLines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const yamlPairs = trimmedLines.filter((l) =>
    /^\s*(?:-\s+)?[a-zA-Z0-9_.-]+\s*:(?:\s+[^;{}]+|\s*$)/.test(l),
  );
  const hasNestedYaml = trimmedLines.some((l) =>
    /^\s{2,}(?:-\s+)?[a-zA-Z0-9_.-]+\s*:/.test(l),
  );
  if (
    !/[{};]/.test(trimmed) &&
    yamlPairs.length >= 2 &&
    (hasNestedYaml ||
      trimmedLines.some((l) => /^\s*-\s+\w+/.test(l)) ||
      (yamlPairs.length === trimmedLines.length &&
        trimmedLines.every(
          (l) =>
            /^\s*[a-z0-9_.-]+\s*:\s*\S+/i.test(l) &&
            !/[.?!]$/.test(l.trim()),
        )))
  ) {
    return 'yaml';
  }

  return 'unknown';
}

/**
 * Runs the cleanup pipeline in order, recording changes, language, and warnings.
 * Never mutates prose paragraphs unless options.forceCode is true.
 */
export function cleanText(
  text: string,
  options: CleanTextOptions = {},
): CleanTextResult {
  const detection = detectCode(text);
  if (!detection.isCode && !options.forceCode) {
    return {
      cleaned: text,
      changes: [],
      lineDiffs: [],
      language: 'unknown',
      warnings: [],
    };
  }

  const changes: CodeChange[] = [];
  let current = text;

  const afterLineNumbers = stripLineNumbers(current);
  if (afterLineNumbers !== current) {
    changes.push({
      step: 'line-numbers',
      line: 1,
      description: 'Stripped sequential line numbers',
    });
    current = afterLineNumbers;
  }

  const afterPrompts = stripPrompts(current);
  if (afterPrompts !== current) {
    changes.push({
      step: 'prompts',
      line: 1,
      description: 'Stripped shell/REPL prompt prefixes',
    });
    current = afterPrompts;
  }

  const afterQuotes = normalizeQuotes(current);
  if (afterQuotes !== current) {
    changes.push({
      step: 'quotes',
      line: 1,
      description: 'Normalized smart quotes to straight quotes',
    });
    current = afterQuotes;
  }

  const afterIndent = fixIndentation(current);
  if (afterIndent !== current) {
    changes.push({
      step: 'indentation',
      line: 1,
      description: 'Snapped indentation to consistent spacing',
    });
    current = afterIndent;
  }

  const lookalikeRes = fixLookalikes(current);
  if (lookalikeRes.text !== current) {
    changes.push(...lookalikeRes.changes);
    current = lookalikeRes.text;
  }

  const detectedLang = guessLanguage(current);
  const syntaxRes = fixSyntaxGlitches(current, detectedLang);
  if (syntaxRes.text !== current) {
    changes.push(...syntaxRes.changes);
    current = syntaxRes.text;
  }

  const warnings = checkBrackets(current);
  const language = guessLanguage(current);
  const lineDiffs = computeCodeLineDiffs(text, current);

  return {
    cleaned: current,
    changes,
    lineDiffs,
    language,
    warnings,
  };
}

function isClearProseLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length < 12) {
    return false;
  }
  if (/^(?:\s{3,}|\t)/.test(line)) {
    return false;
  }
  if (
    /^(?:#include|#!|def\s|class\s|if\s|elif\s|else:|for\s|while\s|try:|except\b|finally:|with\s|return\b|import\s|from\s|func\s|fn\s|impl\s|struct\s|enum\s|match\s|const\s|let\s|var\s|function\s|async\s|export\s|package\s|public\s|private\s|protected\s|SELECT\b|FROM\b|WHERE\b|INSERT\b|UPDATE\b|DELETE\b|CREATE\b|npm\s|npx\s|pip\s|git\s|curl\s|docker\s|set\s+-|\$\s|>>>\s|<\/?[a-zA-Z]|\/\/|\/\*|#|\*|\}|\]|\))/.test(
      trimmed,
    )
  ) {
    return false;
  }
  if (
    /[{};=<>[\]`\\]|=>|->|::|\|\||&&|\w+\s*\([^)]*\)/.test(trimmed)
  ) {
    return false;
  }
  const words = trimmed.split(/\s+/).filter((w) => /[A-Za-z]/.test(w));
  if (words.length < 4) {
    return false;
  }
  return /[.!?:]$/.test(trimmed);
}

interface RawSegment {
  lines: string[];
  startLine: number;
  endLine: number;
  blankLinesBefore: number;
  proseHint: boolean;
}

interface ClassifiedSegment extends RawSegment {
  kind: 'code' | 'prose';
  language: string;
}

/**
 * Segments a selection into independent prose and code blocks (splitting across
 * blank lines or prose/code transitions), cleaning each code block in its own
 * language context while leaving surrounding prose untouched.
 */
export function cleanMixedText(
  text: string,
  options: CleanTextOptions = {},
): CleanMixedResult {
  if (!text.trim()) {
    return {
      cleaned: text,
      changes: [],
      lineDiffs: [],
      language: 'unknown',
      warnings: [],
      blocks: [],
      codeBlockCount: 0,
      languages: [],
    };
  }

  const lines = text.split(/\r?\n/);
  const rawSegments: RawSegment[] = [];
  let blankRun = 0;
  let trailingBlanks = 0;

  let curLines: string[] = [];
  let curStart = 1;
  let curBlanksBefore = 0;
  let curProseHint = false;

  const flushCurrent = (endLine: number) => {
    if (curLines.length === 0) {
      return;
    }
    rawSegments.push({
      lines: curLines,
      startLine: curStart,
      endLine,
      blankLinesBefore: curBlanksBefore,
      proseHint: curProseHint,
    });
    curLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;
    if (line.trim() === '') {
      flushCurrent(lineNum - 1);
      blankRun++;
      continue;
    }

    const proseLine = isClearProseLine(line);
    if (curLines.length === 0) {
      curLines = [line];
      curStart = lineNum;
      curBlanksBefore = blankRun;
      curProseHint = proseLine;
      blankRun = 0;
      continue;
    }

    if (proseLine !== curProseHint) {
      flushCurrent(lineNum - 1);
      curLines = [line];
      curStart = lineNum;
      curBlanksBefore = 0;
      curProseHint = proseLine;
    } else {
      curLines.push(line);
    }
  }
  flushCurrent(lines.length);
  trailingBlanks = blankRun;

  // Initial segment classification
  const labeled: Array<
    RawSegment & { kind: 'code' | 'prose' | 'ambiguous'; language: string }
  > = rawSegments.map((seg) => {
    const raw = seg.lines.join('\n');
    if (seg.proseHint) {
      return { ...seg, kind: 'prose', language: 'unknown' };
    }
    const det = detectCode(raw);
    const lang = guessLanguage(raw);
    if (det.isCode || (lang !== 'unknown' && det.confidence >= 0.35)) {
      return { ...seg, kind: 'code', language: lang };
    }
    return { ...seg, kind: 'ambiguous', language: 'unknown' };
  });

  // Resolve ambiguous short fragments using neighboring context
  const resolved: ClassifiedSegment[] = [];
  for (let i = 0; i < labeled.length; i++) {
    const seg = labeled[i];
    let kind: 'code' | 'prose' = seg.kind === 'code' ? 'code' : 'prose';
    let language = seg.language;

    if (seg.kind === 'ambiguous') {
      const prevResolved = resolved[resolved.length - 1];
      const nextRaw = labeled[i + 1];
      const wholeDocCode = detectCode(text).isCode && !labeled.some((s) => s.kind === 'prose');
      if (wholeDocCode || prevResolved?.kind === 'code' || nextRaw?.kind === 'code') {
        kind = 'code';
        language =
          prevResolved?.kind === 'code'
            ? prevResolved.language
            : nextRaw?.kind === 'code'
              ? nextRaw.language
              : guessLanguage(text);
      }
    }

    const prev = resolved[resolved.length - 1];
    const shouldMergeCode =
      prev &&
      prev.kind === 'code' &&
      kind === 'code' &&
      (prev.language === language ||
        prev.language === 'unknown' ||
        language === 'unknown');
    const shouldMergeProse =
      prev && prev.kind === 'prose' && kind === 'prose';

    if (shouldMergeCode || shouldMergeProse) {
      const gapLines = Array.from({ length: seg.blankLinesBefore }, () => '');
      prev.lines = [...prev.lines, ...gapLines, ...seg.lines];
      prev.endLine = seg.endLine;
      if (prev.language === 'unknown' && language !== 'unknown') {
        prev.language = language;
      }
    } else {
      resolved.push({
        lines: [...seg.lines],
        startLine: seg.startLine,
        endLine: seg.endLine,
        blankLinesBefore: seg.blankLinesBefore,
        proseHint: seg.proseHint,
        kind,
        language,
      });
    }
  }

  const hasCodeSeg = resolved.some((s) => s.kind === 'code');
  if (!hasCodeSeg && options.forceCode) {
    const single = cleanText(text, { forceCode: true });
    return {
      ...single,
      blocks: [
        {
          kind: 'code',
          language: single.language,
          startLine: 1,
          endLine: lines.length,
          raw: text,
          cleaned: single.cleaned,
          changes: single.changes,
          lineDiffs: single.lineDiffs,
          warnings: single.warnings,
        },
      ],
      codeBlockCount: 1,
      languages: single.language !== 'unknown' ? [single.language] : [],
    };
  }

  const blocks: ExtractedBlock[] = [];
  const allChanges: CodeChange[] = [];
  const allDiffs: CodeLineDiff[] = [];
  const allWarnings: string[] = [];
  const outputParts: string[] = [];

  const hasAnyProseSegment = resolved.some((s) => s.kind === 'prose');
  for (let i = 0; i < resolved.length; i++) {
    const seg = resolved[i];
    let raw = seg.lines.join('\n');
    const prefix =
      i === 0
        ? '\n'.repeat(seg.blankLinesBefore)
        : '\n'.repeat(1 + seg.blankLinesBefore);

    if (seg.kind === 'code') {
      // Strip box-padding offset on embedded code blocks inside mixed prose+code pages
      if (hasAnyProseSegment) {
        const nonEmpty = seg.lines.filter((l) => l.trim().length > 0);
        const indents = nonEmpty.map((l) => (l.match(/^( *)/) || ['', ''])[1].length);
        const minInd = indents.length > 0 ? Math.min(...indents) : 0;
        const maxInd = indents.length > 0 ? Math.max(...indents) : 0;
        if (minInd > 0) {
          raw = seg.lines
            .map((l) => {
              if (l.trim().length === 0) return '';
              const trimmedLeading = l.slice(minInd);
              // Snap 1-space baseline OCR jitter when whole block is flat top-level
              if (maxInd - minInd <= 1) {
                return trimmedLeading.replace(/^ /, '');
              }
              return trimmedLeading;
            })
            .join('\n');
        }
      }
      const res = cleanText(raw, { forceCode: true });
      const offset = seg.startLine - 1;
      const changes = res.changes.map((c) => ({ ...c, line: c.line + offset }));
      const lineDiffs = res.lineDiffs.map((d) => ({ ...d, line: d.line + offset }));
      const lang =
        res.language !== 'unknown' ? res.language : seg.language;
      blocks.push({
        kind: 'code',
        language: lang,
        startLine: seg.startLine,
        endLine: seg.endLine,
        raw,
        cleaned: res.cleaned,
        changes,
        lineDiffs,
        warnings: res.warnings,
      });
      allChanges.push(...changes);
      allDiffs.push(...lineDiffs);
      allWarnings.push(...res.warnings);
      outputParts.push(`${prefix}${res.cleaned}`);
    } else {
      blocks.push({
        kind: 'prose',
        language: 'unknown',
        startLine: seg.startLine,
        endLine: seg.endLine,
        raw,
        cleaned: raw,
        changes: [],
        lineDiffs: [],
        warnings: [],
      });
      outputParts.push(`${prefix}${raw}`);
    }
  }

  if (trailingBlanks > 0) {
    outputParts.push('\n'.repeat(trailingBlanks));
  }

  const codeBlocks = blocks.filter((b) => b.kind === 'code');
  const languages: string[] = [];
  for (const b of codeBlocks) {
    if (b.language !== 'unknown' && !languages.includes(b.language)) {
      languages.push(b.language);
    }
  }

  return {
    cleaned: outputParts.join(''),
    changes: allChanges,
    lineDiffs: allDiffs,
    language: languages[0] ?? 'unknown',
    warnings: allWarnings,
    blocks,
    codeBlockCount: codeBlocks.length,
    languages,
  };
}

/**
 * Formats extracted text for Markdown copy: wraps each code block in its own
 * fenced block with language tag while leaving prose blocks unfenced.
 */
export function formatMixedAsMarkdown(result: CleanMixedResult): string {
  if (result.blocks.length === 0) {
    return result.cleaned;
  }
  if (result.blocks.length === 1 && result.blocks[0].kind === 'code') {
    const lang =
      result.blocks[0].language !== 'unknown' ? result.blocks[0].language : '';
    return `\`\`\`${lang}\n${result.blocks[0].cleaned}\n\`\`\``;
  }
  return result.blocks
    .map((block) => {
      if (block.kind === 'code') {
        const lang = block.language !== 'unknown' ? block.language : '';
        return `\`\`\`${lang}\n${block.cleaned}\n\`\`\``;
      }
      return block.cleaned;
    })
    .join('\n\n');
}
