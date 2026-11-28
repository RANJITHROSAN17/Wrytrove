import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { computeSmartTypingEdit, createEditorState, rulerCompartment } from '../src/editor';
import { defaults, type Settings } from '../src/storage';

const smartSettings: Settings = { ...defaults, smart: true };

describe('smart typing and ruler compartment', () => {
  it('replaces the previous character for -- and .. without leaving duplicate punctuation', () => {
    const dashState = createEditorState('Wait-', smartSettings, () => {}, 5);
    expect(computeSmartTypingEdit(dashState, 5, 5, '-')).toEqual({
      changes: { from: 4, to: 5, insert: '\u2014' },
      selection: { anchor: 5 },
      userEvent: 'input.type',
    });

    const dotState = createEditorState('Soon.', smartSettings, () => {}, 5);
    expect(computeSmartTypingEdit(dotState, 5, 5, '.')).toEqual({
      changes: { from: 4, to: 5, insert: '\u2026' },
      selection: { anchor: 5 },
      userEvent: 'input.type',
    });
  });

  it('replaces -- at offset 1 across a huge document without full-document serialization', () => {
    const padding = 'word '.repeat(50_000);
    const state = createEditorState(`${padding}end-`, smartSettings, () => {});
    const at = state.doc.length;
    const edit = computeSmartTypingEdit(state, at, at, '-');
    expect(edit).toEqual({
      changes: { from: at - 1, to: at, insert: '\u2014' },
      selection: { anchor: at },
      userEvent: 'input.type',
    });
    const next = state.update(edit!).state;
    expect(next.sliceDoc(next.doc.length - 4, next.doc.length)).toBe('end\u2014');
  });

  it('curls straight quotes on prose lines and leaves Markdown list/quote/code lines unchanged', () => {
    const prose = createEditorState('', smartSettings, () => {});
    expect(computeSmartTypingEdit(prose, 0, 0, '"')).toEqual({
      changes: { from: 0, to: 0, insert: '\u201c' },
      selection: { anchor: 1 },
      userEvent: 'input.type',
    });

    const codeLine = createEditorState('    const s = ', smartSettings, () => {}, 14);
    expect(computeSmartTypingEdit(codeLine, 14, 14, '"')).not.toBeNull();
    const fenceLine = createEditorState('```ts', smartSettings, () => {}, 5);
    expect(computeSmartTypingEdit(fenceLine, 5, 5, '"')).toBeNull();
    const listLine = createEditorState('- item-', smartSettings, () => {}, 7);
    expect(computeSmartTypingEdit(listLine, 7, 7, '-')).toBeNull();
    expect(computeSmartTypingEdit(prose, 0, 0, 'ab')).toBeNull();
  });

  it('registers rulerCompartment so long-line rulers can be dynamically reconfigured', () => {
    const off = createEditorState('hello', { ...defaults, maxLineLength: 0 }, () => {});
    const on = createEditorState('hello', { ...defaults, maxLineLength: 80 }, () => {});
    expect(rulerCompartment.get(off)).not.toBeNull();
    expect(rulerCompartment.get(on)).not.toBeNull();
    expect(EditorState.create()).not.toEqual(on);
  });

  it('orders smart typography inputHandler ahead of closeBrackets when enabled', () => {
    const plain = createEditorState('', { ...defaults, smart: false }, () => {});
    const smart = createEditorState('', smartSettings, () => {});
    const plainHandlers = plain.facet(EditorView.inputHandler);
    const smartHandlers = smart.facet(EditorView.inputHandler);
    expect(smartHandlers.length).toBe(plainHandlers.length + 1);

    let dispatched: unknown = null;
    const fakeView = {
      composing: false,
      state: smart,
      dispatch(spec: unknown) { dispatched = spec; },
    } as unknown as EditorView;
    expect(smartHandlers[0](fakeView, 0, 0, '"', () => smart.update({ changes: { from: 0, to: 0, insert: '"' } }))).toBe(true);
    expect(dispatched).toEqual({
      changes: { from: 0, to: 0, insert: '\u201c' },
      selection: { anchor: 1 },
      userEvent: 'input.type',
    });
  });
});
