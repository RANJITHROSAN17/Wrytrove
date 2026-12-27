// Pure draft-journal format for AUD-02. No IndexedDB or DOM access lives here so the
// rules (chunking, verification, three-way classification, garbage collection) are testable.
// Recovery is a crash-safety aid, not a backup: the file on disk remains authoritative.
import type { LineEnding, TextEncoding } from './encoding';
import { MAX_FILE_BYTES, sha256 } from './encoding';

export const JOURNAL_VERSION = 2;
/** Code units per content chunk. Chunks never split a surrogate pair. */
export const CHUNK_CHARS = 64 * 1024;
/** Per-document cap: the largest file the editor will open. */
export const MAX_DOCUMENT_DRAFT_BYTES = MAX_FILE_BYTES;
/** Total cap across every document's retained journal entries. */
export const MAX_JOURNAL_TOTAL_BYTES = 100 * 1024 * 1024;

const encodings = new Set<TextEncoding>(['UTF-8', 'UTF-8 BOM', 'UTF-16 LE', 'UTF-16 BE']);
const lineEndings = new Set<LineEnding>(['LF', 'CRLF', 'CR']);

/** Versioned header for one complete draft. Only written after every chunk is stored. */
export interface JournalManifest {
  version: typeof JOURNAL_VERSION;
  docId: string;
  /**
   * Batch 2: the tab this entry is the "live edits" companion for, when this entry is one.
   * A tab awaiting draft review can receive fresh edits; those edits are journaled under a
   * separate companion id so neither version can overwrite the other in the journal.
   * Absent (or null) on entries written before companion drafts existed.
   */
  companionFor?: string | null;
  /** Opaque token derived by the caller; raw paths are not stored in the index. */
  pathToken: string | null;
  /** Disk hash when the draft was captured, or null for an unsaved new document. */
  baseHash: string | null;
  sequence: number;
  timestamp: number;
  encoding: TextEncoding;
  lineEnding: LineEnding;
  cursor: number;
  chunkCount: number;
  byteLength: number;
  /** SHA-256 of the UTF-8 text, used to verify reassembly and to compare against disk. */
  contentHash: string;
}

export interface JournalChunk {
  docId: string;
  sequence: number;
  index: number;
  data: string;
}

export interface DraftInput {
  docId: string;
  /** Batch 2: base tab id when this draft is a live-edits companion entry. See JournalManifest. */
  companionFor?: string | null;
  pathToken: string | null;
  baseHash: string | null;
  sequence: number;
  timestamp: number;
  encoding: TextEncoding;
  lineEnding: LineEnding;
  cursor: number;
  text: string;
}

const encoder = new TextEncoder();

/**
 * Batch 2: journal id for the live-edits companion of a tab. Fresh edits made on a tab whose
 * recovered draft is held for review are stored under this id, never under the tab's own id,
 * so an abrupt kill cannot collapse the two independently-edited versions into one entry.
 * The association is also persisted in the manifest (`companionFor`); this id derivation is
 * what lets the next session find and continue the same companion entry deterministically.
 */
export const LIVE_DRAFT_SUFFIX = '~live';

/** Deterministic companion id for a tab id. Idempotent for ids that already carry the suffix. */
export function liveDraftDocId(docId: string): string {
  if (!docId || docId.length > 200) throw new Error('Live draft needs a document id of 1 to 200 characters.');
  if (docId.endsWith(LIVE_DRAFT_SUFFIX)) return docId;
  const plain = `${docId}${LIVE_DRAFT_SUFFIX}`;
  if (plain.length <= 200) return plain;
  // Very long ids: keep the entry inside the 200-char id limit with a stable short hash of the
  // full id. The manifest's `companionFor` carries the exact association in this case.
  let hash = 0x811c9dc5;
  for (let i = 0; i < docId.length; i += 1) {
    hash ^= docId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, '0');
  return `${docId.slice(0, 200 - LIVE_DRAFT_SUFFIX.length - 9)}~${hex}${LIVE_DRAFT_SUFFIX}`;
}

/** Base tab id encoded by a companion id, or null when `docId` is not a companion id. */
export function liveBaseDocId(docId: string): string | null {
  if (!docId.endsWith(LIVE_DRAFT_SUFFIX)) return null;
  const base = docId.slice(0, -LIVE_DRAFT_SUFFIX.length);
  return base.length > 0 ? base : null;
}

