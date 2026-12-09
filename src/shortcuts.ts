import {
  DEFAULT_KEYBINDINGS,
  RESERVED_NAVIGATION_CHORDS,
  formatChordFromKey,
  resolveKeybinding,
  sanitizeKeybindings,
  type KeybindingConflict,
  type KeybindingEntry,
} from './keybindings';

/**
 * Pure keyboard decisions lifted out of `main.ts`'s single keydown handler.
 *
 * The handler stays in `main.ts` because it mutates the editor; the *decisions* — which chord wins,
 * where a menu's focus moves — live here so they can be tested without a browser or a CodeMirror
 * view. `Ctrl+B` is the interesting case: it means "bold" only in a Markdown note with a selection,
 * and "toggle sidebar" everywhere else.
 */
export type FormatShortcut = 'bold' | 'italic' | 'link';

export type ModShortcut =
  | { kind: 'format'; format: FormatShortcut }
  | { kind: 'action'; action: string }
  | null;

export interface EditorShortcutResolution {
  readonly shortcut: ModShortcut;
  readonly conflict: KeybindingConflict | null;
  readonly reservedConflict: string | null;
}

/**
 * Chords whose meaning is decided before keybindings are consulted, because it depends on the
 * buffer: `Ctrl+B` is bold inside a Markdown selection and toggle-sidebar everywhere else. These
 * are the same entries as `RESERVED_NAVIGATION_CHORDS`, kept here as the resolution table.
 */
const FIXED_MOD_ACTIONS: Record<string, string> = { b: 'sidebar' };

export interface ModShortcutContext {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  /** True when the active buffer is a Markdown note. */
  markdownBuffer: boolean;
  /** True when the editor has a non-empty selection. */
  hasSelection: boolean;
}

function resolveBuiltinShortcut(context: ModShortcutContext): ModShortcut {
  const { shiftKey, altKey, markdownBuffer, hasSelection } = context;
  // `KeyboardEvent.key` is uppercase when Shift is held ("F", not "f"), so every shifted chord used
  // to miss this table and fall through to nothing: Ctrl+Shift+F and Ctrl+Shift+S were advertised in
  // the menus and did nothing. Compare case-insensitively — the modifiers carry the meaning.
  const key = context.key.toLowerCase();
  if (altKey) return null;
  if (!shiftKey) {
    if (key === 'i') return { kind: 'format', format: 'italic' };
    if (key === 'k') return { kind: 'format', format: 'link' };
    if (key === 'b') {
      return markdownBuffer && hasSelection
        ? { kind: 'format', format: 'bold' }
        : { kind: 'action', action: 'sidebar' };
    }
    const builtin = FIXED_MOD_ACTIONS[key];
    if (builtin) return { kind: 'action', action: builtin };
  }
  // Ctrl+Shift+S is Save As's own default row now, so it must NOT be answered here — otherwise the
  // hard-coded answer wins and the editable row would be decorative. Ctrl+Shift+F stays: folder
  // search has no binding row and is consulted before user bindings on purpose.
  if (shiftKey && key === 'f') return { kind: 'action', action: 'find-files' };
  return null;
}

/**
 * Resolve a Ctrl/Cmd chord for the editor using `src/keybindings.ts` defaults while preserving all
 * documented `modShortcut()` invariants (such as keeping `Ctrl+Shift+P` separate from `modShortcut`
 * and returning null for Alt chords).
 */
export function modShortcut(context: ModShortcutContext): ModShortcut {
  const { key, shiftKey, altKey } = context;
  if (altKey) return null;
  const builtin = resolveBuiltinShortcut(context);
  // Keep Ctrl+Shift+F out of modShortcut (handled as Ctrl+Shift+F in main/resolveEditorShortcut).
  if (builtin && !(shiftKey && key === 'f')) return builtin;
  if (shiftKey) return null;
  const chord = formatChordFromKey(context);
  if (!chord) return null;
  // Every row in the default table is now a real, remappable command — including New, Close,
  // Replace, Save As, Quick Open, Go to Line and Split, which used to be answered by this
  // function's own hard-coded table and so could never be rebound.
  const bound = resolveKeybinding(chord, DEFAULT_KEYBINDINGS);
  return bound ? { kind: 'action', action: bound.action } : null;
}

/**
 * Resolve a Ctrl/Cmd chord against active user keybindings (`src/keybindings.ts`), keeping
 * built-in navigation intact and surfacing any chord conflict deterministically.
 */
export function resolveEditorShortcut(
  context: ModShortcutContext,
  bindings?: readonly KeybindingEntry[],
): EditorShortcutResolution {
  if (context.altKey) return { shortcut: null, conflict: null, reservedConflict: null };
  const chord = formatChordFromKey(context);
  if (!chord) return { shortcut: null, conflict: null, reservedConflict: null };

  const effective = bindings ? sanitizeKeybindings(bindings) : DEFAULT_KEYBINDINGS;
  const custom = resolveKeybinding(chord, effective);

  // Built-in navigation & formatting chords are never overridden by custom keybindings.
  const builtin = resolveBuiltinShortcut(context);
  if (builtin) {
    const reservedLabel = RESERVED_NAVIGATION_CHORDS.get(chord) ?? null;
    return {
      shortcut: builtin,
      conflict: custom?.conflict ?? null,
      reservedConflict: custom && reservedLabel ? reservedLabel : null,
    };
  }

  if (custom) {
    return {
      shortcut: { kind: 'action', action: custom.action },
      conflict: custom.conflict,
      reservedConflict: null,
    };
  }

  // Fallback for shifted Ctrl+Shift+P only if custom bindings didn't reassign it, or non-overridden defaults.
  return { shortcut: null, conflict: null, reservedConflict: null };
}

/**
 * Next focusable index for arrow/Home/End navigation inside an open menu, or null when the key is
 * not a navigation key or the menu is empty. `current` is -1 when focus is outside the menu.
 */
export function menuMove(key: string, current: number, count: number): number | null {
  if (count <= 0) return null;
  if (key === 'Home' || key === 'ArrowDown' && current < 0) return 0;
  if (key === 'End' || key === 'ArrowUp' && current < 0) return count - 1;
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return null;
  const delta = key === 'ArrowDown' ? 1 : -1;
  return (current + delta + count) % count;
}
