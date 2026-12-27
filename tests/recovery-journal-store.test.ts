import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildJournalEntry, CHUNK_CHARS, liveDraftDocId, type DraftInput } from '../src/recovery-journal';
import { clearAllDrafts, commitDraft, deleteDraftAt, deleteDraftsFor, JOURNAL_DB, readRecoveryDrafts, updateDraftCursor } from '../src/recovery-journal-store';
import { groupRecoveryDrafts, planHeldRestore } from '../src/recovery-review';
import { generateJournalKey, type JournalKeyRing } from '../src/recovery-crypto';

const draft = (docId: string, sequence: number, text: string): DraftInput => ({
  docId, pathToken: null, baseHash: null, sequence, timestamp: 1000 + sequence,
  encoding: 'UTF-8', lineEnding: 'LF', cursor: 0, text,
});

/** Count raw rows for one document, bypassing the reader that hides older entries. */
function rowsFor(store: 'manifests' | 'journal', docId: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(JOURNAL_DB, 1);
    open.onsuccess = () => {
      const db = open.result;
      const req = db.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => { db.close(); resolve((req.result as { docId: string }[]).filter((row) => row.docId === docId).length); };
      req.onerror = () => reject(req.error);
    };
    open.onerror = () => reject(open.error);
  });
}

/** All raw rows for one document, as IndexedDB stores them. */
function rawRows(store: 'manifests' | 'journal', docId: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(JOURNAL_DB, 1);
    open.onsuccess = () => {
      const db = open.result;
      const req = db.transaction(store).objectStore(store).getAll();
      req.onsuccess = () => { db.close(); resolve((req.result as { docId: string }[]).filter((row) => row.docId === docId)); };
      req.onerror = () => reject(req.error);
    };
    open.onerror = () => reject(open.error);
  });
}