/** Split text into chunks without cutting a UTF-16 surrogate pair across a boundary. */
export function chunkText(text: string, size = CHUNK_CHARS): string[] {
  if (!Number.isInteger(size) || size < 2) throw new Error('Chunk size must be an integer of at least 2.');
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1; // keep the high surrogate with its pair
    }
    if (end <= start) end = Math.min(text.length, start + 2);
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).byteLength;
}

/** Build the manifest and chunks for one draft. Throws if the draft exceeds the per-document cap. */
export async function buildJournalEntry(input: DraftInput): Promise<{ manifest: JournalManifest; chunks: JournalChunk[] }> {
  validateInput(input);
  const byteLength = utf8ByteLength(input.text);
  if (byteLength > MAX_DOCUMENT_DRAFT_BYTES) throw new JournalLimitError('document', byteLength);
  const pieces = chunkText(input.text);
  const contentHash = await sha256(encoder.encode(input.text));
  const manifest: JournalManifest = {
    version: JOURNAL_VERSION,
    docId: input.docId,
    ...(input.companionFor ? { companionFor: input.companionFor } : {}),
    pathToken: input.pathToken,
    baseHash: input.baseHash,
    sequence: input.sequence,
    timestamp: input.timestamp,
    encoding: input.encoding,
    lineEnding: input.lineEnding,
    cursor: input.cursor,
    chunkCount: pieces.length,
    byteLength,
    contentHash,
  };
  const chunks = pieces.map((data, index) => ({ docId: input.docId, sequence: input.sequence, index, data }));
  return { manifest, chunks };
}

/**
 * Reassemble a draft. Returns null (never a partial text) unless every chunk is present,
 * in order, belongs to this document and sequence, and the hash matches the manifest.
 */
export async function assembleJournalEntry(manifest: JournalManifest, chunks: JournalChunk[]): Promise<DraftInput | null> {
  if (!isValidManifest(manifest) || chunks.length !== manifest.chunkCount) return null;
  const ordered = [...chunks].sort((a, b) => a.index - b.index);
  for (let i = 0; i < ordered.length; i += 1) {
    const chunk = ordered[i];
    if (chunk.index !== i || chunk.docId !== manifest.docId || chunk.sequence !== manifest.sequence || typeof chunk.data !== 'string') return null;
  }
  const text = ordered.map((chunk) => chunk.data).join('');
  if (utf8ByteLength(text) !== manifest.byteLength) return null;
  if (await sha256(encoder.encode(text)) !== manifest.contentHash) return null;
  return {
    docId: manifest.docId, pathToken: manifest.pathToken, baseHash: manifest.baseHash,
    sequence: manifest.sequence, timestamp: manifest.timestamp, encoding: manifest.encoding,
    lineEnding: manifest.lineEnding, cursor: manifest.cursor, text,
    ...(manifest.companionFor ? { companionFor: manifest.companionFor } : {}),
  };
}

export function isValidManifest(value: unknown): value is JournalManifest {
  if (!value || typeof value !== 'object') return false;
  const m = value as Partial<JournalManifest>;
  return m.version === JOURNAL_VERSION
    && typeof m.docId === 'string' && m.docId.length > 0 && m.docId.length <= 200
    && (m.companionFor === undefined || m.companionFor === null
      || (typeof m.companionFor === 'string' && m.companionFor.length > 0 && m.companionFor.length <= 200 && m.companionFor !== m.docId))
    && (m.pathToken === null || (typeof m.pathToken === 'string' && m.pathToken.length <= 200))
    && (m.baseHash === null || typeof m.baseHash === 'string')
    && Number.isSafeInteger(m.sequence) && (m.sequence as number) >= 0
    && Number.isFinite(m.timestamp)
    && typeof m.encoding === 'string' && encodings.has(m.encoding)
    && typeof m.lineEnding === 'string' && lineEndings.has(m.lineEnding)
    && Number.isSafeInteger(m.cursor) && (m.cursor as number) >= 0
    && Number.isSafeInteger(m.chunkCount) && (m.chunkCount as number) >= 0
    && Number.isSafeInteger(m.byteLength) && (m.byteLength as number) >= 0 && (m.byteLength as number) <= MAX_DOCUMENT_DRAFT_BYTES
    && typeof m.contentHash === 'string' && /^[0-9a-f]{64}$/.test(m.contentHash);
}

