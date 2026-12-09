/**
 * markdown-format — Markdown shortcuts and typographic transforms.
 *
 * Every entry-level notepad has Ctrl+B and Ctrl+I; most Markdown editors (Typora, iA Writer,
 * Obsidian) also toggle headings, links, quotes, lists and code, and "smart" punctuation that
 * turns quotes and dashes into typographic characters. Wrytrove does the same **without** an
 * extra dependency: these are pure functions over `{from, to, text}` so they are unit-tested
 * exactly like the rest of the editor core.
 *
 * Contract for every `toggle*` function:
 *  - It returns `null` when the transform does not apply (for example a selection spanning
 *    three lines for bold), and the caller leaves the document untouched.
 *  - `from`/`to` are UTF-16 offsets into `text`; the replacement is literal text, so CodeMirror
 *    records one ordinary undo step.
 */

export interface Span {
  from: number;
  to: number;
}

export interface TextEdit {
  from: number;
  to: number;
  insert: string;
  /** Selection after the change: either a caret (`from === to`) or a range. */
  selection: Span;
}

const WORD = /[\p{L}\p{N}\p{M}]/u;

/** Grow a bare caret to the word under it, which is what people expect from Ctrl+B. */
export function wordAt(text: string, span: Span): Span {
  if (span.from !== span.to) return span;
  let from = span.from;
  let to = span.to;
  while (from > 0 && WORD.test(text[from - 1])) from--;
  while (to < text.length && WORD.test(text[to])) to++;
  return { from, to };
}

/**
 * How an emphasis marker may attach to neighbouring characters. A CommonMark left-flanking
 * delimiter cannot be followed by whitespace, and `_` may only open emphasis when it is not
 * preceded by a word character. Ignoring these rules is what produced broken output on text
 * that was already marked up, such as `a *word* b` → `a *_word_* b`.
 */
type MarkerStyle = 'strong' | 'emphasis' | 'strike' | 'code';

interface MarkerPolicy {
  /** Every spelling this toggle treats as "the same" wrapper. */
  readonly variants: readonly string[];
  /** True when `marker` may open emphasis at `index` in `text`. */
  readonly canOpen: (marker: string, before: string) => boolean;
  /** True when `marker` may close emphasis at `index` in `text`. */
  readonly canClose: (marker: string, after: string) => boolean;
}

const MARKER_POLICIES: Readonly<Record<MarkerStyle, MarkerPolicy>> = {
  strong: {
    // `**` first: it is valid in every position, so it is what new emphasis is written with.
    // `__` is still recognised when unwrapping text that already uses it.
    variants: ['**', '__'],
    // `**word**` is the always-valid spelling. `__word__` is accepted only where nothing touches
    // the markers, because `__` next to a word character reads as snake_case.
    canOpen: (marker, before) => marker === '__' ? !WORD.test(before) : true,
    canClose: (marker, after) => marker === '__' ? !WORD.test(after) : true,
  },
  emphasis: {
    // `_` reads better in prose and cannot eat an adjacent word; `*` is the fallback whenever
    // `_` would sit against a word character (snake_case) or inside an existing `**strong**`.
    variants: ['_', '*'],
    // A `*` may open or close next to a word character (that is how `foo*bar*` is written);
    // `_` may not, or it would turn into snake_case.
    canOpen: (marker, before) => marker === '*' || !WORD.test(before),
    canClose: (marker, after) => marker === '*' || !WORD.test(after),
  },
  strike: { variants: ['~~'], canOpen: () => true, canClose: () => true },
  code: { variants: ['`'], canOpen: () => true, canClose: () => true },
};

/**
 * The marked span that contains the selection: an opener before it and a closer after it.
 * Selecting *part* of bold text and pressing bold means "this span is bold" — unwrap it — not
 * "wrap the fragment again", which produced `****he**llo**` and rendered as literal asterisks.
 *
 * A bare caret is grown to the word it sits in first: clicking into `**bold**` and pressing bold
 * must unwrap that word, not bolt a pair of markers onto the caret position.
 *
 * The opener has to *touch* the selection (or the word around it); a marker followed by a space
 * is bullet punctuation, not emphasis.
 */
