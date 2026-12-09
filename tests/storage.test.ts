import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaults, isValidSession, loadSettings, MAX_FONT_SIZE, MIN_FONT_SIZE, saveSettings, SETTINGS_KEY, LEGACY_SETTINGS_KEY, LEGACY_DB } from '../src/storage';
import { DEFAULT_DAILY_TEMPLATE } from '../src/daily';
import { DEFAULT_SPEECH_ENDPOINT } from '../src/dictation';

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, String(value)); },
  };
}

beforeEach(() => { vi.stubGlobal('localStorage', memoryStorage()); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('writing-surface settings', () => {
  it('defaults to a quiet page: no minimap, no smart punctuation, no goal, Daily folder', () => {
    expect(defaults.minimap).toBe(false);
    expect(defaults.smart).toBe(false);
    expect(defaults.spellcheck).toBe(false);
    expect(defaults.maxLineLength).toBe(0);
    expect(defaults.fontFamily).toBe('editor');
    expect(defaults.focus).toMatchObject({ focus: false, typewriter: false, zen: false });
    expect(defaults.daily).toMatchObject({ format: 'yyyy-mm-dd', folder: 'Daily' });
    expect(defaults.goal.target).toBe(0);
  });

  it('clamps a hand-edited ruler and rejects unknown typefaces', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ maxLineLength: 9000, fontFamily: 'comic' }));
    const { settings } = loadSettings();
    expect(settings.maxLineLength).toBe(200);
    expect(settings.fontFamily).toBe('editor');
  });

  it('keeps only relative daily-note folders so a note cannot be written outside the workspace', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ daily: { folder: '../../etc' } }));
    expect(loadSettings().settings.daily.folder).toBe('Daily');
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ daily: { folder: 'Journal/2026' } }));
    expect(loadSettings().settings.daily.folder).toBe('Journal/2026');
    // An explicitly cleared daily folder (empty string = workspace root) stays empty.
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ daily: { folder: '' } }));
    expect(loadSettings().settings.daily.folder).toBe('');
  });

  it('clamps fontSize to the selector bounds (12..24)', () => {
    expect(MIN_FONT_SIZE).toBe(12);
    expect(MAX_FONT_SIZE).toBe(24);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 6 }));
    expect(loadSettings().settings.fontSize).toBe(12);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 40 }));
    expect(loadSettings().settings.fontSize).toBe(24);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 17 }));
    expect(loadSettings().settings.fontSize).toBe(17);
  });

  it('accepts redacted encrypted-session documents in isValidSession', () => {
    expect(isValidSession({
      version: 1,
      activeId: 'a',
      documents: [{
        id: 'a', name: 'note.md', path: 'C:\\note.md', text: '', savedText: null,
        textRedacted: true, encoding: 'UTF-8', savedEncoding: 'UTF-8',
        lineEnding: 'LF', savedLineEnding: 'LF', mixedLineEndings: false,
        hash: null, selection: 0, languageOverride: null, sample: false, wasBrowserFile: false,
      }],
    })).toBe(true);
  });

  it('falls back to the default template when a stored one is unusably long', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ daily: { template: 'x'.repeat(60_000) } }));
    const { settings } = loadSettings();
    expect(settings.daily.template.length).toBeLessThan(60_000);
    expect(settings.daily.template).toBe(DEFAULT_DAILY_TEMPLATE);
  });
});