function validateInput(input: DraftInput): void {
  if (!input.docId || input.docId.length > 200) throw new Error('Draft needs a document id of 1 to 200 characters.');
  if (input.companionFor !== undefined && input.companionFor !== null
    && (typeof input.companionFor !== 'string' || !input.companionFor || input.companionFor.length > 200 || input.companionFor === input.docId)) {
    throw new Error('Companion draft must name a different document id of 1 to 200 characters.');
  }
  if (!Number.isSafeInteger(input.sequence) || input.sequence < 0) throw new Error('Draft sequence must be a non-negative integer.');
  if (!encodings.has(input.encoding) || !lineEndings.has(input.lineEnding)) throw new Error('Draft has an unknown encoding or line ending.');
  if (!Number.isSafeInteger(input.cursor) || input.cursor < 0 || input.cursor > input.text.length) throw new Error('Draft cursor is outside the text.');
}

export class JournalLimitError extends Error {
  constructor(readonly scope: 'document' | 'total', readonly bytes: number) {
    super(`Recovery draft exceeds the ${scope} limit (${bytes} bytes).`);
    this.name = 'JournalLimitError';
  }
}

/**
 * Compare a recovered draft with the file on disk right now.
 * - equal-hash: the draft already matches disk; nothing to restore.
 * - draft-newer: disk is unchanged since the draft was captured, so the draft is the newer work.
 * - disk-newer: disk changed after the draft's base; the user must compare, never auto-apply.
 * - unsaved: the draft has no base file (a new document).
 */
export type RecoveryRelation = 'equal-hash' | 'draft-newer' | 'disk-newer' | 'unsaved';

export function classifyDraft(draft: Pick<DraftInput, 'baseHash'> & { contentHash: string }, diskHash: string | null): RecoveryRelation {
  if (diskHash !== null && draft.contentHash === diskHash) return 'equal-hash';
  if (draft.baseHash === null) return 'unsaved';
  if (diskHash !== null && draft.baseHash === diskHash) return 'draft-newer';
  return 'disk-newer';
}

export interface JournalRecordSummary {
  docId: string;
  sequence: number;
  timestamp: number;
  byteLength: number;
  /**
   * Batch 2: set by `pinNewestComplete`. A pinned entry is never collected, even when a newer
   * structurally incomplete entry exists, so garbage collection cannot delete the last complete
   * draft that a partial newer write would otherwise shadow.
   */
  pinned?: boolean;
  /** Declared chunk count when known without decryption (null for sealed entries). */
  chunkCount?: number | null;
  /** Chunk rows actually present for this entry, when the caller scanned the chunk store. */
  presentChunks?: number | null;
}

export interface RetentionLimits {
  perDocumentBytes: number;
  totalBytes: number;
}

/**
 * Protection rule shared by garbage collection and quota eviction. An explicitly pinned entry
 * (see `pinNewestComplete`) is protected. When a document has no pinned entry, its newest entry
 * is protected instead, which preserves the pre-Batch-2 behaviour for callers that do not pin.
 */
function protectedPredicate(records: JournalRecordSummary[]): (r: JournalRecordSummary) => boolean {
  const newestByDoc = new Map<string, number>();
  const pinnedDocs = new Set<string>();
  for (const r of records) {
    newestByDoc.set(r.docId, Math.max(newestByDoc.get(r.docId) ?? -1, r.sequence));
    if (r.pinned) pinnedDocs.add(r.docId);
  }
  return (r) => r.pinned === true || (!pinnedDocs.has(r.docId) && newestByDoc.get(r.docId) === r.sequence);
}

/**
 * Batch 2: mark the entry that must survive collection for each document. Normally that is the
 * newest entry, but when the newest entry is structurally incomplete (fewer chunk rows than its
 * manifest declares — the shape an interrupted write can leave behind), the newest structurally
 * complete entry is pinned instead and the incomplete entry becomes collectable. Sealed entries
 * declare no chunk count in clear, so they are treated as complete: they are never evicted on a
 * guess. Returns copies; the input records are not mutated.
 */
export function pinNewestComplete(records: JournalRecordSummary[]): JournalRecordSummary[] {
  const byDoc = new Map<string, JournalRecordSummary[]>();
  for (const r of records) byDoc.set(r.docId, [...(byDoc.get(r.docId) ?? []), r]);
  const structurallyComplete = (r: JournalRecordSummary): boolean =>
    r.chunkCount == null || r.presentChunks == null || r.presentChunks >= r.chunkCount;
  const pinnedSequence = new Map<string, number>();
  for (const [docId, entries] of byDoc) {
    const newestFirst = [...entries].sort((a, b) => b.sequence - a.sequence);
    const chosen = structurallyComplete(newestFirst[0]) ? newestFirst[0] : newestFirst.find(structurallyComplete);
    if (chosen) pinnedSequence.set(docId, chosen.sequence);
  }
  return records.map((r) => {
    const copy = { ...r };
    if (pinnedSequence.get(r.docId) === r.sequence) copy.pinned = true;
    else delete copy.pinned;
    return copy;
  });
}

