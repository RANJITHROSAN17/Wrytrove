import { describe, expect, it } from 'vitest';
import { DocumentStore } from '../src/services/document-store';

describe('DocumentStore service', () => {
  it('tracks open, dirty, revision, and clean save transitions without DOM', () => {
    const store = new DocumentStore();
    const events: number[] = [];
    const unsub = store.subscribe((d) => events.push(d.revision));

    const doc = store.open({ id: 'd1', path: 'note.md', content: 'hello', baseHash: 'h1' });
    expect(doc.dirty).toBe(false);
    expect(doc.revision).toBe(1);

    const edited = store.updateContent('d1', 'hello world');
    expect(edited.dirty).toBe(true);
    expect(edited.revision).toBe(2);

    expect(store.canSave('d1', 2, 'h1')).toEqual({ allowed: true, reason: 'ok' });
    const saved = store.markSaved('d1', 2, 'h2');
    expect(saved.dirty).toBe(false);
    expect(saved.baseHash).toBe('h2');

    unsub();
    expect(events).toEqual([1, 2, 2]);
  });

  it('rejects stale revisions and external hash mismatches', () => {
    const store = new DocumentStore();
    store.open({ id: 'd1', path: 'note.md', content: 'v1', baseHash: 'h1' });
    store.updateContent('d1', 'v2');

    expect(store.canSave('d1', 1, 'h1')).toEqual({ allowed: false, reason: 'stale-revision' });
    expect(store.canSave('d1', 2, 'h-external')).toEqual({
      allowed: false,
      reason: 'external-hash-mismatch',
    });
    expect(store.canSave('missing', 1, null)).toEqual({ allowed: false, reason: 'not-found' });
  });

  it('lists and closes managed documents cleanly', () => {
    const store = new DocumentStore();
    store.open({ id: 'd1', path: 'a.md', content: 'a', baseHash: 'h1' });
    store.open({ id: 'd2', path: 'b.md', content: 'b', baseHash: 'h2' });
    expect(store.list()).toHaveLength(2);
    expect(store.close('d1')).toBe(true);
    expect(store.close('d1')).toBe(false);
    expect(store.list().map((d) => d.id)).toEqual(['d2']);
  });

  it('keeps dirty true if markModified arrives before an async save finishes and updates path on Save As', () => {
    const store = new DocumentStore();
    store.open({ id: 'd1', path: null, content: 'draft', baseHash: null });
    const edited = store.markModified('d1');
    expect(edited.dirty).toBe(true);
    expect(edited.revision).toBe(2);

    // Simulate another edit arriving while the disk write was in flight.
    store.markModified('d1');
    const saved = store.markSaved('d1', edited.revision, 'h-disk', 'C:\\notes\\draft.md');
    expect(saved.dirty).toBe(true);
    expect(saved.baseHash).toBe('h-disk');
    expect(saved.path).toBe('C:\\notes\\draft.md');
  });
});