function enclosingMarkedSpan(
  text: string,
  span: Span,
  policy: MarkerPolicy,
): { from: number; to: number; marker: string } | null {
  const lineStart = text.lastIndexOf('\n', Math.max(0, span.from - 1)) + 1;
  const lineEndRaw = text.indexOf('\n', span.to);
  const lineEnd = lineEndRaw < 0 ? text.length : lineEndRaw;
  const inner = wordAt(text, span);
  for (const marker of policy.variants) {
    const length = marker.length;
    // The opener ends exactly where the marked text begins: `**` then a word, not `*` then `*h`.
    const openEnd = inner.from;
    const openStart = text.slice(openEnd - length, openEnd) === marker ? openEnd - length : -1;
    if (openStart < lineStart) continue;
    // An opener followed by a space is bullet punctuation, not emphasis.
    if (text[openEnd] === ' ') continue;
    if (!policy.canOpen(marker, text[openStart - 1] ?? '')) continue;
    const closeStart = text.indexOf(marker, inner.to);
    if (closeStart < 0 || closeStart + length > lineEnd) continue;
    // The closer starts where the marked text ends; `word*` then `*` is a single `**` pair.
    if (text[closeStart - 1] === marker[0] && marker.length === 1) continue;
    if (text[closeStart + length] === marker[0]) continue;
    return { from: openStart, to: closeStart + length, marker };
  }
  return null;
}

/**
 * Apply or remove an emphasis wrapper.
 *
 * The steps are ordered, and each one exists because the previous behaviour was wrong on text
 * people actually select:
 *
 *  1. A selection that already contains its own pair (`**wor|d**`) is unwrapped in place. This is
 *     what makes the same command twice a no-op.
 *  2. A selection that is a *fragment* of marked text (`**he|llo**`, caret inside `**bold**`) is
 *     that whole span, so it is unwrapped rather than wrapped again — the old code produced
 *     `****he**llo**`, which renders as literal asterisks.
 *  3. Text already attached to the selection edges is unwrapped in place, or re-spelled with
 *     this command's canonical marker (bold → italic is a conversion, not `***bold italic***`).
 *  4. A selection that begins with an unclosed marker is refused: wrapping it would corrupt the
 *     paragraph.
 *  5. Otherwise insert, choosing the spelling that can legally attach to the neighbouring text.
 */