/**
 * Batch 2: oldest-first entries to evict so a new draft of `incomingBytes` can be committed
 * after a quota failure. Protected entries (the pinned/newest entry of every document, including
 * the previous complete draft of the document being written) are never evicted; eviction stops
 * as soon as at least `incomingBytes` would be freed, or when nothing reclaimable remains.
 * Pass `Infinity` to reclaim everything reclaimable.
 */
export function planQuotaEviction(records: JournalRecordSummary[], incomingBytes: number): JournalRecordSummary[] {
  if (!Number.isFinite(incomingBytes) && incomingBytes !== Infinity) throw new Error('Incoming draft size must be a non-negative number.');
  if (incomingBytes < 0) throw new Error('Incoming draft size must be a non-negative number.');
  const isProtected = protectedPredicate(records);
  const candidates = records
    .filter((r) => !isProtected(r))
    .sort((a, b) => a.timestamp - b.timestamp || a.sequence - b.sequence || a.docId.localeCompare(b.docId));
  const evictions: JournalRecordSummary[] = [];
  let freed = 0;
  for (const r of candidates) {
    if (freed >= incomingBytes) break;
    freed += r.byteLength;
    evictions.push(r);
  }
  return evictions;
}

/**
 * Decide which complete entries to delete. The newest complete entry of every document is
 * always kept, even when caps are exceeded, so a cap can never remove the current draft.
 * Older entries are dropped oldest-first until the caps hold.
 */
export function planGarbageCollection(records: JournalRecordSummary[], limits: RetentionLimits = { perDocumentBytes: MAX_DOCUMENT_DRAFT_BYTES, totalBytes: MAX_JOURNAL_TOTAL_BYTES }): JournalRecordSummary[] {
  const isProtected = protectedPredicate(records);
  const deletions: JournalRecordSummary[] = [];
  const removed = new Set<JournalRecordSummary>();

  // Per-document: drop older entries whose total for that document exceeds the cap.
  const byDoc = new Map<string, JournalRecordSummary[]>();
  for (const r of records) byDoc.set(r.docId, [...(byDoc.get(r.docId) ?? []), r]);
  for (const entries of byDoc.values()) {
    let total = entries.reduce((sum, r) => sum + r.byteLength, 0);
    const oldestFirst = entries.filter((r) => !isProtected(r)).sort((a, b) => a.sequence - b.sequence);
    for (const r of oldestFirst) {
      if (total <= limits.perDocumentBytes) break;
      total -= r.byteLength; removed.add(r); deletions.push(r);
    }
  }

  // Total: sequences are per document, so age across documents is judged by timestamp.
  let total = records.reduce((sum, r) => sum + r.byteLength, 0) - [...removed].reduce((s, r) => s + r.byteLength, 0);
  const candidates = records.filter((r) => !removed.has(r) && !isProtected(r)).sort((a, b) => a.timestamp - b.timestamp || a.sequence - b.sequence);
  for (const r of candidates) {
    if (total <= limits.totalBytes) break;
    total -= r.byteLength; removed.add(r); deletions.push(r);
  }
  return deletions;
}

/**
 * Next sequence for a document's draft. Sequences are wall-clock based, so a later launch always
 * writes a larger sequence than an earlier one, even though the in-memory counter is reset.
 */
export function nextJournalSequence(previous: number, nowMs: number): number {
  if (!Number.isSafeInteger(previous) || previous < -1) throw new Error('Previous sequence must be a safe integer of at least -1.');
  return Math.max(previous + 1, Math.trunc(nowMs));
}

/**
 * Choose the text to restore for a tab. The journal is written before the legacy snapshot, so a
 * draft that differs from the snapshot is the newer text. An identical draft adds nothing.
 */
export function chooseRestoreText(snapshotText: string, draft: Pick<DraftInput, 'text'> | null): 'draft' | 'snapshot' {
  if (!draft) return 'snapshot';
  return draft.text === snapshotText ? 'snapshot' : 'draft';
}
