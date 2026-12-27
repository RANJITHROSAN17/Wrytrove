// Recovery coordination extracted from `main.ts` (Phase 2, Batch 2 — first step).
//
// This module owns the two pieces of recovery bookkeeping that must never be split across
// callers: the serialized flush queue, and the registry of journal slots (main drafts, live
// companions, and companions retired pending post-snapshot deletion). The journal pass itself
// and the session snapshot stay in the app layer for now; the queue and slot registry — the
// parts where an ordering mistake loses work — now have a single owner with unit tests.

/** The companion-slot fields a document carries; `Doc` in main.ts satisfies this structurally. */
export interface LiveJournalSlots {
  liveJournalId: string | null;
  liveSeq: number;
  liveKey: string | null;
  liveCursor: number | null;
}

export class RecoveryCoordinator {
  /** Tab ids with a main-slot journal entry stored. */
  readonly journaledIds = new Set<string>();
  /** Companion journal ids with a stored entry. */
  readonly liveJournaledIds = new Set<string>();
  /** Companion journal id -> owning tab id, for cleanup when the tab closes. */
  readonly liveJournalOwners = new Map<string, string>();
  /**
   * Companion entries superseded during a journal pass. Deleted only after the session
   * snapshot that supersedes them is durable — deleting them inside the pass could destroy
   * the only copy of live edits if the process dies before the snapshot lands.
   */
  readonly retiredLiveDraftIds = new Set<string>();

  private queueTail: Promise<unknown> = Promise.resolve();

  /** Run one recovery operation after every previously queued one, never concurrently. */
  enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queueTail.then(operation, operation);
    this.queueTail = run.catch(() => undefined);
    return run;
  }

  trackLive(liveId: string, baseId: string): void {
    this.liveJournaledIds.add(liveId);
    this.liveJournalOwners.set(liveId, baseId);
  }

  forgetLive(liveId: string): void {
    this.liveJournaledIds.delete(liveId);
    this.liveJournalOwners.delete(liveId);
    this.retiredLiveDraftIds.delete(liveId);
  }

  /**
   * Mark a tab's live-companion entry superseded and clear its slots. Returns true when an
   * entry was actually retired (so the caller can mark the flush as text-changed).
   */
  retireLive(doc: LiveJournalSlots): boolean {
    const liveId = doc.liveJournalId;
    if (!liveId || !this.liveJournaledIds.has(liveId)) return false;
    this.retiredLiveDraftIds.add(liveId);
    doc.liveJournalId = null;
    doc.liveSeq = -1;
    doc.liveKey = null;
    doc.liveCursor = null;
    return true;
  }

  /**
   * Delete every retired companion entry via the caller's store delete. Entries whose
   * deletion fails stay queued for the next flush; startup grouping tolerates the orphan
   * meanwhile. Call only once the superseding snapshot is durable.
   */
  async deleteRetiredLive(deleteForId: (liveId: string) => Promise<void>): Promise<void> {
    for (const liveId of [...this.retiredLiveDraftIds]) {
      try {
        await deleteForId(liveId);
        this.forgetLive(liveId);
      } catch {
        // Keep the id queued for the next flush.
      }
    }
  }

  /** Forget every slot registry entry (recovery copies have been removed from the store). */
  clearSlots(): void {
    this.journaledIds.clear();
    for (const liveId of [...this.liveJournaledIds]) this.forgetLive(liveId);
    this.retiredLiveDraftIds.clear();
  }
}
