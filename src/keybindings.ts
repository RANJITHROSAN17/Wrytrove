export type CommandId =
  | 'settings.open'
  | 'commandPalette.open'
  | 'file.save'
  | 'file.saveAs'
  | 'file.open'
  | 'file.new'
  | 'tab.close'
  | 'search.find'
  | 'search.replace'
  | 'workspace.quickOpen'
  | 'editor.gotoLine'
  | 'view.split'
  | 'ai.askDocument';

export interface KeybindingEntry {
  readonly commandId: CommandId;
  readonly chord: string;
  readonly protected?: boolean;
}

export interface KeybindingConflict {
  readonly chord: string;
  readonly commands: readonly CommandId[];
}

export interface KeybindingResolution {
  readonly commandId: CommandId;
  readonly action: string;
  readonly conflict: KeybindingConflict | null;
}

export const COMMAND_ACTIONS: Readonly<Record<CommandId, { action: string; label: string }>> = {
  'settings.open': { action: 'settings', label: 'Open Settings' },
  'commandPalette.open': { action: 'command-palette', label: 'Command Palette' },
  'file.save': { action: 'save', label: 'Save' },
  'file.saveAs': { action: 'save-as', label: 'Save As' },
  'file.open': { action: 'open', label: 'Open Files' },
  'file.new': { action: 'new', label: 'New File' },
  'tab.close': { action: 'close', label: 'Close Tab' },
  'search.find': { action: 'find', label: 'Find' },
  'search.replace': { action: 'replace', label: 'Replace' },
  'workspace.quickOpen': { action: 'quick-open', label: 'Quick Open' },
  'editor.gotoLine': { action: 'goto-line', label: 'Go to Line' },
  'view.split': { action: 'toggle-split', label: 'Toggle Split View' },
  'ai.askDocument': { action: 'ai-ask', label: 'Ask Document' },
};

/**
 * Chords the editor and the tab strip own directly, so a custom binding must never take them.
 *
 * This list is deliberately short. New, Close, Replace, Save As, Quick Open, Go to Line and Split
 * used to be here *and* hard-coded in the keydown resolver, which is why they could not be
 * remapped: the built-in check ran before user bindings and won every time. They are now ordinary
 * `DEFAULT_KEYBINDINGS` rows. What is left is what genuinely has another meaning before bindings are
 * consulted — inline formatting (`Ctrl+B`/`I`/`K`, where `Ctrl+B` is bold inside a Markdown selection
 * and toggle-sidebar everywhere else), folder search, and tab cycling.
 */
export const RESERVED_NAVIGATION_CHORDS: ReadonlyMap<string, string> = new Map([
  ['Ctrl+B', 'Toggle sidebar / Bold'],
  ['Ctrl+I', 'Italic'],
  ['Ctrl+K', 'Link'],
  ['Ctrl+Shift+F', 'Find in folder'],
  ['Ctrl+Tab', 'Next tab'],
  ['Ctrl+Shift+Tab', 'Previous tab'],
]);

export const DEFAULT_KEYBINDINGS: readonly KeybindingEntry[] = [
  { commandId: 'settings.open', chord: 'Ctrl+,', protected: true },
  { commandId: 'commandPalette.open', chord: 'Ctrl+Shift+P', protected: true },
  { commandId: 'file.save', chord: 'Ctrl+S' },
  { commandId: 'file.saveAs', chord: 'Ctrl+Shift+S' },
  { commandId: 'file.open', chord: 'Ctrl+O' },
  { commandId: 'file.new', chord: 'Ctrl+N' },
  { commandId: 'tab.close', chord: 'Ctrl+W' },
  { commandId: 'search.find', chord: 'Ctrl+F' },
  { commandId: 'search.replace', chord: 'Ctrl+H' },
  { commandId: 'workspace.quickOpen', chord: 'Ctrl+P' },
  { commandId: 'editor.gotoLine', chord: 'Ctrl+G' },
  { commandId: 'view.split', chord: 'Ctrl+\\' },
  { commandId: 'ai.askDocument', chord: 'Ctrl+Shift+A' },
];

/**
 * Every chord a row may legitimately hold. `formatChordFromKey` only ever produces `Ctrl+` with an
 * optional `Shift`, so a binding outside that shape (a bare key, Alt, or a function key) would parse
 * but can never fire. Rejecting it at the input is honest; silently storing a dead chord is not.
 */
export function isBindableChord(chord: string): boolean {
  const parts = normalizeChord(chord).split('+');
  if (parts[0] !== 'Ctrl') return false;
  const rest = parts.slice(1);
  const shifted = rest[0] === 'Shift';
  const keys = shifted ? rest.slice(1) : rest;
  if (keys.length !== 1) return false;
  const key = keys[0];
  if (!key) return false;
  // Single characters, plus the named keys the resolver can be handed.
  return key.length === 1 || ['Tab', 'Space'].includes(key);
}

