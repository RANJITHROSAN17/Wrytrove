import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import {
  toggleBold,
  toggleBulletList,
  toggleHeading,
  toggleInlineCode,
  toggleItalic,
  toggleNumberedList,
  toggleQuote,
  toggleStrikethrough,
  toggleTaskList,
  type Span,
  type TextEdit,
} from '../src/markdown-format';

/**
 * Invariants every Markdown command must satisfy, checked exhaustively instead of case by case.
 *
 * These exist because the old commands were written against "a word" and broke on text people
 * actually select: a word that was already bold, a caret inside `**bold**`, two list lines with
 * different indentation, or a blank line in the middle of a selection. Each assertion below is a
 * rule a user can state in one sentence, so a failure names the surprise rather than a fixture.
 */

function apply(text: string, edit: TextEdit | null): string {
  if (!edit) return text;
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
}

/** Dispatch through CodeMirror the way the editor does; an out-of-range selection throws. */
function dispatch(text: string, edit: TextEdit | null): EditorState | null {
  if (!edit) return null;
  return EditorState.create({ doc: text }).update({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.selection.from, head: edit.selection.to },
  }).state;
}

const INLINE_COMMANDS = [
  { name: 'bold', run: toggleBold, marks: ['**', '__'] },
  { name: 'italic', run: toggleItalic, marks: ['*', '_'] },
  { name: 'inline code', run: toggleInlineCode, marks: ['`'] },
  { name: 'strikethrough', run: toggleStrikethrough, marks: ['~~'] },
] as const;

/** Count the non-overlapping occurrences of a marker. */
function count(text: string, marker: string): number {
  let total = 0;
  let index = text.indexOf(marker);
  while (index >= 0) {
    total += 1;
    index = text.indexOf(marker, index + marker.length);
  }
  return total;
}

describe('inline command invariants', () => {
  for (const command of INLINE_COMMANDS) {
    it(`${command.name}: pressing it twice restores the original text`, () => {
      for (const source of ['word', 'two words', 'a word here', 'Ünïcode wörd']) {
        const span: Span = { from: 0, to: source.length };
        const once = apply(source, command.run(source, span));
        expect(once, `${command.name} on "${source}"`).not.toBe(source);
        const twice = apply(once, command.run(once, { from: 0, to: once.length }));
        expect(twice, `${command.name} twice on "${source}"`).toBe(source);
      }
    });

    it(`${command.name}: never grows the marker count when re-applied to its own output`, () => {
      const source = 'a marked word sits here';
      const once = apply(source, command.run(source, { from: 2, to: 14 }));
      const twice = apply(once, command.run(once, { from: 2, to: once.indexOf(' ', 3) }));
      const marker = command.marks[0];
      expect(count(twice, marker)).toBeLessThanOrEqual(2);
    });

    it(`${command.name}: produces a valid CodeMirror transaction in every selection shape`, () => {
      const text = 'alpha beta gamma';
      for (let from = 0; from <= text.length; from++) {
        for (let to = from; to <= text.length; to++) {
          const edit = command.run(text, { from, to });
          const state = dispatch(text, edit);
          if (!state) continue;
          expect(state.selection.main.from, `${command.name} ${from}-${to}`).toBeGreaterThanOrEqual(0);
          expect(state.selection.main.to, `${command.name} ${from}-${to}`).toBeLessThanOrEqual(state.doc.length);
        }
      }
    });
  }

  it('unwraps a caret that sits inside existing emphasis', () => {
    expect(apply('**bold**', toggleBold('**bold**', { from: 2, to: 2 }))).toBe('bold');
    expect(apply('_it_', toggleItalic('_it_', { from: 2, to: 2 }))).toBe('it');
    expect(apply('`code`', toggleInlineCode('`code`', { from: 3, to: 3 }))).toBe('code');
    expect(apply('~~gone~~', toggleStrikethrough('~~gone~~', { from: 3, to: 3 }))).toBe('gone');
  });

  it('unwraps a partially selected word instead of nesting a second pair', () => {
    // Previously produced `****he**llo**`, which renders as literal asterisks.
    expect(apply('**hello**', toggleBold('**hello**', { from: 2, to: 4 }))).toBe('hello');
    const sentence = 'text **hello** end';
    const hello = sentence.indexOf('hello');
    expect(apply(sentence, toggleBold(sentence, { from: hello, to: hello + 2 }))).toBe('text hello end');
  });

  it('switches bold to italic in one press instead of producing three markers', () => {
    // Previously produced `***word***`, which is bold *and* italic rather than italic.
    expect(apply('**word**', toggleItalic('**word**', { from: 2, to: 6 }))).toBe('_word_');
  });

  it('refuses to wrap a fragment that already starts with an unclosed marker', () => {
    // Wrapping this would produce `****hello**`; leaving the document alone is the safe answer.
    expect(toggleBold('**hello**', { from: 0, to: 5 })).toBeNull();
    expect(toggleInlineCode('`code`', { from: 0, to: 3 })).toBeNull();
  });

  it('never wraps across a blank line, which is not inline emphasis', () => {
    expect(toggleBold('one\n\ntwo', { from: 0, to: 9 })).toBeNull();
    expect(toggleItalic('one\n\ntwo', { from: 0, to: 9 })).toBeNull();
  });

  it('keeps markers off adjacent word characters', () => {
    // `_` inside a word is not emphasis in most parsers, so `*` is the fallback.
    expect(toggleItalic('pwordx', { from: 1, to: 5 })?.insert).toBe('*word*');
    // `__` cannot open or close inside a word either, so bold always writes `**`.
    expect(toggleBold('awordx', { from: 1, to: 5 })?.insert).toBe('**word**');
    expect(toggleBold('a word ', { from: 2, to: 6 })?.insert).toBe('**word**');
  });
});

