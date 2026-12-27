// IndexedDB store for the draft journal (AUD-02, encryption AUD-03). Each draft is written in
// one readwrite transaction: all chunks plus the manifest. IndexedDB commits or aborts the
// transaction as a whole, so a manifest is never visible without its chunks. Older complete
// entries are only removed after a newer one has committed.
//
// Encryption is optional per write. When a key ring is passed, the manifest and each chunk's
// text are sealed with AES-256-GCM; the document id and sequence stay in clear so retention can
// run without any key. Plaintext and sealed rows can coexist, for example after encryption is
// turned on or off.
import {
  assembleJournalEntry, buildJournalEntry, isValidManifest, pinNewestComplete, planGarbageCollection,
  planQuotaEviction, type DraftInput, type JournalChunk, type JournalManifest, type JournalRecordSummary,
} from './recovery-journal';
import {
  isSealedRecord, KeyUnavailableError, openText, sealText, type JournalKeyRing, type SealedRecord,
} from './recovery-crypto';

export const JOURNAL_DB = 'wrytrove-draft-journal-v2';
const MANIFESTS = 'manifests';
const CHUNKS = 'journal';

export interface CommitResult {
  saved: boolean;
  quotaExceeded: boolean;
  /** True when encryption was requested but the key was not available; nothing was written. */
  keyUnavailable: boolean;
  /** Sequence of the last complete draft still stored for this document after the attempt. */
  lastCompleteSequence: number | null;
}

export interface RecoveryRead {
  /** Newest verified draft per document that could be read. */
  drafts: DraftInput[];
  /** Entries skipped because chunks were missing or failed verification. */
  skipped: number;
  /**
   * Newer entries that could not be verified, shown separately from the restored draft. Their
   * document still restores the last complete draft, or nothing if no complete draft exists.
   */
  partial: PartialDraft[];
  /**
   * Documents whose newest draft is sealed with a key that is not loaded. They are not
   * replaced by an older draft; the UI must offer an explicit export or delete decision.
   */
  locked: string[];
}

export interface PartialDraft {
  docId: string;
  sequence: number;
}

interface SealedManifestRow {
  version: number;
  docId: string;
  sequence: number;
  timestamp: number;
  byteLength: number;
  sealed: SealedRecord;
}

interface SealedChunkRow {
  docId: string;
  sequence: number;
  index: number;
  sealed: SealedRecord;
}

type ManifestRow = JournalManifest | SealedManifestRow;
type ChunkRow = JournalChunk | SealedChunkRow;

/** Index view used for retention and counts. It never requires decryption. */
interface IndexRow {
  docId: string;
  sequence: number;
  timestamp: number;
  byteLength: number;
  /** Declared chunk count for plaintext manifests; null for sealed rows (not readable in clear). */
  chunkCount: number | null;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(JOURNAL_DB, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore(MANIFESTS, { keyPath: ['docId', 'sequence'] });
        db.createObjectStore(CHUNKS, { keyPath: ['docId', 'sequence', 'index'] });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => { dbPromise = null; reject(request.error || new Error('Unable to open the draft journal.')); };
      request.onblocked = () => { dbPromise = null; reject(new Error('The draft journal is blocked by another window.')); };
    });
  }
  return dbPromise;
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Draft journal transaction failed.'));
    tx.onabort = () => reject(tx.error || new Error('Draft journal transaction was interrupted.'));
  });
}

function req<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Draft journal read failed.'));
  });
}

/**
 * Run writes in one transaction. A synchronous failure (for example QuotaExceededError thrown
 * by put) aborts the whole transaction, so no partial subset of the writes can commit.
 */
async function writeAtomically(stores: string[], write: (tx: IDBTransaction) => void): Promise<void> {
  const db = await open();
  const tx = db.transaction(stores, 'readwrite', { durability: 'strict' });
  const finished = done(tx);
  try {
    write(tx);
  } catch (error) {
    try { tx.abort(); } catch { /* already finished */ }
    await finished.catch(() => undefined);
    throw error;
  }
  await finished;
}

const isQuota = (error: unknown) => (error as { name?: string } | null)?.name === 'QuotaExceededError';

