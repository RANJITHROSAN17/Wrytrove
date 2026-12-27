import { describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_DRAFT_BYTES, assembleJournalEntry, buildJournalEntry, chunkText, classifyDraft,
  isValidManifest, liveBaseDocId, liveDraftDocId, pinNewestComplete, planGarbageCollection,
  planQuotaEviction, nextJournalSequence, chooseRestoreText, type DraftInput, type JournalRecordSummary,
} from '../src/recovery-journal';
import { sha256 } from '../src/encoding';

const draft = (overrides: Partial<DraftInput> = {}): DraftInput => ({
  docId: 'doc-a', pathToken: 'tok-1', baseHash: 'a'.repeat(64), sequence: 1, timestamp: 1000,
  encoding: 'UTF-8', lineEnding: 'LF', cursor: 3, text: 'abc', ...overrides,
});

describe('chunkText', () => {
  it('reassembles exactly and respects the chunk size', () => {
    const text = 'x'.repeat(25);
    const chunks = chunkText(text, 10);
    expect(chunks.map((c) => c.length)).toEqual([10, 10, 5]);
    expect(chunks.join('')).toBe(text);
  });

  it('never splits a surrogate pair across chunks', () => {
    const text = 'a'.repeat(9) + '😀' + 'b'.repeat(5); // emoji is two UTF-16 units at index 9-10
    const chunks = chunkText(text, 10);
    expect(chunks.join('')).toBe(text);
    for (const c of chunks) {
      const last = c.charCodeAt(c.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  it('returns no chunks for empty text', () => {
    expect(chunkText('')).toEqual([]);
  });
});

describe('journal entries', () => {
  it('round-trips text, cursor, encoding and line ending', async () => {
    const input = draft({ text: 'Hello 😀\r\nnew line', cursor: 5, encoding: 'UTF-8 BOM', lineEnding: 'CRLF' });
    const { manifest, chunks } = await buildJournalEntry(input);
    expect(manifest.contentHash).toBe(await sha256(new TextEncoder().encode(input.text)));
    expect(await assembleJournalEntry(manifest, chunks)).toEqual(input);
  });

  it('refuses to present a draft with a missing chunk', async () => {
    const { manifest, chunks } = await buildJournalEntry(draft({ text: 'x'.repeat(150_000) }));
    expect(chunks.length).toBeGreaterThan(1);
    expect(await assembleJournalEntry(manifest, chunks.slice(1))).toBeNull();
  });

  it('refuses tampered content, a foreign sequence, or a mismatched manifest', async () => {
    const { manifest, chunks } = await buildJournalEntry(draft());
    expect(await assembleJournalEntry(manifest, [{ ...chunks[0], data: 'abX' }])).toBeNull();
    expect(await assembleJournalEntry(manifest, [{ ...chunks[0], sequence: 2 }])).toBeNull();
    expect(await assembleJournalEntry({ ...manifest, byteLength: 99 }, chunks)).toBeNull();
  });

  it('accepts out-of-order chunks because they are sorted by index', async () => {
    const { manifest, chunks } = await buildJournalEntry(draft({ text: 'y'.repeat(140_000) }));
    expect((await assembleJournalEntry(manifest, [...chunks].reverse()))?.text).toBe('y'.repeat(140_000));
  });

  it('rejects a draft over the per-document cap', async () => {
    const text = 'x'.repeat(MAX_DOCUMENT_DRAFT_BYTES + 1);
    await expect(buildJournalEntry(draft({ text, cursor: 0 }))).rejects.toThrow(/document limit/);
  });

  it('validates the cursor and sequence before writing', async () => {
    await expect(buildJournalEntry(draft({ cursor: 99 }))).rejects.toThrow(/cursor/);
    await expect(buildJournalEntry(draft({ sequence: -1 }))).rejects.toThrow(/sequence/);
  });
});

describe('classifyDraft', () => {
  const hash = 'b'.repeat(64);
  it('distinguishes equal, draft-newer, disk-newer and unsaved', () => {
    expect(classifyDraft({ baseHash: 'a'.repeat(64), contentHash: hash }, hash)).toBe('equal-hash');
    expect(classifyDraft({ baseHash: hash, contentHash: 'c'.repeat(64) }, hash)).toBe('draft-newer');
    expect(classifyDraft({ baseHash: 'a'.repeat(64), contentHash: 'c'.repeat(64) }, hash)).toBe('disk-newer');
    expect(classifyDraft({ baseHash: null, contentHash: 'c'.repeat(64) }, hash)).toBe('unsaved');
  });

  it('treats a missing disk file as disk-newer when the draft has a base', () => {
    expect(classifyDraft({ baseHash: 'a'.repeat(64), contentHash: 'c'.repeat(64) }, null)).toBe('disk-newer');
  });
});

describe('planGarbageCollection', () => {
  const rec = (docId: string, sequence: number, timestamp: number, byteLength: number): JournalRecordSummary =>
    ({ docId, sequence, timestamp, byteLength });

  it('never deletes the newest entry of a document, even over the caps', () => {
    const records = [rec('a', 1, 1, 500), rec('a', 2, 2, 500)];
    const doomed = planGarbageCollection(records, { perDocumentBytes: 100, totalBytes: 100 });
    expect(doomed).toEqual([rec('a', 1, 1, 500)]);
  });

  it('drops oldest entries of one document until its cap holds', () => {
    const records = [rec('a', 1, 1, 40), rec('a', 2, 2, 40), rec('a', 3, 3, 40)];
    expect(planGarbageCollection(records, { perDocumentBytes: 90, totalBytes: 1e9 }).map((r) => r.sequence)).toEqual([1]);
  });

  it('applies the total cap across documents by age, not by per-document sequence', () => {
    // Each document keeps its newest entry; the oldest unprotected entry overall is b#1 (timestamp 100).
    const records = [
      rec('a', 1, 300, 60), rec('a', 2, 400, 60),
      rec('b', 1, 100, 60), rec('b', 2, 500, 60),
      rec('c', 1, 200, 60), rec('c', 2, 600, 60),
    ];
    const doomed = planGarbageCollection(records, { perDocumentBytes: 1e9, totalBytes: 300 });
    expect(doomed).toEqual([rec('b', 1, 100, 60)]);
  });
});

describe('companion (live edits) draft ids', () => {
  it('derives a deterministic companion id and parses the base back out', () => {
    expect(liveDraftDocId('doc-a')).toBe('doc-a~live');
    expect(liveDraftDocId('doc-a~live')).toBe('doc-a~live');
    expect(liveBaseDocId('doc-a~live')).toBe('doc-a');
    expect(liveBaseDocId('doc-a')).toBeNull();
    expect(liveBaseDocId('~live')).toBeNull();
  });

  it('keeps a near-limit id inside the 200-char id limit, deterministically', () => {
    const longId = 'd'.repeat(198);
    const companion = liveDraftDocId(longId);
    expect(companion.length).toBeLessThanOrEqual(200);
    expect(companion.endsWith('~live')).toBe(true);
    expect(liveDraftDocId(longId)).toBe(companion);
    expect(() => liveDraftDocId('')).toThrow();
  });

  it('round-trips the companion association through build and assemble', async () => {
    const input = draft({ docId: 'doc-a~live', companionFor: 'doc-a', text: 'live edits' });
    const { manifest, chunks } = await buildJournalEntry(input);
    expect(manifest.companionFor).toBe('doc-a');
    expect(isValidManifest(manifest)).toBe(true);
    expect(await assembleJournalEntry(manifest, chunks)).toEqual(input);
  });

  it('keeps pre-companion manifests valid and free of the new field', async () => {
    const { manifest, chunks } = await buildJournalEntry(draft());
    expect(isValidManifest(manifest)).toBe(true);
    expect('companionFor' in manifest).toBe(false);
    const assembled = await assembleJournalEntry(manifest, chunks);
    expect(assembled).toEqual(draft());
    expect(assembled && 'companionFor' in assembled).toBe(false);
  });

  it('rejects a companion that names its own entry', async () => {
    await expect(buildJournalEntry(draft({ companionFor: 'doc-a' }))).rejects.toThrow(/Companion/);
    const { manifest } = await buildJournalEntry(draft());
    expect(isValidManifest({ ...manifest, companionFor: 'doc-a' })).toBe(false);
    expect(isValidManifest({ ...manifest, companionFor: 'someone-else' })).toBe(true);
  });
});

describe('quota eviction and pinned retention (Batch 2)', () => {
  const rec = (docId: string, sequence: number, timestamp: number, byteLength: number,
    extra: Partial<JournalRecordSummary> = {}): JournalRecordSummary => ({ docId, sequence, timestamp, byteLength, ...extra });

  it('pins the newest complete entry when the newest entry is structurally incomplete', () => {
    const records = [
      rec('a', 1, 10, 100, { chunkCount: 2, presentChunks: 2 }),
      rec('a', 2, 20, 100, { chunkCount: 2, presentChunks: 0 }),
    ];
    const pinned = pinNewestComplete(records);
    expect(pinned.filter((r) => r.pinned).map((r) => r.sequence)).toEqual([1]);
    // Collection over the caps removes the partial entry, never the complete fallback.
    const doomed = planGarbageCollection(pinned, { perDocumentBytes: 150, totalBytes: 1e9 });
    expect(doomed.map((r) => r.sequence)).toEqual([2]);
  });

  it('treats a sealed newest entry (no clear chunk count) as complete and pins it', () => {
    const records = [
      rec('a', 1, 10, 100, { chunkCount: 1, presentChunks: 1 }),
      rec('a', 2, 20, 100, { chunkCount: null, presentChunks: 0 }),
    ];
    expect(pinNewestComplete(records).filter((r) => r.pinned).map((r) => r.sequence)).toEqual([2]);
  });

  it('pins nothing when every entry is incomplete, leaving the planner fallback in charge', () => {
    const records = [rec('a', 1, 10, 100, { chunkCount: 3, presentChunks: 1 })];
    const pinned = pinNewestComplete(records);
    expect(pinned[0].pinned).toBeUndefined();
    expect(planGarbageCollection(pinned, { perDocumentBytes: 1, totalBytes: 1 })).toEqual([]);
  });

  it('does not mutate the records it pins', () => {
    const records = [rec('a', 1, 10, 100, { chunkCount: 1, presentChunks: 1 })];
    pinNewestComplete(records);
    expect(records[0].pinned).toBeUndefined();
  });

  it('evicts oldest reclaimable entries until the incoming draft fits', () => {
    const records = [
      rec('a', 1, 100, 40), rec('a', 2, 400, 40),
      rec('b', 1, 200, 40), rec('b', 2, 500, 40),
    ];
    expect(planQuotaEviction(records, 50).map((r) => [r.docId, r.sequence])).toEqual([['a', 1], ['b', 1]]);
    expect(planQuotaEviction(records, 0)).toEqual([]);
    expect(planQuotaEviction(records, Infinity).map((r) => [r.docId, r.sequence])).toEqual([['a', 1], ['b', 1]]);
  });

  it('never evicts a pinned entry, even when a newer entry exists for the same document', () => {
    const records = [rec('a', 1, 100, 40, { pinned: true }), rec('a', 2, 200, 40)];
    expect(planQuotaEviction(records, Infinity).map((r) => r.sequence)).toEqual([2]);
  });

  it('rejects a negative or NaN incoming size', () => {
    expect(() => planQuotaEviction([], -1)).toThrow();
    expect(() => planQuotaEviction([], Number.NaN)).toThrow();
  });
});

describe('restore helpers (AUD-02 integration)', () => {
  it('advances sequences past the previous value even when the clock has not moved', () => {
    expect(nextJournalSequence(-1, 1000)).toBe(1000);
    expect(nextJournalSequence(1000, 1000)).toBe(1001);
    expect(nextJournalSequence(1000, 5000)).toBe(5000);
  });

  it('rejects an invalid previous sequence', () => {
    expect(() => nextJournalSequence(1.5, 0)).toThrow();
    expect(() => nextJournalSequence(-2, 0)).toThrow();
  });

  it('restores the draft only when its text differs from the snapshot', () => {
    expect(chooseRestoreText('same', null)).toBe('snapshot');
    expect(chooseRestoreText('same', { text: 'same' })).toBe('snapshot');
    expect(chooseRestoreText('old', { text: 'new' })).toBe('draft');
  });
});
