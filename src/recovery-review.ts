// AUD-03/AUD-02 follow-up: the startup review plan for a recovered draft. Pure: it maps the
// relation computed by classifyDraft to user-facing copy and the allowed actions. The dialog
// that shows it lives in the UI layer. Invariants: a file that changed on disk is never
// replaced automatically, and no draft is discarded without an explicit action.
import { liveBaseDocId, type DraftInput, type RecoveryRelation } from './recovery-journal';

export type ReviewAction = 'restore-draft' | 'keep-disk' | 'compare' | 'export-draft' | 'discard-draft';

export interface ReviewPlan {
  relation: RecoveryRelation;
  title: string;
  message: string;
  /** The default, focused action. Never 'restore-draft' when the file changed on disk. */
  primary: ReviewAction;
  /** Every action offered, in display order. */
  actions: readonly ReviewAction[];
}

export function planRecoveryReview(relation: RecoveryRelation): ReviewPlan {
  switch (relation) {
    case 'equal-hash':
      return {
        relation,
        title: 'Draft matches the file',
        message: 'The recovered text is identical to the file on disk. Nothing needs restoring.',
        primary: 'keep-disk',
        actions: ['keep-disk', 'discard-draft'],
      };
    case 'draft-newer':
      return {
        relation,
        title: 'Recovered draft is newer',
        message: 'The file has not changed since this draft was made. Restoring keeps your unsaved work.',
        primary: 'restore-draft',
        actions: ['restore-draft', 'export-draft', 'discard-draft'],
      };
    case 'disk-newer':
      return {
        relation,
        title: 'File changed after this draft',
        message: 'The file on disk was changed by another app or after this draft. Compare the two before choosing; nothing is replaced automatically.',
        primary: 'compare',
        actions: ['compare', 'keep-disk', 'export-draft'],
      };
    case 'unsaved':
      return {
        relation,
        title: 'Unsaved new document',
        message: 'This document was never saved to a file. Restore it, export a copy, or discard it.',
        primary: 'restore-draft',
        actions: ['restore-draft', 'export-draft', 'discard-draft'],
      };
  }
}

/**
 * Batch 2: split one session's recovered drafts into held drafts (keyed by their tab id) and
 * live-edits companions (keyed by the tab they belong to). The manifest association
 * (`companionFor`) wins; the companion id suffix is the fallback for entries whose manifest
 * association is absent. When several companions claim one tab, the highest sequence wins,
 * matching the journal reader's newest-per-id rule.
 */
export interface GroupedRecoveryDrafts {
  heldByDoc: Map<string, DraftInput>;
  liveByDoc: Map<string, DraftInput>;
}

export function groupRecoveryDrafts(drafts: readonly DraftInput[]): GroupedRecoveryDrafts {
  const heldByDoc = new Map<string, DraftInput>();
  const liveByDoc = new Map<string, DraftInput>();
  const keepNewest = (map: Map<string, DraftInput>, key: string, draft: DraftInput): void => {
    const existing = map.get(key);
    if (!existing || draft.sequence > existing.sequence
      || (draft.sequence === existing.sequence && draft.timestamp >= existing.timestamp)) map.set(key, draft);
  };
  for (const draft of drafts) {
    const base = draft.companionFor ?? liveBaseDocId(draft.docId);
    if (base && base !== draft.docId) keepNewest(liveByDoc, base, draft);
    else keepNewest(heldByDoc, draft.docId, draft);
  }
  return { heldByDoc, liveByDoc };
}

/** True when two drafts carry identical text in identical format (cursor excluded on purpose). */
export function draftContentEquals(
  a: Pick<DraftInput, 'text' | 'encoding' | 'lineEnding'>,
  b: Pick<DraftInput, 'text' | 'encoding' | 'lineEnding'>,
): boolean {
  return a.text === b.text && a.encoding === b.encoding && a.lineEnding === b.lineEnding;
}

export type HeldRestoreDecision = 'snapshot' | 'apply-held' | 'apply-live' | 'review-held' | 'review-held-live';

export interface HeldRestoreInput {
  hasHeld: boolean;
  hasLive: boolean;
  /**
   * The snapshot text itself carries unsaved edits (written before live companions existed, or
   * by a flush whose snapshot landed but whose companion entry did not). Those edits were typed
   * after the held draft was set aside, so they count as live work.
   */
  snapshotHasUnsavedEdits: boolean;
  relation: RecoveryRelation | null;
}

/**
 * Batch 2 startup decision when a tab may have both a held draft and newer live edits.
 * Invariants: live edits are the newest editor work and are never replaced by the held draft;
 * a held draft is never applied automatically once live work exists; with no live work the
 * pre-Batch-2 behaviour is preserved exactly (apply unless the file changed on disk).
 */
export function planHeldRestore(input: HeldRestoreInput): HeldRestoreDecision {
  if (!input.hasHeld) return input.hasLive ? 'apply-live' : 'snapshot';
  if (input.hasLive || input.snapshotHasUnsavedEdits) return 'review-held-live';
  if (input.relation === 'disk-newer') return 'review-held';
  return 'apply-held';
}

export type RestoreDecision = 'snapshot' | 'draft' | 'review';

/**
 * Startup decision for one saved tab. 'review' means the draft must not replace the text: the
 * file changed on disk after the draft was made, so the snapshot stays visible and the draft is
 * kept until the user resolves it.
 */
export function decideRestore(hasDraft: boolean, draftTextDiffers: boolean, relation: RecoveryRelation | null): RestoreDecision {
  if (!hasDraft || !draftTextDiffers) return 'snapshot';
  if (relation === 'disk-newer') return 'review';
  return 'draft';
}
