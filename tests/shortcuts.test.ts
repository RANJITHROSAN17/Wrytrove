import { describe, expect, it } from 'vitest';
import { sanitizeKeybindings } from '../src/keybindings';
import { menuMove, modShortcut, resolveEditorShortcut, type ModShortcutContext } from '../src/shortcuts';

const chord = (overrides: Partial<ModShortcutContext> & { key: string }): ModShortcutContext => ({
  shiftKey: false, altKey: false, markdownBuffer: false, hasSelection: false, ...overrides,
});

describe('modShortcut', () => {
  it('maps the plain workbench chords', () => {
    const expected: Record<string, string> = {
      n: 'new', o: 'open', s: 'save', w: 'close', f: 'find',
      h: 'replace', b: 'sidebar', p: 'quick-open', g: 'goto-line', ',': 'settings',
    };
    for (const [ key, action ] of Object.entries(expected)) {
      expect(modShortcut(chord({ key }))).toEqual({ kind: 'action', action });
    }
  });

  it('reserves Ctrl+B for bold only in a Markdown note with a selection', () => {
    expect(modShortcut(chord({ key: 'b', markdownBuffer: true, hasSelection: true })))
      .toEqual({ kind: 'format', format: 'bold' });
    // A plain-text buffer, or a Markdown note with a bare caret, keeps the documented sidebar chord.
    expect(modShortcut(chord({ key: 'b', markdownBuffer: true }))).toEqual({ kind: 'action', action: 'sidebar' });
    expect(modShortcut(chord({ key: 'b', hasSelection: true }))).toEqual({ kind: 'action', action: 'sidebar' });
  });

  it('formats on Ctrl+I and Ctrl+K whenever no modifier narrows the meaning', () => {
    expect(modShortcut(chord({ key: 'i' }))).toEqual({ kind: 'format', format: 'italic' });
    expect(modShortcut(chord({ key: 'k' }))).toEqual({ kind: 'format', format: 'link' });
    expect(modShortcut(chord({ key: 'i', markdownBuffer: true, hasSelection: true })))
      .toEqual({ kind: 'format', format: 'italic' });
  });

  it('resolves shifted chords whatever case the browser reports', () => {
    // Shift makes `KeyboardEvent.key` uppercase. Both cases must resolve, because a real keypress
    // delivers "S" and the old lowercase-only comparison made Ctrl+Shift+S a dead key.
    for (const key of ['s', 'S']) {
      expect(resolveEditorShortcut(chord({ key, shiftKey: true })).shortcut)
        .toEqual({ kind: 'action', action: 'save-as' });
      expect(resolveEditorShortcut(chord({ key: 'f', shiftKey: true })).shortcut)
        .toEqual({ kind: 'action', action: 'find-files' });
    }
    expect(modShortcut(chord({ key: 'b', shiftKey: true }))).toBeNull();
    expect(modShortcut(chord({ key: 'p', shiftKey: true }))).toBeNull();
  });

  it('declines everything with Alt, so Alt-chords stay with their own handlers', () => {
    for (const key of ['n', 'd', 'b', 's', 'i']) {
      expect(modShortcut(chord({ key, altKey: true }))).toBeNull();
    }
  });

  it('leaves unbound keys and editor keys alone', () => {
    for (const key of ['z', 'y', 'x', 'a', 'v', 'c', 'space']) {
      expect(modShortcut(chord({ key }))).toBeNull();
    }
  });
});

describe('menuMove', () => {
  it('starts at the first or last item when focus is outside the menu', () => {
    expect(menuMove('ArrowDown', -1, 3)).toBe(0);
    expect(menuMove('ArrowUp', -1, 3)).toBe(2);
  });

  it('wraps in both directions', () => {
    expect(menuMove('ArrowDown', 2, 3)).toBe(0);
    expect(menuMove('ArrowUp', 0, 3)).toBe(2);
    expect(menuMove('ArrowDown', 0, 3)).toBe(1);
  });

  it('honours Home and End', () => {
    expect(menuMove('Home', 2, 5)).toBe(0);
    expect(menuMove('End', 1, 5)).toBe(4);
  });

  it('ignores other keys and empty menus', () => {
    expect(menuMove('Enter', 0, 3)).toBeNull();
    expect(menuMove('ArrowDown', 0, 0)).toBeNull();
  });
});

describe('resolveEditorShortcut with user keybindings and built-in guards', () => {
  it('routes customized chords to their remapped action and unbinds the old chord', () => {
    const bindings = sanitizeKeybindings([{ commandId: 'file.save', chord: 'Ctrl+Shift+L' }]);
    const customSave = resolveEditorShortcut(chord({ key: 'L', shiftKey: true }), bindings);
    expect(customSave.shortcut).toEqual({ kind: 'action', action: 'save' });
    expect(customSave.conflict).toBeNull();

    const oldSave = resolveEditorShortcut(chord({ key: 's' }), bindings);
    expect(oldSave.shortcut).toBeNull();
  });

  it('gives protected commands precedence and reports deterministic conflicts', () => {
    const bindings = sanitizeKeybindings([{ commandId: 'file.save', chord: 'Ctrl+,' }]);
    const res = resolveEditorShortcut(chord({ key: ',' }), bindings);
    expect(res.shortcut).toEqual({ kind: 'action', action: 'settings' });
    expect(res.conflict).toEqual({ chord: 'Ctrl+,', commands: ['settings.open', 'file.save'] });
  });

  it('routes every former built-in chord through user bindings so it can be remapped', () => {
    // The regression this guards: New/Close/Replace/Save As/Quick Open/Go to Line/Split used to be
    // answered by the resolver's own table *before* bindings were read, so an edited row was a lie.
    const moved = sanitizeKeybindings([{ commandId: 'tab.close', chord: 'Ctrl+Shift+W' }]);
    expect(resolveEditorShortcut(chord({ key: 'W', shiftKey: true }), moved).shortcut)
      .toEqual({ kind: 'action', action: 'close' });
    const movedNew = sanitizeKeybindings([{ commandId: 'file.new', chord: 'Ctrl+Shift+N' }]);
    expect(resolveEditorShortcut(chord({ key: 'N', shiftKey: true }), movedNew).shortcut)
      .toEqual({ kind: 'action', action: 'new' });
    const movedSplit = sanitizeKeybindings([{ commandId: 'view.split', chord: 'Ctrl+Shift+X' }]);
    expect(resolveEditorShortcut(chord({ key: 'X', shiftKey: true }), movedSplit).shortcut)
      .toEqual({ kind: 'action', action: 'toggle-split' });
  });

  it('keeps the chords that are decided before bindings untouched', () => {
    // Ctrl+I/K are inline formatting and Ctrl+Shift+F is folder search: still reserved, still fixed.
    const hijack = sanitizeKeybindings([{ commandId: 'file.save', chord: 'Ctrl+Shift+F' }]);
    const res = resolveEditorShortcut(chord({ key: 'F', shiftKey: true }), hijack);
    expect(res.reservedConflict).toBe('Find in folder');
  });

  it('keeps built-in navigation chords intact even when customized to collide', () => {
    const bindings = sanitizeKeybindings([{ commandId: 'file.save', chord: 'Ctrl+B' }]);
    const res = resolveEditorShortcut(chord({ key: 'b' }), bindings);
    expect(res.shortcut).toEqual({ kind: 'action', action: 'sidebar' });
    expect(res.reservedConflict).toBe('Toggle sidebar / Bold');
  });
});
