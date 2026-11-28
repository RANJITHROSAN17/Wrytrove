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

/** Built-in unshifted Ctrl/Cmd chords that remain fixed outside user-configurable keybindings. */
const BUILTIN_MOD_ACTIONS: Record<string, string> = {
  n: 'new', w: 'close', h: 'replace', b: 'sidebar', p: 'quick-open', g: 'goto-line',
};

/** Actions owned by `src/keybindings.ts` defaults (when not overridden). */
const CONFIGURABLE_DEFAULT_ACTIONS = new Set(['settings', 'save', 'open', 'find']);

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
  const { key, shiftKey, altKey, markdownBuffer, hasSelection } = context;
  if (altKey) return null;
  if (!shiftKey) {
    if (key === 'i') return { kind: 'format', format: 'italic' };
    if (key === 'k') return { kind: 'format', format: 'link' };
    if (key === 'b') {
      return markdownBuffer && hasSelection
        ? { kind: 'format', format: 'bold' }
        : { kind: 'action', action: 'sidebar' };
    }
    const builtin = BUILTIN_MOD_ACTIONS[key];
    if (builtin) return { kind: 'action', action: builtin };
  }
  if (shiftKey && key === 's') return { kind: 'action', action: 'save-as' };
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
  const bound = resolveKeybinding(chord, DEFAULT_KEYBINDINGS);
  if (bound && CONFIGURABLE_DEFAULT_ACTIONS.has(bound.action)) {
    return { kind: 'action', action: bound.action };
  }
  return null;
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