describe('settings persistence and session-only AI consent', () => {
  it('uses recovery on and AI off on a new installation', () => {
    expect(loadSettings()).toEqual({ settings: defaults, readFailed: false });
  });

  it('never restores a legacy AI-on preference, while preserving the other preferences', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ aiEnabled: true, recovery: false, theme: 'light', model: 'example:latest' }));
    const result = loadSettings();
    expect(result.readFailed).toBe(false);
    expect(result.settings).toMatchObject({ aiEnabled: false, recovery: false, theme: 'light', model: 'example:latest' });
  });

  it('never persists active AI consent even when the current session has AI enabled', () => {
    expect(saveSettings({ ...defaults, aiEnabled: true, wrap: true })).toBe(true);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!)).toMatchObject({ aiEnabled: false, wrap: true });
    expect(loadSettings().settings.aiEnabled).toBe(false);
  });

  it('reports a failed settings write and still ignores an older AI-on value on reload', () => {
    const backing = memoryStorage({ [SETTINGS_KEY]: JSON.stringify({ aiEnabled: true, recovery: true }) });
    vi.stubGlobal('localStorage', { ...backing, setItem: () => { throw new DOMException('Storage full', 'QuotaExceededError'); } });
    expect(saveSettings({ ...defaults, aiEnabled: false, recovery: false })).toBe(false);
    expect(loadSettings().settings).toMatchObject({ aiEnabled: false, recovery: true });
  });

  it('never restores dictation consent, but keeps the chosen speech server', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      dictation: { enabled: true, endpoint: 'whispercpp', chunkMs: 8000, language: 'ta' },
    }));
    const loaded = loadSettings().settings;
    expect(loaded.dictation.enabled).toBe(false);
    expect(loaded.dictation).toMatchObject({ endpoint: 'whispercpp', chunkMs: 8000, language: 'ta' });
  });

  it('falls back to the default speech server for an unknown or malformed choice', () => {
    for (const value of [{ endpoint: 'evil.example' }, { endpoint: 7 }, { chunkMs: 'wide', language: 'a'.repeat(40) }, 'nonsense']) {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ dictation: value }));
      expect(loadSettings().settings.dictation).toEqual({
        enabled: false, endpoint: DEFAULT_SPEECH_ENDPOINT, chunkMs: 4000, language: 'en',
      });
    }
  });

  it('never persists an active dictation session to storage', () => {
    expect(saveSettings({ ...defaults, dictation: { ...defaults.dictation, enabled: true, chunkMs: 2000 } })).toBe(true);
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).dictation).toMatchObject({ enabled: false, chunkMs: 2000 });
    expect(loadSettings().settings.dictation.enabled).toBe(false);
  });

  it('starts with dictation off even when settings cannot be read', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new DOMException('Blocked', 'SecurityError'); } });
    expect(loadSettings()).toMatchObject({ readFailed: true, settings: { dictation: { enabled: false } } });
  });

  it('keeps recent paths opt-in, limited and removable', () => {
    expect(loadSettings().settings).toMatchObject({ rememberRecent: false, recentFiles: [] });
    const paths = Array.from({ length: 25 }, (_, i) => `C:\\notes\\${i}.txt`);
    expect(saveSettings({ ...defaults, rememberRecent: true, recentFiles: paths })).toBe(true);
    expect(loadSettings().settings.recentFiles).toEqual(paths.slice(0, 20));
    expect(saveSettings({ ...defaults, rememberRecent: false, recentFiles: paths })).toBe(true);
    expect(loadSettings().settings).toMatchObject({ rememberRecent: false, recentFiles: [] });
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY)!).recentFiles).toEqual([]);
  });

  it('sanitizes malformed recent-path values without enabling the feature by accident', () => {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ rememberRecent: false, recentFiles: ['C:\\secret.txt'] }));
    expect(loadSettings().settings.recentFiles).toEqual([]);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ rememberRecent: true, recentFiles: ['', 5, 'a', 'a', 'x'.repeat(4097)] }));
    expect(loadSettings().settings.recentFiles).toEqual(['a']);
  });

  it('pauses recovery and leaves persistence to the caller if settings cannot be read', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new DOMException('Blocked', 'SecurityError'); } });
    expect(loadSettings()).toMatchObject({ readFailed: true, settings: { recovery: false, aiEnabled: false } });
  });

  it('treats corrupt or non-object settings as a read failure', () => {
    for (const value of ['{broken', 'null', '[]', '{"recovery":"false"}', '{"recovery":null}']) {
      localStorage.setItem(SETTINGS_KEY, value);
      expect(loadSettings()).toMatchObject({ readFailed: true, settings: { recovery: false, aiEnabled: false } });
    }
  });
});