const VALID_COMMAND_IDS = new Set<string>(DEFAULT_KEYBINDINGS.map((b) => b.commandId));
const COMMAND_ORDER = new Map<CommandId, number>(DEFAULT_KEYBINDINGS.map((b, i) => [b.commandId, i]));

export function normalizeChord(chord: string): string {
  return chord
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1).toLowerCase()))
    .join('+');
}

export function formatChordFromKey(context: { key: string; shiftKey: boolean; altKey: boolean }): string | null {
  if (context.altKey) return null;
  const rawKey = context.key;
  if (!rawKey || ['Control', 'Meta', 'Shift', 'Alt'].includes(rawKey)) return null;
  const keyPart = rawKey === ' ' ? 'Space' : rawKey.length === 1 ? rawKey.toUpperCase() : rawKey;
  return normalizeChord(`Ctrl+${context.shiftKey ? 'Shift+' : ''}${keyPart}`);
}

export function sanitizeKeybindings(raw: unknown): KeybindingEntry[] {
  const byCommand = new Map<CommandId, KeybindingEntry>(
    DEFAULT_KEYBINDINGS.map((b) => [b.commandId, { ...b }]),
  );

  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.commandId !== 'string' || !VALID_COMMAND_IDS.has(rec.commandId)) continue;
      if (typeof rec.chord !== 'string') continue;
      const normalized = normalizeChord(rec.chord);
      if (!normalized || normalized.length > 40) continue;
      const cmd = rec.commandId as CommandId;
      const existing = byCommand.get(cmd);
      byCommand.set(cmd, {
        commandId: cmd,
        chord: normalized,
        protected: existing?.protected,
      });
    }
  }

  // Ensure protected commands always retain a non-empty chord.
  for (const def of DEFAULT_KEYBINDINGS) {
    if (def.protected) {
      const current = byCommand.get(def.commandId);
      if (!current || !current.chord) {
        byCommand.set(def.commandId, { ...def });
      }
    }
  }

  return Array.from(byCommand.values());
}

export function detectKeybindingConflicts(bindings: readonly KeybindingEntry[]): KeybindingConflict[] {
  const byChord = new Map<string, CommandId[]>();
  for (const b of bindings) {
    const norm = normalizeChord(b.chord);
    if (!norm) continue;
    const list = byChord.get(norm) ?? [];
    list.push(b.commandId);
    byChord.set(norm, list);
  }

  const conflicts: KeybindingConflict[] = [];
  for (const [chord, commands] of byChord.entries()) {
    if (commands.length > 1) {
      conflicts.push({ chord, commands });
    }
  }
  return conflicts;
}

export interface BuiltInShortcutConflict {
  readonly chord: string;
  readonly commandId: CommandId;
  readonly reservedFor: string;
}

/** Detect bindings whose chord collides with built-in navigation so callers can warn and keep navigation intact. */
export function detectReservedNavigationConflicts(bindings: readonly KeybindingEntry[]): BuiltInShortcutConflict[] {
  const out: BuiltInShortcutConflict[] = [];
  for (const b of bindings) {
    const norm = normalizeChord(b.chord);
    const reservedFor = RESERVED_NAVIGATION_CHORDS.get(norm);
    if (reservedFor) {
      out.push({ chord: norm, commandId: b.commandId, reservedFor });
    }
  }
  return out;
}

export function resolveKeybinding(
  chord: string,
  bindings: readonly KeybindingEntry[] = DEFAULT_KEYBINDINGS,
): KeybindingResolution | null {
  const norm = normalizeChord(chord);
  if (!norm) return null;
  const sanitized = sanitizeKeybindings(bindings);
  const matches = sanitized
    .filter((b) => normalizeChord(b.chord) === norm)
    .sort((a, b) => {
      if (Boolean(a.protected) !== Boolean(b.protected)) return a.protected ? -1 : 1;
      return (COMMAND_ORDER.get(a.commandId) ?? 0) - (COMMAND_ORDER.get(b.commandId) ?? 0);
    });
  if (matches.length === 0) return null;
  const winner = matches[0];
  const conflict = matches.length > 1 ? { chord: norm, commands: matches.map((m) => m.commandId) } : null;
  return {
    commandId: winner.commandId,
    action: COMMAND_ACTIONS[winner.commandId].action,
    conflict,
  };
}

export function getCommandChord(commandId: CommandId, bindings: readonly KeybindingEntry[] = DEFAULT_KEYBINDINGS): string {
  const found = sanitizeKeybindings(bindings).find((b) => b.commandId === commandId);
  return found?.chord ?? DEFAULT_KEYBINDINGS.find((b) => b.commandId === commandId)!.chord;
}

export function resetKeybindings(): KeybindingEntry[] {
  return DEFAULT_KEYBINDINGS.map((b) => ({ ...b }));
}