// Writes, reads and garbage collection share one queue so they never interleave.
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation, operation);
  queue = next.catch(() => undefined);
  return next;
}

const isSealedManifestRow = (row: unknown): row is SealedManifestRow => {
  if (!row || typeof row !== 'object') return false;
  const r = row as Partial<SealedManifestRow>;
  return typeof r.docId === 'string' && r.docId.length > 0 && r.docId.length <= 200
    && Number.isSafeInteger(r.sequence) && (r.sequence as number) >= 0
    && Number.isFinite(r.timestamp)
    && Number.isSafeInteger(r.byteLength) && (r.byteLength as number) >= 0
    && isSealedRecord(r.sealed);
};

function indexOf(row: unknown): IndexRow | null {
  if (isValidManifest(row)) return { docId: row.docId, sequence: row.sequence, timestamp: row.timestamp, byteLength: row.byteLength, chunkCount: row.chunkCount };
  if (isSealedManifestRow(row)) return { docId: row.docId, sequence: row.sequence, timestamp: row.timestamp, byteLength: row.byteLength, chunkCount: null };
  return null;
}

/** Store a complete draft, then collect older entries under the retention caps. */
export function commitDraft(input: DraftInput, ring: JournalKeyRing | null = null): Promise<CommitResult> {
  return serial(async () => {
    const fail = async (extra: Partial<CommitResult> = {}): Promise<CommitResult> => ({
      saved: false, quotaExceeded: false, keyUnavailable: false,
      lastCompleteSequence: await lastCompleteSequence(input.docId, ring), ...extra,
    });
    let manifestRow: ManifestRow;
    let chunkRows: ChunkRow[];
    let incomingBytes = 0;
    try {
      const entry = await buildJournalEntry(input);
      incomingBytes = entry.manifest.byteLength;
      if (ring) {
        const sealedManifest = await sealText(JSON.stringify(entry.manifest), ring, { kind: 'manifest', docId: input.docId, sequence: input.sequence });
        manifestRow = { version: entry.manifest.version, docId: input.docId, sequence: input.sequence, timestamp: input.timestamp, byteLength: entry.manifest.byteLength, sealed: sealedManifest };
        chunkRows = [];
        for (const chunk of entry.chunks) {
          const sealed = await sealText(chunk.data, ring, { kind: 'chunk', docId: input.docId, sequence: input.sequence, index: chunk.index });
          chunkRows.push({ docId: input.docId, sequence: input.sequence, index: chunk.index, sealed });
        }
      } else {
        manifestRow = entry.manifest;
        chunkRows = entry.chunks;
      }
    } catch (error) {
      if (error instanceof KeyUnavailableError) return fail({ keyUnavailable: true });
      return fail();
    }
    // One transaction holds every chunk plus the manifest, so an interrupted write (kill,
    // abort, quota) commits nothing and the previous complete draft stays readable.
    const attemptWrite = async (): Promise<'ok' | 'quota' | 'failed'> => {
      try {
        await writeAtomically([MANIFESTS, CHUNKS], (tx) => {
          const chunks = tx.objectStore(CHUNKS);
          for (const chunk of chunkRows) chunks.put(chunk);
          tx.objectStore(MANIFESTS).put(manifestRow);
        });
        return 'ok';
      } catch (error) {
        return isQuota(error) ? 'quota' : 'failed';
      }
    };
    let outcome = await attemptWrite();
    if (outcome === 'failed') return fail();
    if (outcome === 'quota') {
      // Storage exhaustion must not deadlock against retention: a full journal whose space is
      // held by older timeline entries would otherwise reject every new draft forever, because
      // collection only ran after a successful commit. Evict reclaimable entries (never the
      // pinned newest entry of any document, including this document's previous complete draft)
      // and retry — first enough for the incoming draft, then everything reclaimable.
      for (const target of [incomingBytes, Infinity]) {
        const scan = await scanJournal().catch(() => null);
        if (!scan) break;
        const evictable = planQuotaEviction(pinNewestComplete(scan.records), target);
        const orphanKeys = scan.orphanChunkKeys.slice(0, MAX_ORPHAN_SWEEP);
        if (!evictable.length && !orphanKeys.length) break;
        try {
          await deleteEntries(evictable, orphanKeys);
        } catch {
          return fail({ quotaExceeded: true });
        }
        outcome = await attemptWrite();
        if (outcome === 'ok') break;
        if (outcome === 'failed') return fail();
      }
      if (outcome !== 'ok') return fail({ quotaExceeded: true });
    }
    await collectGarbage();
    return { saved: true, quotaExceeded: false, keyUnavailable: false, lastCompleteSequence: input.sequence };
  });
}