describe('line command invariants', () => {
  const LINE_COMMANDS = [
    { name: 'bullets', run: toggleBulletList, adds: '- ' },
    { name: 'numbers', run: toggleNumberedList, adds: '1. ' },
    { name: 'tasks', run: toggleTaskList, adds: '- [ ] ' },
    { name: 'quote', run: toggleQuote, adds: '> ' },
  ] as const;

  for (const command of LINE_COMMANDS) {
    it(`${command.name}: applying twice restores the original lines`, () => {
      for (const source of ['one', 'one\ntwo', '  indented\ntwo', '- dash\ntext']) {
        const once = apply(source, command.run(source, { from: 0, to: source.length }));
        const twice = apply(once, command.run(once, { from: 0, to: once.length }));
        expect(twice, `${command.name} on ${JSON.stringify(source)}`).toBe(source);
      }
    });

    it(`${command.name}: a blank line never gains a marker`, () => {
      const source = 'one\n\ntwo';
      const once = apply(source, command.run(source, { from: 0, to: source.length }));
      expect(once.split('\n')[1]).toBe('');
    });

    it(`${command.name}: never nests a marker inside an already-marked line`, () => {
      const source = '  - dash\n- plain';
      const once = apply(source, command.run(source, { from: 0, to: source.length }));
      expect(once).not.toContain('-   -');
      expect(once).not.toContain('- -');
    });
  }

  it('removes the marker that was added, not any marker it recognises', () => {
    // A quoted list must come back as a list, not as bare text.
    expect(apply('> - item', toggleQuote('> - item', { from: 0, to: 8 }))).toBe('- item');
    expect(apply('> # heading', toggleQuote('> # heading', { from: 0, to: 11 }))).toBe('# heading');
  });

  it('numbers only content lines, so a blank line in the middle does not create a gap', () => {
    const source = 'a\n\nb';
    expect(apply(source, toggleNumberedList(source, { from: 0, to: source.length }))).toBe('1. a\n\n2. b');
  });

  it('does not treat one list marker as another when toggling', () => {
    // A numbered line is not a bullet: pressing Bullets must add a bullet, not silently renumber.
    const source = '1. a\n2. b';
    const once = apply(source, toggleBulletList(source, { from: 0, to: source.length }));
    expect(apply(once, toggleBulletList(once, { from: 0, to: once.length }))).toBe(source);
  });

  it('leaves blank lines alone when adding a heading', () => {
    const source = 'title\n\nbody';
    expect(apply(source, toggleHeading(source, { from: 0, to: source.length }))).toBe('# title\n\n# body');
  });
});

describe('line command indentation', () => {
  it('restores the exact indentation it removed', () => {
    const text = '  indented\ntwo';
    for (const toggle of [toggleBulletList, toggleNumberedList, toggleTaskList]) {
      const edit = toggle(text, { from: 0, to: text.length });
      expect(edit, 'edit').not.toBeNull();
      const applied = apply(text, edit);
      expect(applied, `first pass of ${toggle.name}`).not.toBe(text);
      // Pressing again restores the original bytes, indentation included.
      expect(apply(applied, toggle(applied, { from: 0, to: applied.length }))).toBe(text);
    }
  });
});