function toggleWrap(text: string, rawSpan: Span, style: MarkerStyle): TextEdit | null {
  // A bare caret is grown to the word under it. Without this, the pair was inserted at the caret
  // and the word was never marked — Ctrl+B inside `hello` did nothing visible.
  const span = wordAt(text, rawSpan);
  const selected = text.slice(span.from, span.to);
  const policy = MARKER_POLICIES[style];
  // Never wrap across a blank line: `**` around two paragraphs is not emphasis in any parser.
  if (selected.includes('\n\n')) return null;

  // 1. The selection contains its own pair, or is a fragment of a marked span (`**wor|d**`,
  //    `**he|llo**`, a caret inside `**bold**`). Unwrap the whole span in place: wrapping a
  //    fragment again is what produced `****he**llo**`.
  for (const marker of policy.variants) {
    const length = marker.length;
    if (
      selected.length > length * 2
      && selected.startsWith(marker) && selected.endsWith(marker)
      && text[span.from - 1] !== marker[0] && text[span.to] !== marker[0]
    ) {
      const insert = selected.slice(length, selected.length - length);
      return { from: span.from, to: span.to, insert, selection: { from: span.from, to: span.from + insert.length } };
    }
  }
  const enclosing = enclosingMarkedSpan(text, span, policy);
  if (enclosing) {
    const insert = text.slice(enclosing.from + enclosing.marker.length, enclosing.to - enclosing.marker.length);
    return { from: enclosing.from, to: enclosing.to, insert, selection: { from: enclosing.from, to: enclosing.from + insert.length } };
  }

  // 3. A pair of another emphasis spelling attached from outside. `**word**` + Italic must
  //    become `_word_`, not `***word***` (bold *and* italic) or `*_word_*`.
  if (style === 'strong' || style === 'emphasis') {
    const openRun = /[*_]$/u.exec(text.slice(0, span.from));
    const closeRun = /^[*_]/u.exec(text.slice(span.to));
    if (openRun && closeRun) {
      const char = openRun[0];
      let openLength = 0;
      while (openLength < 8 && text[span.from - openLength - 1] === char) openLength++;
      let closeLength = 0;
      while (closeLength < 8 && text[span.to + closeLength] === char) closeLength++;
      const runStyle = openLength >= 2 && closeLength >= 2 ? 'strong' : openLength === 1 && closeLength === 1 ? 'emphasis' : null;
      if (runStyle && runStyle !== style) {
        const marker = style === 'strong' ? '__' : '_';
        return {
          from: span.from - openLength,
          to: span.to + closeLength,
          insert: `${marker}${selected}${marker}`,
          selection: { from: span.from - openLength, to: span.from - openLength + selected.length + marker.length * 2 },
        };
      }
    }
  }

  // 4. A pair attached from outside the selection.
  for (const marker of policy.variants) {
    const length = marker.length;
    const start = span.from - length;
    const end = span.to + length;
    if (start < 0 || end > text.length) continue;
    if (text.slice(start, span.from) !== marker || text.slice(span.to, end) !== marker) continue;
    if (!policy.canOpen(marker, text[start - 1] ?? '')) continue;
    if (!policy.canClose(marker, text[end] ?? '')) continue;
    // Re-spell with this command's canonical marker so bold → italic is a conversion rather
    // than `***word***`, which means bold *and* italic.
    const target = policy.variants[0];
    if (marker !== target) {
      return {
        from: start,
        to: end,
        insert: `${target}${selected}${target}`,
        selection: { from: start, to: start + selected.length + target.length * 2 },
      };
    }
    return { from: start, to: end, insert: selected, selection: { from: start, to: start + selected.length } };
  }
  if (!selected.length) {
    // A bare caret inside a marked span means the same thing as selecting it.
    const enclosing = enclosingMarkedSpan(text, span, policy);
    if (enclosing) {
      const insert = text.slice(enclosing.from + enclosing.marker.length, enclosing.to - enclosing.marker.length);
      return { from: enclosing.from, to: enclosing.to, insert, selection: { from: enclosing.from, to: enclosing.from + insert.length } };
    }
  }

  // 5. An opener with no closer inside the selection would nest into broken markup.
  if (policy.variants.some((marker) => selected.startsWith(marker) && !selected.endsWith(marker))) return null;

  // 6. Insert.
  // `**word**` is the universally safe spelling; `__word__` is chosen only when nothing touches
  // the markers, which is where it reads better and cannot be mistaken for snake_case.
  const beforeChar = text[span.from - 1] ?? '';
  const afterChar = text[span.to] ?? '';
  const strict = (candidate: string): boolean =>
    policy.canOpen(candidate, beforeChar) && policy.canClose(candidate, afterChar);
  const marker = policy.variants.find(strict) ?? policy.variants[0];
  const length = marker.length;
  if (!selected.length) {
    return { from: span.from, to: span.to, insert: `${marker}${marker}`, selection: { from: span.from + length, to: span.from + length } };
  }
  return {
    from: span.from,
    to: span.to,
    insert: `${marker}${selected}${marker}`,
    selection: { from: span.from + length, to: span.from + length + selected.length },
  };
}

export function toggleBold(text: string, span: Span): TextEdit | null {
  return toggleWrap(text, span, 'strong');
}

export function toggleItalic(text: string, span: Span): TextEdit | null {
  return toggleWrap(text, span, 'emphasis');
}

export function toggleInlineCode(text: string, span: Span): TextEdit | null {
  return toggleWrap(text, span, 'code');
}

export function toggleStrikethrough(text: string, span: Span): TextEdit | null {
  return toggleWrap(text, span, 'strike');
}

/** Line-based helpers share this shape: they operate on the whole selected lines. */
interface LineRange { start: number; end: number; lines: string[]; }

