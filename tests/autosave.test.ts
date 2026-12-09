import { describe, expect, it } from 'vitest';
import {
  AUTOSAVE_MAX_CHARS,
  autosaveNeedsDestination,
  shouldAutosave,
  type AutosaveDocState,
} from '../src/autosave';

const doc = (overrides: Partial<AutosaveDocState> = {}): AutosaveDocState => ({
  refKind: 'native', dirty: true, saving: false, mixedLineEndings: false, chars: 100, ...overrides,
});

describe('autosave policy', () => {
  it('saves a dirty file that already has a destination', () => {
    expect(shouldAutosave(doc())).toEqual({ save: true, reason: null });
    expect(shouldAutosave(doc({ refKind: 'browser' }))).toEqual({ save: true, reason: null });
  });

  it('never writes a clean buffer, and never stacks on a save in flight', () => {
    expect(shouldAutosave(doc({ dirty: false })).reason).toBe('clean');
    expect(shouldAutosave(doc({ saving: true })).reason).toBe('saving');
  });

  it('refuses to invent a destination for an unsaved buffer', () => {
    // Autosaving "Untitled" would either pop a file picker on a timer or invent a filename.
    const state = doc({ refKind: null });
    expect(shouldAutosave(state)).toEqual({ save: false, reason: 'unsaved-buffer' });
    expect(autosaveNeedsDestination(state)).toBe(true);
  });

  it('does not silently create copies for browser downloads', () => {
    expect(shouldAutosave(doc({ refKind: 'download' })).reason).toBe('download-only');
  });

  it('waits for the mixed-line-ending question instead of answering it by default', () => {
    // Saving normalizes line endings irreversibly; doing that unattended would be a data change the
    // user never approved.
    expect(shouldAutosave(doc({ mixedLineEndings: true })).reason).toBe('mixed-line-endings');
  });

  it('refuses to answer "the file changed on disk" from a timer', () => {
    // saveDoc's conflict dialog is a modal; a timer must never open one while the user is typing.
    expect(shouldAutosave(doc({ diskChanged: true })).reason).toBe('file-changed-on-disk');
    expect(shouldAutosave(doc({ diskChanged: false })).save).toBe(true);
  });

  it('keeps large files manual', () => {
    expect(shouldAutosave(doc({ chars: AUTOSAVE_MAX_CHARS })).save).toBe(true);
    expect(shouldAutosave(doc({ chars: AUTOSAVE_MAX_CHARS + 1 })).reason).toBe('too-large');
  });

  it('reports the first blocking reason so the caller can explain itself', () => {
    expect(shouldAutosave(doc({ dirty: false, saving: true })).reason).toBe('clean');
    expect(autosaveNeedsDestination(doc({ refKind: 'native' }))).toBe(false);
    expect(autosaveNeedsDestination(doc({ refKind: null, dirty: false }))).toBe(false);
  });
});