async function ringOf(activeKeyId: string, ids: string[]): Promise<JournalKeyRing> {
  const keys = new Map<string, CryptoKey>();
  for (const id of ids) keys.set(id, await generateJournalKey());
  return { activeKeyId, keys };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('draft journal store', () => {
  it('stores a draft and restores its text, cursor and encoding', async () => {
    const id = 'store-roundtrip';
    const input = { ...draft(id, 1, 'Hello 😀 world'), cursor: 4, encoding: 'UTF-16 LE' as const, lineEnding: 'CRLF' as const };
    expect(await commitDraft(input)).toMatchObject({ saved: true, quotaExceeded: false, lastCompleteSequence: 1 });
    const { drafts, skipped } = await readRecoveryDrafts();
    expect(skipped).toBe(0);
    expect(drafts.find((d) => d.docId === id)).toEqual(input);
  });

  it('keeps older complete drafts as a timeline while newest is returned for recovery', async () => {
    const id = 'store-timeline';
    await commitDraft(draft(id, 1, 'x'.repeat(CHUNK_CHARS + 10)));
    await commitDraft(draft(id, 2, 'newer text'));
    const { drafts } = await readRecoveryDrafts();
    expect(drafts.find((d) => d.docId === id)?.text).toBe('newer text');
    // Both complete drafts are within caps, so both stay: 2 manifests and 3 chunks (2 + 1).
    expect(await rowsFor('manifests', id)).toBe(2);
    expect(await rowsFor('journal', id)).toBe(3);
  });

  it('simulates a crash after a manifest without chunks and falls back to the last complete draft', async () => {
    const id = 'store-crash';
    await commitDraft(draft(id, 1, 'complete draft'));
    // Simulate a half-written newer entry: manifest present, chunks never stored.
    const { manifest } = await buildJournalEntry(draft(id, 2, 'lost text'));
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(JOURNAL_DB, 1);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('manifests', 'readwrite');
        tx.objectStore('manifests').put(manifest);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
    const { drafts, skipped, partial } = await readRecoveryDrafts();
    expect(skipped).toBeGreaterThanOrEqual(1);
    expect(drafts.find((d) => d.docId === id)).toMatchObject({ sequence: 1, text: 'complete draft' });
    // The newer unfinished write is reported separately; the restored draft is still the complete one.
    expect(partial).toContainEqual({ docId: id, sequence: 2 });
    // A failed follow-up write must not advertise the manifest-only sequence as complete.
    expect(await commitDraft(draft(id, -1, 'invalid follow-up'))).toMatchObject({ saved: false, lastCompleteSequence: 1 });
  });

  it('reports a newer unfinished draft with no complete fallback as partial, not as a restored draft', async () => {
    const id = 'store-partial-only';
    const { manifest } = await buildJournalEntry(draft(id, 5, 'never finished'));
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(JOURNAL_DB, 1);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('manifests', 'readwrite');
        tx.objectStore('manifests').put(manifest);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });
    const { drafts, partial } = await readRecoveryDrafts();
    expect(drafts.find((d) => d.docId === id)).toBeUndefined();
    expect(partial).toContainEqual({ docId: id, sequence: 5 });
  });

  it('a quota failure mid-transaction commits nothing and keeps the previous complete draft', async () => {
    const id = 'store-quota';
    await commitDraft(draft(id, 1, 'previous complete draft'));
    const originalPut = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      // Fail on the second chunk, after the first chunk has already been queued.
      if (value && typeof value === 'object' && 'index' in value && (value as { index: number; docId: string }).docId === id && (value as { index: number }).index === 1) {
        throw new DOMException('Storage full', 'QuotaExceededError');
      }
      return originalPut.call(this, value as never, key);
    });
    const result = await commitDraft(draft(id, 2, 'x'.repeat(CHUNK_CHARS * 2)));
    vi.restoreAllMocks();
    expect(result).toMatchObject({ saved: false, quotaExceeded: true, lastCompleteSequence: 1 });
    expect(await rowsFor('manifests', id)).toBe(1);
    // The first chunk of the failed write must not have been committed.
    expect(await rowsFor('journal', id)).toBe(1);
    const { drafts } = await readRecoveryDrafts();
    expect(drafts.find((d) => d.docId === id)).toMatchObject({ sequence: 1, text: 'previous complete draft' });
  });

  it('removes every entry for a discarded document', async () => {
    const id = 'store-delete';
    await commitDraft(draft(id, 1, 'to discard'));
    await deleteDraftsFor(id);
    const { drafts } = await readRecoveryDrafts();
    expect(drafts.some((d) => d.docId === id)).toBe(false);
    expect(await rowsFor('manifests', id)).toBe(0);
    expect(await rowsFor('journal', id)).toBe(0);
  });

  describe('caret-only updates', () => {
    it('moves the stored caret without rewriting the document chunks', async () => {
      const id = 'cursor-only';
      const text = 'a'.repeat(CHUNK_CHARS) + 'tail';
      expect(await commitDraft(draft(id, 1, text))).toMatchObject({ saved: true });
      const chunksBefore = JSON.stringify(await rawRows('journal', id));
      expect(await updateDraftCursor(id, 1, 42)).toBe(true);
      const restored = (await readRecoveryDrafts()).drafts.find((d) => d.docId === id);
      expect(restored).toMatchObject({ cursor: 42, text, sequence: 1 });
      // The point of the operation: no chunk row was rewritten or added.
      expect(JSON.stringify(await rawRows('journal', id))).toBe(chunksBefore);
      expect(await rowsFor('journal', id)).toBe(2);
      expect(await rowsFor('manifests', id)).toBe(1);
    });

    it('is a no-op for the same caret, a missing entry or an implausible cursor', async () => {
      const id = 'cursor-noop';
      await commitDraft(draft(id, 1, 'text'));
      expect(await updateDraftCursor(id, 1, 0)).toBe(false);
      expect(await updateDraftCursor(id, 99, 1)).toBe(false);
      expect(await updateDraftCursor(id, 1, -1)).toBe(false);
      expect(await updateDraftCursor(id, 1, Number.NaN)).toBe(false);
      expect((await readRecoveryDrafts()).drafts.find((d) => d.docId === id)).toMatchObject({ cursor: 0 });
    });

    it('re-seals only the manifest when encryption is on', async () => {
      const id = 'cursor-sealed';
      const ring = await ringOf('k1', ['k1']);
      await commitDraft(draft(id, 1, 'sealed text'), ring);
      const chunksBefore = JSON.stringify(await rawRows('journal', id));
      // Without the key the caret cannot be updated, and nothing is written.
      expect(await updateDraftCursor(id, 1, 7, null)).toBe(false);
      expect(await updateDraftCursor(id, 1, 7, ring)).toBe(true);
      expect(JSON.stringify(await rawRows('journal', id))).toBe(chunksBefore);
      expect((await readRecoveryDrafts(ring)).drafts.find((d) => d.docId === id)).toMatchObject({ cursor: 7, text: 'sealed text' });
      // The caret is only readable with the key, so the sealed manifest stays opaque.
      expect(JSON.stringify(await rawRows('manifests', id))).not.toContain('sealed text');
    });
  });

  describe('encrypted drafts (AUD-03)', () => {
    it('stores no readable text on disk and restores it with the key', async () => {
      const id = 'enc-readable';
      const ring = await ringOf('k1', ['k1']);
      const secret = 'ENCRYPTED-SECRET-' + 'z'.repeat(40);
      expect(await commitDraft(draft(id, 1, secret), ring)).toMatchObject({ saved: true, keyUnavailable: false });
      const raw = JSON.stringify([...(await rawRows('manifests', id)), ...(await rawRows('journal', id))], (_k, v) =>
        v instanceof Uint8Array ? Array.from(v).join(',') : v);
      expect(raw.includes(secret)).toBe(false);
      const { drafts, locked } = await readRecoveryDrafts(ring);
      expect(locked).not.toContain(id);
      expect(drafts.find((d) => d.docId === id)?.text).toBe(secret);
    });

    it('reports a document as locked without a key and never falls back to an older plaintext draft', async () => {
      const id = 'enc-locked';
      await commitDraft(draft(id, 1, 'older plaintext draft'));
      await commitDraft(draft(id, 2, 'newer sealed draft'), await ringOf('k1', ['k1']));
      const { drafts, locked } = await readRecoveryDrafts(null);
      expect(locked).toContain(id);
      expect(drafts.some((d) => d.docId === id)).toBe(false);
    });

    it('keeps reading drafts sealed with an old key after rotation', async () => {
      const id = 'enc-rotate';
      const k1 = await generateJournalKey();
      const k2 = await generateJournalKey();
      await commitDraft(draft(id, 1, 'written under k1'), { activeKeyId: 'k1', keys: new Map([['k1', k1]]) });
      await commitDraft(draft(id, 2, 'written under k2'), { activeKeyId: 'k2', keys: new Map([['k1', k1], ['k2', k2]]) });
      const rotated = await readRecoveryDrafts({ activeKeyId: 'k2', keys: new Map([['k1', k1], ['k2', k2]]) });
      expect(rotated.drafts.find((d) => d.docId === id)?.text).toBe('written under k2');
      // The newest draft is sealed with k2 only, so a reader holding k2 alone still recovers it.
      const onlyNew = await readRecoveryDrafts({ activeKeyId: 'k2', keys: new Map([['k2', k2]]) });
      expect(onlyNew.drafts.find((d) => d.docId === id)?.text).toBe('written under k2');
    });

    it('does not write anything when the key is unavailable', async () => {
      const id = 'enc-no-key';
      const empty: JournalKeyRing = { activeKeyId: 'missing', keys: new Map() };
      expect(await commitDraft(draft(id, 1, 'cannot seal'), empty)).toMatchObject({ saved: false, keyUnavailable: true });
      expect(await rawRows('manifests', id)).toHaveLength(0);
      expect(await rawRows('journal', id)).toHaveLength(0);
    });

    it('deletes a locked document without needing its key', async () => {
      const id = 'enc-discard';
      await commitDraft(draft(id, 1, 'sealed'), await ringOf('k1', ['k1']));
      await deleteDraftsFor(id);
      expect(await rawRows('manifests', id)).toHaveLength(0);
      expect((await readRecoveryDrafts(null)).locked).not.toContain(id);
    });
  });

  it('clears every draft when recovery is turned off', async () => {
    await commitDraft(draft('clear-a', 1, 'a'));
    await commitDraft(draft('clear-b', 1, 'b'));
    await clearAllDrafts();
    expect(await rawRows('manifests', 'clear-a')).toHaveLength(0);
    expect(await rawRows('manifests', 'clear-b')).toHaveLength(0);
    expect((await readRecoveryDrafts()).drafts.some((d) => d.docId.startsWith('clear-'))).toBe(false);
  });

  describe('independent held/live versions (Batch 2)', () => {
    it('keeps a held draft and its live companion readable side by side across repeated restarts', async () => {
      const base = 'batch2-restart';
      const liveId = liveDraftDocId(base);
      await commitDraft({ ...draft(base, 1, 'held draft text'), baseHash: 'a'.repeat(64) });
      await commitDraft({ ...draft(liveId, 2, 'live edits v1'), companionFor: base, baseHash: 'a'.repeat(64) });

      // First simulated restart: both versions survive, grouped by tab, live edits win the tab.
      let grouped = groupRecoveryDrafts((await readRecoveryDrafts()).drafts);
      expect(grouped.heldByDoc.get(base)).toMatchObject({ sequence: 1, text: 'held draft text' });
      expect(grouped.liveByDoc.get(base)).toMatchObject({ sequence: 2, text: 'live edits v1', companionFor: base });
      expect(planHeldRestore({ hasHeld: true, hasLive: true, snapshotHasUnsavedEdits: false, relation: 'draft-newer' }))
        .toBe('review-held-live');

      // Second session: more edits continue the same companion entry; the held draft is untouched.
      await commitDraft({ ...draft(liveId, 3, 'live edits v2'), companionFor: base, baseHash: 'a'.repeat(64) });
      grouped = groupRecoveryDrafts((await readRecoveryDrafts()).drafts);
      expect(grouped.heldByDoc.get(base)?.text).toBe('held draft text');
      expect(grouped.liveByDoc.get(base)).toMatchObject({ sequence: 3, text: 'live edits v2' });

      // Resolution (keep file version + live edits): live text lands under the tab's own id,
      // then the held sequence and the companion entry are removed exactly.
      await commitDraft(draft(base, 4, 'live edits v2'));
      await deleteDraftAt(base, 1);
      await deleteDraftsFor(liveId);
      grouped = groupRecoveryDrafts((await readRecoveryDrafts()).drafts);
      expect(grouped.heldByDoc.get(base)).toMatchObject({ sequence: 4, text: 'live edits v2' });
      expect(grouped.liveByDoc.has(base)).toBe(false);
    });

    it('deletes exactly one entry and leaves the rest of the timeline readable', async () => {
      const id = 'batch2-exact';
      await commitDraft(draft(id, 1, 'first'));
      await commitDraft(draft(id, 2, 'second'));
      await deleteDraftAt(id, 2);
      expect(await rowsFor('manifests', id)).toBe(1);
      expect((await readRecoveryDrafts()).drafts.find((d) => d.docId === id)).toMatchObject({ sequence: 1, text: 'first' });
      await expect(deleteDraftAt(id, -1)).rejects.toThrow(/sequence/);
      await expect(deleteDraftAt('', 1)).rejects.toThrow(/document id/);
    });

    it('seals companion drafts with the association intact and locks both versions without a key', async () => {
      const ring = await ringOf('k1', ['k1']);
      const base = 'batch2-sealed';
      const liveId = liveDraftDocId(base);
      await commitDraft(draft(base, 1, 'sealed held'), ring);
      await commitDraft({ ...draft(liveId, 2, 'sealed live'), companionFor: base }, ring);

      const locked = await readRecoveryDrafts(null);
      expect(locked.locked).toContain(base);
      expect(locked.locked).toContain(liveId);
      expect(locked.drafts.some((d) => d.docId === base || d.docId === liveId)).toBe(false);

      const grouped = groupRecoveryDrafts((await readRecoveryDrafts(ring)).drafts);
      expect(grouped.heldByDoc.get(base)?.text).toBe('sealed held');
      expect(grouped.liveByDoc.get(base)).toMatchObject({ text: 'sealed live', companionFor: base });
    });
  });

  describe('interrupted writes and storage exhaustion (Batch 2)', () => {
    it('a non-quota interruption mid-commit closes the transaction with nothing committed', async () => {
      const id = 'batch2-interrupt';
      await commitDraft(draft(id, 1, 'complete before crash'));
      const originalPut = IDBObjectStore.prototype.put;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (value && typeof value === 'object' && 'docId' in value
          && (value as { docId: string }).docId === id
          && 'index' in value && (value as { index: number }).index === 1) {
          throw new Error('simulated crash mid-write');
        }
        return originalPut.call(this, value as never, key);
      });
      const result = await commitDraft(draft(id, 2, 'x'.repeat(CHUNK_CHARS + 5)));
      vi.restoreAllMocks();
      expect(result).toMatchObject({ saved: false, quotaExceeded: false, lastCompleteSequence: 1 });
      expect(await rowsFor('manifests', id)).toBe(1);
      expect(await rowsFor('journal', id)).toBe(1);
      expect((await readRecoveryDrafts()).drafts.find((d) => d.docId === id)?.text).toBe('complete before crash');
    });

    it('sweeps orphan chunks that have no manifest', async () => {
      const orphan = 'batch2-orphan';
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(JOURNAL_DB, 1);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('journal', 'readwrite');
          tx.objectStore('journal').put({ docId: orphan, sequence: 9, index: 0, data: 'debris' });
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      });
      expect(await rowsFor('journal', orphan)).toBe(1);
      // The next successful commit runs collection, which sweeps the debris.
      await commitDraft(draft('batch2-sweeper', 1, 'trigger collection'));
      expect(await rowsFor('journal', orphan)).toBe(0);
      expect((await readRecoveryDrafts()).drafts.some((d) => d.docId === orphan)).toBe(false);
    });

    it('evicts reclaimable timeline entries and retries after a quota failure', async () => {
      const victim = 'batch2-quota-victim';
      const target = 'batch2-quota-target';
      await commitDraft(draft(victim, 1, 'v'.repeat(5000)));
      await commitDraft(draft(victim, 2, 'victim newest'));
      const originalPut = IDBObjectStore.prototype.put;
      let attempts = 0;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (value && typeof value === 'object' && 'docId' in value && (value as { docId: string }).docId === target
          && 'index' in value) {
          attempts += 1;
          if (attempts === 1) throw new DOMException('Storage full', 'QuotaExceededError');
        }
        return originalPut.call(this, value as never, key);
      });
      const result = await commitDraft(draft(target, 1, 'target text'));
      vi.restoreAllMocks();
      expect(result).toMatchObject({ saved: true, quotaExceeded: false, lastCompleteSequence: 1 });
      expect(attempts).toBe(2);
      // The victim's older timeline entry was reclaimed; its newest draft is intact and readable.
      expect(await rowsFor('manifests', victim)).toBe(1);
      const { drafts } = await readRecoveryDrafts();
      expect(drafts.find((d) => d.docId === victim)?.text).toBe('victim newest');
      expect(drafts.find((d) => d.docId === target)?.text).toBe('target text');
    });

    it('quota eviction removes an interrupted partial entry before the last complete draft', async () => {
      const id = 'batch2-partial-pin';
      await commitDraft(draft(id, 1, 'complete fallback'));
      const { manifest } = await buildJournalEntry({ ...draft(id, 2, 'p'.repeat(5000)), timestamp: 5000 });
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(JOURNAL_DB, 1);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('manifests', 'readwrite');
          tx.objectStore('manifests').put(manifest);
          tx.oncomplete = () => { db.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
        open.onerror = () => reject(open.error);
      });
      const target = 'batch2-pinned-target';
      const originalPut = IDBObjectStore.prototype.put;
      let attempts = 0;
      vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
        if (value && typeof value === 'object' && 'docId' in value && (value as { docId: string }).docId === target) {
          attempts += 1;
          if (attempts === 1) throw new DOMException('Storage full', 'QuotaExceededError');
        }
        return originalPut.call(this, value as never, key);
      });
      expect(await commitDraft(draft(target, 1, 'needs room'))).toMatchObject({ saved: true });
      vi.restoreAllMocks();
      // The partial manifest was reclaimed; the complete fallback survived and still reads back.
      expect(await rowsFor('manifests', id)).toBe(1);
      expect((await readRecoveryDrafts()).drafts.find((d) => d.docId === id)?.text).toBe('complete fallback');
    });
  });
});