async function collectGarbage(): Promise<void> {
  try {
    const scan = await scanJournal();
    // Pinning comes first: an interrupted newer write must never turn retention against the
    // last complete draft it shadowed. Orphan chunks (no manifest at all) are swept with the
    // doomed entries so interrupted commits cannot leak storage forever.
    const doomed = planGarbageCollection(pinNewestComplete(scan.records));
    const orphanKeys = scan.orphanChunkKeys.slice(0, MAX_ORPHAN_SWEEP);
    if (doomed.length || orphanKeys.length) await deleteEntries(doomed, orphanKeys);
  } catch {
    // Retention is best-effort. Extra entries are harmless; the pinned entry is never removed.
  }
}

async function lastCompleteSequence(docId: string, ring: JournalKeyRing | null): Promise<number | null> {
  try {
    const db = await open();
    const tx = db.transaction([MANIFESTS, CHUNKS], 'readonly');
    const range = IDBKeyRange.bound([docId, 0], [docId, Number.MAX_SAFE_INTEGER]);
    const [manifests, chunks] = await Promise.all([
      req(tx.objectStore(MANIFESTS).getAll(range)) as Promise<ManifestRow[]>,
      req(tx.objectStore(CHUNKS).getAll(IDBKeyRange.bound([docId, 0], [docId, Number.MAX_SAFE_INTEGER, Infinity]))) as Promise<ChunkRow[]>,
    ]);
    for (const row of manifests.reverse()) {
      const index = indexOf(row);
      if (!index) continue;
      const outcome = await resolveEntry(row, chunks.filter((chunk) => chunk.sequence === index.sequence), ring);
      if (outcome.kind === 'ok') return index.sequence;
      if (outcome.kind === 'locked') return null;
    }
    return null;
  } catch { return null; }
}

/** Cap on orphan chunk keys swept in one pass; a pathological store drains over later commits. */
const MAX_ORPHAN_SWEEP = 10_000;

interface JournalScan {
  records: JournalRecordSummary[];
  /** Chunk rows whose (docId, sequence) has no manifest: debris an interrupted write can leave. */
  orphanChunkKeys: IDBValidKey[];
}

/**
 * One pass over the journal index plus a key-only cursor over the chunk store. Chunk payloads
 * are never loaded here. The scan reports how many chunk rows each manifest actually has, which
 * is what lets retention tell a complete entry from an interrupted partial write.
 */
async function scanJournal(): Promise<JournalScan> {
  const db = await open();
  const tx = db.transaction([MANIFESTS, CHUNKS], 'readonly');
  const manifests = await req(tx.objectStore(MANIFESTS).getAll());
  const indexRows = manifests.map(indexOf).filter((entry): entry is IndexRow => entry !== null);
  const manifestKeys = new Set(indexRows.map((row) => `${row.docId}\u0000${row.sequence}`));
  const counts = new Map<string, number>();
  const orphanChunkKeys: IDBValidKey[] = [];
  await new Promise<void>((resolve, reject) => {
    const cursorRequest = tx.objectStore(CHUNKS).openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) { resolve(); return; }
      const key = cursor.primaryKey as [string, number, number];
      const entryKey = `${key[0]}\u0000${key[1]}`;
      counts.set(entryKey, (counts.get(entryKey) ?? 0) + 1);
      if (!manifestKeys.has(entryKey) && orphanChunkKeys.length <= MAX_ORPHAN_SWEEP) orphanChunkKeys.push(cursor.primaryKey);
      cursor.continue();
    };
    cursorRequest.onerror = () => reject(cursorRequest.error || new Error('Draft journal scan failed.'));
  });
  const records = indexRows.map((row) => ({ ...row, presentChunks: counts.get(`${row.docId}\u0000${row.sequence}`) ?? 0 }));
  return { records, orphanChunkKeys };
}