describe('pre-rename settings compatibility', () => {
  it('reads legacy settings when no current-brand settings exist', () => {
    localStorage.setItem(LEGACY_SETTINGS_KEY, JSON.stringify({ theme: 'light', recovery: false, wrap: true, aiEnabled: true }));
    const result = loadSettings();
    expect(result.readFailed).toBe(false);
    expect(result.settings).toMatchObject({ theme: 'light', recovery: false, wrap: true, aiEnabled: false });
  });

  it('prefers current-brand settings over a stale legacy copy', () => {
    localStorage.setItem(LEGACY_SETTINGS_KEY, JSON.stringify({ theme: 'light', recovery: false }));
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ theme: 'dark', recovery: true }));
    expect(loadSettings().settings).toMatchObject({ theme: 'dark', recovery: true });
  });

  it('does not fall back to legacy settings when the current key is corrupt', () => {
    localStorage.setItem(LEGACY_SETTINGS_KEY, JSON.stringify({ recovery: true }));
    localStorage.setItem(SETTINGS_KEY, '{broken');
    expect(loadSettings()).toMatchObject({ readFailed: true, settings: { recovery: false } });
  });

  it('treats corrupt legacy settings as a read failure rather than silently enabling recovery', () => {
    localStorage.setItem(LEGACY_SETTINGS_KEY, '{broken');
    expect(loadSettings()).toMatchObject({ readFailed: true, settings: { recovery: false, aiEnabled: false } });
  });

  it('writes new settings under the current key and leaves the legacy copy untouched on read', () => {
    localStorage.setItem(LEGACY_SETTINGS_KEY, JSON.stringify({ theme: 'light' }));
    expect(saveSettings({ ...defaults, theme: 'dark' })).toBe(true);
    expect(localStorage.getItem(SETTINGS_KEY)).not.toBeNull();
    expect(localStorage.getItem(LEGACY_SETTINGS_KEY)).toBe(JSON.stringify({ theme: 'light' }));
    expect(loadSettings().settings.theme).toBe('dark');
  });
});

describe('recovery snapshot validation', () => {
  const document = (id: string) => ({ id, name: `${id}.txt`, text: 'unsaved text', path: null, savedText: null, selection: 1 });

  it('accepts every valid document, including sessions with more than 100 tabs', () => {
    const documents = Array.from({ length: 125 }, (_, index) => document(String(index)));
    expect(isValidSession({ version: 1, activeId: '124', documents })).toBe(true);
  });

  it('rejects unknown versions, duplicate IDs and partially corrupt snapshots', () => {
    expect(isValidSession({ version: 2, activeId: '1', documents: [document('1')] })).toBe(false);
    expect(isValidSession({ version: 1, activeId: '1', documents: [document('1'), document('1')] })).toBe(false);
    expect(isValidSession({ version: 1, activeId: '1', documents: [document('1'), { id: '2', name: 'bad', text: 42 }] })).toBe(false);
    expect(isValidSession({ version: 1, activeId: 'missing', documents: [document('1')] })).toBe(false);
    expect(isValidSession({ version: 1, activeId: '1', documents: [{ ...document('1'), encoding: 'unknown-format' }] })).toBe(false);
    expect(isValidSession({ version: 1, activeId: '1', documents: [{ ...document('1'), selection: 999 }] })).toBe(false);
    expect(isValidSession({ version: 1, activeId: '1', documents: [{ ...document('1'), hash: 12 }] })).toBe(false);
  });
});

describe('quota-safe session persistence', () => {
  it('preserves the last full snapshot, reports quota, and stores metadata separately when possible', async () => {
    const values = new Map<string, unknown>();
    let failure: 'none' | 'quota' | 'async-quota' | 'all' | 'other' = 'none';
    const db = {
      onversionchange: null,
      close() {},
      transaction() {
        let aborted = false;
        let asyncError: DOMException | null = null;
        const pending = new Map(values);
        const tx = {
          error: null as DOMException | null,
          oncomplete: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onabort: null as (() => void) | null,
          abort() { aborted = true; },
          objectStore() {
            return {
              put(value: unknown, key: string) {
                if (failure === 'all' || (failure === 'quota' && key === 'current')) throw new DOMException('Full', 'QuotaExceededError');
                if (failure === 'other' && key === 'current') throw new DOMException('Blocked', 'SecurityError');
                if (failure === 'async-quota' && key === 'current') asyncError = new DOMException('Full', 'QuotaExceededError');
                pending.set(key, structuredClone(value));
              },
              delete(key: string) { pending.delete(key); },
            };
          },
        };
        queueMicrotask(() => {
          if (asyncError) { tx.error = asyncError; tx.onerror?.(); return; }
          if (aborted) { tx.onabort?.(); return; }
          values.clear(); for (const [key, value] of pending) values.set(key, value);
          tx.oncomplete?.();
        });
        return tx;
      },
    };
    vi.stubGlobal('indexedDB', { open: () => {
      const request = { result: db, onsuccess: null as (() => void) | null, onerror: null, onblocked: null, onupgradeneeded: null };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    } });
    const { saveSession } = await import('../src/storage');
    const doc = {
      id: 'tab', name: 'draft.txt', path: 'C:\\draft.txt', text: 'old draft', savedText: 'previous file',
      encoding: 'UTF-8' as const, savedEncoding: 'UTF-8' as const, lineEnding: 'LF' as const, savedLineEnding: 'LF' as const,
      mixedLineEndings: false, hash: null, selection: 0, languageOverride: null, sample: false, wasBrowserFile: false,
    };
    const original = { version: 1 as const, activeId: 'tab', documents: [doc] };
    const newer = { ...original, documents: [{ ...doc, text: 'new unsaved draft' }] };
    expect(await saveSession(original)).toEqual({ saved: true, quotaExceeded: false, metadataSaved: false });
    failure = 'quota';
    expect(await saveSession(newer)).toEqual({ saved: false, quotaExceeded: true, metadataSaved: true });
    expect(values.get('current')).toEqual(original);
    expect(values.get('metadata-only')).toMatchObject({ activeId: 'tab', documents: [{ name: 'draft.txt' }] });
    expect(JSON.stringify(values.get('metadata-only'))).not.toContain('draft"');
    expect(values.get('metadata-only')).not.toHaveProperty('documents.0.text');
    expect(values.get('metadata-only')).not.toHaveProperty('documents.0.savedText');
    failure = 'async-quota';
    expect(await saveSession(newer)).toEqual({ saved: false, quotaExceeded: true, metadataSaved: true });
    expect(values.get('current')).toEqual(original);
    failure = 'all';
    expect(await saveSession(newer)).toEqual({ saved: false, quotaExceeded: true, metadataSaved: false });
    expect(values.get('current')).toEqual(original);
    failure = 'other';
    expect(await saveSession(newer)).toEqual({ saved: false, quotaExceeded: false, metadataSaved: false });
    failure = 'none';
    expect(await saveSession(newer)).toEqual({ saved: true, quotaExceeded: false, metadataSaved: false });
    expect(values.get('current')).toEqual(newer);
    expect(values.has('metadata-only')).toBe(false);
    expect((await saveSession(null)).saved).toBe(true);
    expect(values.size).toBe(0);
  });
});