export function selectedLines(text: string, span: Span): LineRange {
  const startOfLine = text.lastIndexOf('\n', Math.max(0, span.from - 1)) + 1;
  let endOfSelection = span.to;
  // A selection that ends exactly at a line start does not include that next line.
  if (span.to > span.from && text[span.to - 1] === '\n') endOfSelection = span.to - 1;
  const nextBreak = text.indexOf('\n', endOfSelection);
  const end = nextBreak < 0 ? text.length : nextBreak;
  // Keep a trailing newline in the replaced range so block edits never fuse two lines.
  const inclusiveEnd = nextBreak < 0 ? end : nextBreak;
  return { start: startOfLine, end: inclusiveEnd, lines: text.slice(startOfLine, end).split('\n') };
}

/**
 * Shared undo pattern for block markers. It is anchored to the *start* of the line, so text that
 * merely looks like a different marker (`  - item` selected while un-quoting) is left alone.
 * The old catch-all variant stripped every recognised prefix, which is how `-   - a` appeared.
 */
const BLOCK_PREFIX_REMOVE: Readonly<Record<string, RegExp>> = {
  // Exactly the prefix that `linePrefixEdit` adds is removed, so indentation that came before
  // the marker is preserved and `-   item` comes back as `  item`, not `item`.
  quote: /^(\s{0,3})>\s?/u,
  bullets: /^(\s{0,3})[-*+]\s/u,
  numbers: /^(\s{0,3})\d+[.)]\s/u,
  tasks: /^(\s{0,3})[-*+]\s\[[ xX]\]\s/u,
};

function linePrefixEdit(
  text: string,
  span: Span,
  kind: keyof typeof BLOCK_PREFIX_REMOVE,
  prefix: (index: number) => string,
  toggle: (line: string) => boolean,
): TextEdit | null {
  const range = selectedLines(text, span);
  if (!range.lines.length) return null;
  // Blank lines carry no content, so they are skipped rather than gaining a marker.
  const contentLines = range.lines.filter((line) => line.trim().length > 0);
  if (!contentLines.length) return null;
  if (contentLines.every(toggle)) {
    const remove = BLOCK_PREFIX_REMOVE[kind];
    // Put the indentation back: a nested list item must stay nested after its marker is removed.
    const removed = range.lines.map((line) => {
      const match = remove.exec(line);
      return match ? `${match[1] ?? ''}${line.slice(match[0].length)}` : line;
    });
    const insert = removed.join('\n');
    return { from: range.start, to: range.end, insert, selection: { from: range.start, to: range.start + insert.length } };
  }
  // Renumbering counts only real content lines, so a blank line in the middle does not create a gap.
  let index = 0;
  const added = range.lines.map((line) => {
    if (!line.trim().length) return line;
    return prefix(index++) + line;
  });
  const insert = added.join('\n');
  return { from: range.start, to: range.end, insert, selection: { from: range.start, to: range.start + insert.length } };
}