async function deleteEntries(entries: readonly JournalRecordSummary[], chunkKeys: readonly IDBValidKey[] = []): Promise<void> {
  if (!entries.length && !chunkKeys.length) return;
  await writeAtomically([MANIFESTS, CHUNKS], (tx) => {
    for (const r of entries) {
      tx.objectStore(MANIFESTS).delete([r.docId, r.sequence]);
      tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([r.docId, r.sequence, -Infinity], [r.docId, r.sequence, Infinity]));
    }
    for (const key of chunkKeys) tx.objectStore(CHUNKS).delete(key);
  });
}

/** Remove exactly one journal entry, keeping every other entry for the document. */
export function deleteDraftAt(docId: string, sequence: number): Promise<void> {
  return serial(async () => {
    if (typeof docId !== 'string' || !docId || docId.length > 200
      || !Number.isSafeInteger(sequence) || sequence < 0) {
      throw new Error('deleteDraftAt needs a document id and a non-negative sequence.');
    }
    await deleteEntries([{ docId, sequence, timestamp: 0, byteLength: 0 }]);
  });
}

type Resolution = { kind: 'ok'; draft: DraftInput } | { kind: 'locked' } | { kind: 'bad' };

async function resolveEntry(manifestRow: ManifestRow, chunkRows: ChunkRow[], ring: JournalKeyRing | null): Promise<Resolution> {
  let manifest: JournalManifest;
  const chunks: JournalChunk[] = [];
  try {
    if (isSealedManifestRow(manifestRow)) {
      if (!ring) return { kind: 'locked' };
      const parsed: unknown = JSON.parse(await openText(manifestRow.sealed, ring, { kind: 'manifest', docId: manifestRow.docId, sequence: manifestRow.sequence }));
      if (!isValidManifest(parsed) || parsed.docId !== manifestRow.docId || parsed.sequence !== manifestRow.sequence) return { kind: 'bad' };
      manifest = parsed;
    } else if (isValidManifest(manifestRow)) {
      manifest = manifestRow;
    } else {
      return { kind: 'bad' };
    }
    for (const row of chunkRows) {
      if ('sealed' in row) {
        if (!ring) return { kind: 'locked' };
        chunks.push({ docId: row.docId, sequence: row.sequence, index: row.index, data: await openText(row.sealed, ring, { kind: 'chunk', docId: row.docId, sequence: row.sequence, index: row.index }) });
      } else {
        chunks.push(row);
      }
    }
  } catch (error) {
    if (error instanceof KeyUnavailableError) return { kind: 'locked' };
    return { kind: 'bad' };
  }
  const draft = await assembleJournalEntry(manifest, chunks);
  return draft ? { kind: 'ok', draft } : { kind: 'bad' };
}

/**
 * Return the newest readable draft for each document. A damaged entry is skipped and the
 * next-older complete entry is tried. A document whose newest entry is locked is reported in
 * `locked` and is not replaced by an older draft.
 */
export async function readRecoveryDrafts(ring: JournalKeyRing | null = null): Promise<RecoveryRead> {
  return serial(async () => {
    const db = await open();
    const tx = db.transaction([MANIFESTS, CHUNKS], 'readonly');
    const manifests = await req(tx.objectStore(MANIFESTS).getAll()) as unknown[];
    const chunkRows = await req(tx.objectStore(CHUNKS).getAll()) as ChunkRow[];
    const byKey = new Map<string, ChunkRow[]>();
    for (const row of chunkRows) {
      const key = `${row.docId}\u0000${row.sequence}`;
      const list = byKey.get(key);
      if (list) list.push(row); else byKey.set(key, [row]);
    }
    const valid = manifests
      .map((row) => ({ row, index: indexOf(row) }))
      .filter((entry): entry is { row: ManifestRow; index: IndexRow } => entry.index !== null);
    const newestFirst = [...valid].sort((a, b) => a.index.docId.localeCompare(b.index.docId) || b.index.sequence - a.index.sequence);

    const drafts: DraftInput[] = [];
    const locked: string[] = [];
    let skipped = 0;
    const partial: PartialDraft[] = [];
    const finished = new Set<string>();
    for (const { row, index } of newestFirst) {
      if (finished.has(index.docId)) continue;
      const chunks = byKey.get(`${index.docId}\u0000${index.sequence}`) ?? [];
      const outcome = await resolveEntry(row, chunks, ring);
      if (outcome.kind === 'ok') { drafts.push(outcome.draft); finished.add(index.docId); }
      else if (outcome.kind === 'locked') { locked.push(index.docId); finished.add(index.docId); }
      else {
        skipped += 1;
        // Only entries newer than the document's restored draft (or with no restored draft) are partial.
        if (!finished.has(index.docId)) partial.push({ docId: index.docId, sequence: index.sequence });
      }
    }
    return { drafts, skipped, locked, partial };
  });
}