describe('pre-rename recovery compatibility', () => {
  function stubRecoveryDatabases(initial: Record<string, Record<string, unknown>>) {
    const stores = new Map<string, Map<string, unknown>>(Object.entries(initial).map(([name, values]) => [name, new Map(Object.entries(values))]));
    const opened: string[] = [];
    vi.stubGlobal('indexedDB', {
      open(name: string) {
        opened.push(name);
        if (!stores.has(name)) stores.set(name, new Map());
        const values = stores.get(name)!;
        const db = {
          onversionchange: null,
          close() {},
          transaction(_store: string, mode = 'readonly') {
            let error: DOMException | null = null;
            const pending = new Map(values);
            const tx = {
              error: null as DOMException | null,
              oncomplete: null as (() => void) | null,
              onerror: null as (() => void) | null,
              onabort: null as (() => void) | null,
              abort() { error = new DOMException('Aborted', 'AbortError'); },
              objectStore() {
                return {
                  get(key: string) {
                    const request = { result: undefined as unknown, onsuccess: null as (() => void) | null, onerror: null as (() => void) | null, error: null as DOMException | null };
                    queueMicrotask(() => { request.result = pending.get(key); request.onsuccess?.(); });
                    return request;
                  },
                  put(value: unknown, key: string) { pending.set(key, structuredClone(value)); },
                  delete(key: string) { pending.delete(key); },
                };
              },
            };
            queueMicrotask(() => {
              if (error || mode === 'readonly') { tx.error = error; if (error) tx.onerror?.(); else tx.oncomplete?.(); return; }
              values.clear(); for (const [key, value] of pending) values.set(key, value);
              tx.oncomplete?.();
            });
            return tx;
          },
        };
        const request = { result: db as typeof db & { createObjectStore(): void }, onsuccess: null as (() => void) | null, onerror: null, onblocked: null, onupgradeneeded: null as (() => void) | null };
        queueMicrotask(() => { request.result.createObjectStore = () => {}; request.onupgradeneeded?.(); request.onsuccess?.(); });
        return request;
      },
    });
    return { stores, opened };
  }

  const session = { version: 1 as const, activeId: 'tab', documents: [{ id: 'tab', name: 'draft.txt', text: 'legacy draft', path: null, savedText: null, selection: 0 }] };

  it('opens the legacy database only as a fallback and preserves its snapshot', async () => {
    const { stores, opened } = stubRecoveryDatabases({ [LEGACY_DB]: { current: session } });
    vi.resetModules();
    const { loadSession, hasPartialSessionMetadata } = await import('../src/storage');
    expect(await loadSession()).toEqual(session);
    expect(await hasPartialSessionMetadata()).toBe(false);
    expect(opened).toContain(LEGACY_DB);
    expect(stores.get(LEGACY_DB)!.get('current')).toEqual(session);
  });

  it('does not create the legacy database on a fresh install', async () => {
    const { stores, opened } = stubRecoveryDatabases({});
    (indexedDB as unknown as { databases(): Promise<{ name: string }[]> }).databases = async () => [...stores.keys()].map((name) => ({ name }));
    vi.resetModules();
    const { loadSession, hasPartialSessionMetadata } = await import('../src/storage');
    expect(await loadSession()).toBeNull();
    expect(await hasPartialSessionMetadata()).toBe(false);
    expect(opened).not.toContain(LEGACY_DB);
    expect(stores.has(LEGACY_DB)).toBe(false);
  });

  it('prefers a current-brand snapshot over legacy data', async () => {
    const current = { ...session, documents: [{ ...session.documents[0], text: 'current draft' }] };
    const { stores } = stubRecoveryDatabases({ 'wrytrove-local-session-v1': { current }, [LEGACY_DB]: { current: session } });
    vi.resetModules();
    const { loadSession } = await import('../src/storage');
    expect(await loadSession()).toEqual(current);
    expect(stores.get(LEGACY_DB)!.get('current')).toEqual(session);
  });

  it('recognizes legacy metadata-only recovery as partial', async () => {
    stubRecoveryDatabases({ [LEGACY_DB]: { 'metadata-only': { version: 1, activeId: 'tab', documents: [] } } });
    vi.resetModules();
    const { hasPartialSessionMetadata } = await import('../src/storage');
    expect(await hasPartialSessionMetadata()).toBe(true);
  });

  it('does not let stale legacy partial metadata block a complete current snapshot', async () => {
    const current = { ...session, documents: [{ ...session.documents[0], text: 'complete current draft' }] };
    stubRecoveryDatabases({ 'wrytrove-local-session-v1': { current }, [LEGACY_DB]: { 'metadata-only': { version: 1, activeId: 'tab', documents: [] } } });
    vi.resetModules();
    const { hasPartialSessionMetadata } = await import('../src/storage');
    expect(await hasPartialSessionMetadata()).toBe(false);
  });
});