/** Cycle `#` → `##` → `###` → plain on the selected lines. */
export function toggleHeading(text: string, span: Span, level?: number): TextEdit | null {
  const range = selectedLines(text, span);
  if (!range.lines.length) return null;
  const currentLevels = range.lines.map((line) => /^\s{0,3}(#{1,6})\s/u.exec(line)?.[1].length ?? 0);
  const uniform = currentLevels.every((value) => value === currentLevels[0]);
  // Cycle # → ## → … → ###### → plain. A document only has six levels, so the last step clears.
  const next = level !== undefined ? level
    : uniform && currentLevels[0] >= 1 && currentLevels[0] < 6 ? currentLevels[0] + 1
    : uniform && currentLevels[0] === 6 ? 0
    : 1;
  const lines = range.lines.map((line) => {
    // A blank line is not a heading: leave it exactly as it is.
    if (!line.trim().length) return line;
    const bare = line.replace(/^\s{0,3}#{1,6}\s+/u, '');
    return next === 0 ? bare : `${'#'.repeat(next)} ${bare}`;
  });
  const insert = lines.join('\n');
  return { from: range.start, to: range.end, insert, selection: { from: range.start, to: range.start + insert.length } };
}

export function toggleQuote(text: string, span: Span): TextEdit | null {
  return linePrefixEdit(text, span, 'quote', () => '> ', (line) => /^\s{0,3}>/u.test(line));
}

export function toggleBulletList(text: string, span: Span): TextEdit | null {
  return linePrefixEdit(text, span, 'bullets', () => '- ', (line) => /^\s*[-*+]\s+/u.test(line));
}

export function toggleNumberedList(text: string, span: Span): TextEdit | null {
  return linePrefixEdit(text, span, 'numbers', (index) => `${index + 1}. `, (line) => /^\s*\d+[.)]\s/u.test(line));
}

export function toggleTaskList(text: string, span: Span): TextEdit | null {
  return linePrefixEdit(text, span, 'tasks', () => '- [ ] ', (line) => /^\s*[-*+]\s+\[[ xX]\]\s/u.test(line));
}

/** Turn the selection into a Markdown link; with no selection, insert `[text](url)`. */
export function wrapLink(text: string, span: Span, url = ''): TextEdit {
  const selected = text.slice(span.from, span.to) || 'link text';
  const insert = `[${selected}](${url})`;
  const urlStart = span.from + 1 + selected.length + 2;
  return {
    from: span.from,
    to: span.to,
    insert,
    selection: url ? { from: urlStart, to: urlStart + url.length } : { from: urlStart, to: urlStart },
  };
}

/** Insert a fenced code block around the selection, preserving an obvious language guess. */
export function wrapCodeBlock(text: string, span: Span, language = ''): TextEdit {
  const range = selectedLines(text, span);
  const body = text.slice(range.start, range.end);
  const fence = '```';
  const insert = `${fence}${language}\n${body}\n${fence}`;
  return { from: range.start, to: range.end, insert, selection: { from: range.start, to: range.start + insert.length } };
}

/* ---------------------------------------------------------------------------------------- *
 * Smart typography
 * ---------------------------------------------------------------------------------------- */

const OPENERS = new Set(['(', '[', '{', '<', '\u2018', '\u201c', '\u00ab', '-']);

/**
 * Convert straight quotes, ellipses and dashes. Applied only to newly typed characters, so
 * existing text is never rewritten behind the user's back.
 */
export function smartCharacter(text: string, at: number, typed: string): string | null {
  const previous = at > 0 ? text[at - 1] : '';
  switch (typed) {
    case '"': {
      const atStart = !previous || /\s/u.test(previous) || OPENERS.has(previous);
      return atStart ? '\u201c' : '\u201d';
    }
    case "'":
      // Apostrophes inside a word become a curly apostrophe: "don't" → "don’t".
      if (previous && WORD.test(previous)) return '\u2019';
      return at === 0 || /\s/u.test(previous) || OPENERS.has(previous) ? '\u2018' : '\u2019';
    case '.':
      // A second dot turns into an ellipsis; the first one is left alone.
      return previous === '.' ? '\u2026' : null;
    case '-':
      // The second dash of a `--` becomes an em dash.
      return previous === '-' ? '\u2014' : null;
    case ' ':
      return null;
    default:
      return null;
  }
}

/** Replace `--` / `...` / straight quotes in an existing selection (a command, not a surprise). */
export function applySmartTypography(input: string): string {
  let result = '';
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (char === '"' || char === "'") {
      const replacement = smartCharacter(input, index, char);
      result += replacement ?? char;
    } else if (char === '.' && input[index + 1] === '.') {
      // "..." or "...." collapse to a single ellipsis.
      while (input[index + 1] === '.') index++;
      result += '\u2026';
    } else if (char === '-' && input[index + 1] === '-') {
      while (input[index + 1] === '-') index++;
      result += '\u2014';
    } else result += char;
  }
  return result;
}

/* Line operations live in `line-ops.ts`; re-exported here so callers have one import site. */
export { LINE_OPERATIONS, applyLineOperation, type LineOperation } from './line-ops';
