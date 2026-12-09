import { describe, expect, it } from 'vitest';
import { getDirection, resolveLocale, SECURITY_CONSENT_VERSION, t } from '../src/i18n';
import {
  DEFAULT_KEYBINDINGS,
  detectKeybindingConflicts,
  detectReservedNavigationConflicts,
  getCommandChord,
  isBindableChord,
  normalizeChord,
  resetKeybindings,
  sanitizeKeybindings,
} from '../src/keybindings';

describe('localization groundwork and RTL validation', () => {
  it('resolves locales with fallback to English and handles malformed inputs', () => {
    expect(resolveLocale('ta-IN')).toBe('ta');
    expect(resolveLocale('ar-SA')).toBe('ar');
    expect(resolveLocale('fr-FR')).toBe('en');
    expect(resolveLocale(null)).toBe('en');
    expect(resolveLocale(123)).toBe('en');
  });

  it('returns RTL direction for Arabic and LTR for English/Tamil', () => {
    expect(getDirection('ar')).toBe('rtl');
    expect(getDirection('en')).toBe('ltr');
    expect(getDirection('ta')).toBe('ltr');
  });

  it('falls back to English for missing bundle keys and ignores malformed overrides', () => {
    expect(SECURITY_CONSENT_VERSION).toBeGreaterThanOrEqual(1);
    expect(t('ta', 'command.save')).toBe('சேமி');
    expect(t('ta', 'security.cloudConsent')).toContain('Cloud AI requests');
    expect(t('en', 'keybindings.conflict', { chord: 'Ctrl+S', command: 'Save' })).toBe(
      'Shortcut Ctrl+S is already assigned to Save.',
    );
    expect(t('en', 'app.title', undefined, 'not-an-object')).toBe('Wrytrove');
    expect(t('en', 'app.title', undefined, { 'app.title': 42 })).toBe('Wrytrove');
  });

  it('round-trips Tamil, CJK, and emoji text through UTF-8 without surrogate corruption', () => {
    const samples = ['வணக்கம் தமிழ் 📝', '日本語テスト 🚀', 'مرحبا بالعالم'];
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const text of samples) {
      const bytes = encoder.encode(text);
      expect(decoder.decode(bytes)).toBe(text);
    }
  });
});

describe('user-configurable keybindings', () => {
  it('detects conflicting chords and normalizes key names', () => {
    expect(normalizeChord('ctrl + shift + p')).toBe('Ctrl+Shift+P');
    const bindings = sanitizeKeybindings([
      { commandId: 'file.save', chord: 'ctrl+f' },
    ]);
    const conflicts = detectKeybindingConflicts(bindings);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].chord).toBe('Ctrl+F');
    expect(conflicts[0].commands).toContain('file.save');
    expect(conflicts[0].commands).toContain('search.find');
  });

  it('sanitizes malformed persisted bindings and protects Settings/Command Palette', () => {
    const sanitized = sanitizeKeybindings([
      { commandId: 'settings.open', chord: '' },
      { commandId: 'unknown.cmd', chord: 'Ctrl+X' },
      'bad-entry',
    ]);
    const settings = sanitized.find((b) => b.commandId === 'settings.open');
    const palette = sanitized.find((b) => b.commandId === 'commandPalette.open');
    expect(settings?.chord).toBe('Ctrl+,');
    expect(palette?.chord).toBe('Ctrl+Shift+P');
    expect(resetKeybindings()).toEqual(DEFAULT_KEYBINDINGS);
    expect(getCommandChord('ai.askDocument', sanitized)).toBe('Ctrl+Shift+A');
  });

  it('flags collisions against the chords that are still fixed, and exposes localized Arabic strings', () => {
    // Ctrl+B stays reserved: it means bold inside a Markdown selection and toggle-sidebar elsewhere,
    // so it is decided before user bindings are consulted.
    const bindings = sanitizeKeybindings([{ commandId: 'file.save', chord: 'Ctrl+B' }]);
    const reserved = detectReservedNavigationConflicts(bindings);
    expect(reserved).toEqual([{ chord: 'Ctrl+B', commandId: 'file.save', reservedFor: 'Toggle sidebar / Bold' }]);
    expect(t('ar', 'command.settings')).toBe('فتح الإعدادات');
    expect(t('ar', 'command.save')).toBe('حفظ');
    expect(t('ar', 'keybindings.reset')).toBe('Reset all shortcuts to defaults');
  });

  it('lets a command take over a chord that used to be built in, and reports it as a conflict', () => {
    // Ctrl+W is Close Tab's own default now, so rebinding Save to it is a binding conflict that the
    // user can see and undo — not a silently ignored row, which is what it used to be.
    const bindings = sanitizeKeybindings([{ commandId: 'file.save', chord: 'Ctrl+W' }]);
    expect(detectReservedNavigationConflicts(bindings)).toEqual([]);
    expect(detectKeybindingConflicts(bindings)).toEqual([
      { chord: 'Ctrl+W', commands: ['file.save', 'tab.close'] },
    ]);
  });

  it('covers the documented commands instead of a six-row subset', () => {
    for (const id of ['file.saveAs', 'file.new', 'tab.close', 'search.replace', 'workspace.quickOpen', 'editor.gotoLine', 'view.split'] as const) {
      expect(DEFAULT_KEYBINDINGS.find((b) => b.commandId === id)).toBeTruthy();
    }
    // Distinct defaults: a table that shipped two equal chords would silently shadow one of them.
    const chords = DEFAULT_KEYBINDINGS.map((b) => b.chord);
    expect(new Set(chords).size).toBe(chords.length);
    expect(chords.every((chord) => isBindableChord(chord))).toBe(true);
  });

  it('rejects chords the resolver could never fire', () => {
    expect(isBindableChord('Ctrl+K')).toBe(true);
    expect(isBindableChord('ctrl + shift + L')).toBe(true);
    expect(isBindableChord('K')).toBe(false);
    expect(isBindableChord('Alt+K')).toBe(false);
    expect(isBindableChord('Ctrl+Alt+K')).toBe(false);
    expect(isBindableChord('Ctrl+Shift+Ctrl+K')).toBe(false);
  });
});

describe('direction-aware translation', () => {
  it('reports the language a string is really written in', async () => {
    const { resolveMessage } = await import('../src/i18n');
    expect(resolveMessage('ar', 'command.save')).toMatchObject({ text: 'حفظ', lang: 'ar', dir: 'rtl', translated: true });
    // No Arabic bundle entry: the reader gets English and the element must be marked LTR.
    expect(resolveMessage('ar', 'settings.localeCoverage')).toMatchObject({ lang: 'ar', dir: 'rtl' });
    expect(resolveMessage('ar', 'keybindings.reset')).toMatchObject({
      text: 'Reset all shortcuts to defaults',
      lang: 'en',
      dir: 'ltr',
      translated: false,
    });
  });

  it('explains that translation is partial instead of implying full localization', async () => {
    for (const locale of ['en', 'ta', 'ar'] as const) {
      expect(t(locale, 'settings.localeCoverage').length).toBeGreaterThan(20);
    }
    expect(t('ta', 'settings.localeCoverage')).not.toBe(t('en', 'settings.localeCoverage'));
  });
});