describe('locale and keybinding persistence', () => {
  it('persists supported locales and falls back to en for unsupported values', () => {
    expect(saveSettings({ ...defaults, locale: 'ar' })).toBe(true);
    expect(loadSettings().settings.locale).toBe('ar');
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ locale: 'xx-INVALID' }));
    expect(loadSettings().settings.locale).toBe('en');
  });

  it('persists sanitized keybindings while keeping protected settings and palette bindings', () => {
    const custom = defaults.keybindings.map((k) => k.commandId === 'file.save' ? { ...k, chord: 'ctrl + shift + l' } : k);
    expect(saveSettings({ ...defaults, keybindings: custom })).toBe(true);
    const loaded = loadSettings().settings.keybindings;
    expect(loaded.find((k) => k.commandId === 'file.save')?.chord).toBe('Ctrl+Shift+L');
    expect(loaded.find((k) => k.commandId === 'settings.open')?.chord).toBe('Ctrl+,');
  });
});

describe('MCP server configuration persists safely', () => {
  it('round-trips valid servers and drops hostile ones', async () => {
    const { loadSettings, saveSettings, SETTINGS_KEY, defaults } = await import('../src/storage');
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, String(value)),
      removeItem: (key: string) => void store.delete(key),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage;
    saveSettings({ ...defaults, mcpServers: [
      { id: 'notes', label: 'Notes', kind: 'stdio', target: 'C:\\tools\\notes.exe', args: ['--serve'], envKeys: ['PATH'], enabled: true },
    ] });
    expect(loadSettings().settings.mcpServers).toEqual([
      { id: 'notes', label: 'Notes', kind: 'stdio', target: 'C:\\tools\\notes.exe', args: ['--serve'], envKeys: ['PATH'], enabled: true },
    ]);
    // A hand-edited settings blob cannot smuggle an unknown id or a missing target.
    store.set(SETTINGS_KEY, JSON.stringify({ mcpServers: [{ id: '../../etc', target: '/x' }, { id: 'ok', target: '/bin/x', kind: 'http' }] }));
    expect(loadSettings().settings.mcpServers).toEqual([{ id: 'ok', label: 'ok', kind: 'http', target: '/bin/x', args: [], envKeys: [], enabled: true }]);
    // Consent is session state; it is never written.
    expect(store.get(SETTINGS_KEY)).not.toMatch(/consent/i);
  });
});