async function readManifestRow(docId: string, sequence: number): Promise<ManifestRow | null> {
  const db = await open();
  const tx = db.transaction(MANIFESTS, 'readonly');
  const row = await req(tx.objectStore(MANIFESTS).get([docId, sequence])) as ManifestRow | undefined;
  return row ?? null;
}

async function writeManifestRow(row: ManifestRow): Promise<void> {
  await writeAtomically([MANIFESTS], (tx) => { tx.objectStore(MANIFESTS).put(row); });
}

/**
 * Update only the caret position stored with an existing complete draft.
 *
 * Moving the caret must not re-send the document. This writes one small manifest row instead of
 * every content chunk, so a session that is mostly reading and clicking costs a few hundred
 * bytes per flush instead of the whole file. Returns false when nothing changed or the entry
 * cannot be read (missing, sealed without a key, or implausible cursor); the caller may then
 * write a full draft instead.
 */
export function updateDraftCursor(
  docId: string, sequence: number, cursor: number, ring: JournalKeyRing | null = null,
): Promise<boolean> {
  if (typeof docId !== 'string' || !docId || !Number.isSafeInteger(sequence) || sequence < 0
    || !Number.isSafeInteger(cursor) || cursor < 0) {
    return Promise.resolve(false);
  }
  return serial(async () => {
    try {
      const row = await readManifestRow(docId, sequence);
      if (!row) return false;
      let next: ManifestRow;
      if (isSealedManifestRow(row)) {
        if (!ring) return false;
        const opened = await openText(row.sealed, ring, { kind: 'manifest', docId: row.docId, sequence: row.sequence });
        const parsed: unknown = JSON.parse(opened);
        if (!isValidManifest(parsed) || parsed.docId !== row.docId || parsed.sequence !== row.sequence) return false;
        if (parsed.cursor === cursor) return false;
        // Only the manifest is re-sealed; every chunk stays exactly as it was written.
        const sealed = await sealText(JSON.stringify({ ...parsed, cursor }), ring, { kind: 'manifest', docId: row.docId, sequence: row.sequence });
        next = { ...row, sealed };
      } else if (isValidManifest(row)) {
        if (row.cursor === cursor) return false;
        next = { ...row, cursor };
      } else {
        return false;
      }
      await writeManifestRow(next);
      return true;
    } catch {
      // A cursor is a convenience, never a reason to report that recovery failed.
      return false;
    }
  });
}

/** Remove every journal entry for one document, e.g. after the user discards a draft. Needs no key. */
export function deleteDraftsFor(docId: string): Promise<void> {
  return serial(async () => {
    await writeAtomically([MANIFESTS, CHUNKS], (tx) => {
      tx.objectStore(MANIFESTS).delete(IDBKeyRange.bound([docId, -Infinity], [docId, Infinity]));
      tx.objectStore(CHUNKS).delete(IDBKeyRange.bound([docId, -Infinity, -Infinity], [docId, Infinity, Infinity]));
    });
  });
}

/** Remove every draft, e.g. when the user turns recovery off. Needs no key. */
export function clearAllDrafts(): Promise<void> {
  return serial(async () => {
    await writeAtomically([MANIFESTS, CHUNKS], (tx) => {
      tx.objectStore(MANIFESTS).clear();
      tx.objectStore(CHUNKS).clear();
    });
  });
}
