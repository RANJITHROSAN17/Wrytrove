import { describe, expect, it } from 'vitest';
import { planRecoveryReview, type ReviewAction } from '../src/recovery-review';
import type { RecoveryRelation } from '../src/recovery-journal';

const relations: RecoveryRelation[] = ['equal-hash', 'draft-newer', 'disk-newer', 'unsaved'];

describe('recovery review plan', () => {
  it('gives every relation a distinct title', () => {
    const titles = relations.map((r) => planRecoveryReview(r).title);
    expect(new Set(titles).size).toBe(relations.length);
  });

  it('never makes restoring the draft the default when the file changed on disk', () => {
    const plan = planRecoveryReview('disk-newer');
    expect(plan.primary).toBe('compare');
    expect(plan.actions).not.toContain('restore-draft');
  });

  it('offers restore only when the draft is the newer or only copy of the work', () => {
    expect(planRecoveryReview('draft-newer').primary).toBe('restore-draft');
    expect(planRecoveryReview('unsaved').primary).toBe('restore-draft');
    expect(planRecoveryReview('equal-hash').actions).not.toContain('restore-draft');
  });

  it('never silently discards: every plan that could hold unique text offers an export first', () => {
    for (const relation of ['draft-newer', 'disk-newer', 'unsaved'] as const) {
      const actions: ReviewAction[] = [...planRecoveryReview(relation).actions];
      expect(actions).toContain('export-draft');
      if (actions.includes('discard-draft')) expect(actions.indexOf('export-draft')).toBeLessThan(actions.indexOf('discard-draft'));
    }
  });

  it('primary action is always one of the offered actions', () => {
    for (const relation of relations) {
      const plan = planRecoveryReview(relation);
      expect(plan.actions).toContain(plan.primary);
    }
  });
});

import { decideRestore, draftContentEquals, groupRecoveryDrafts, planHeldRestore } from '../src/recovery-review';
import type { DraftInput } from '../src/recovery-journal';

const mkDraft = (over: Partial<DraftInput>): DraftInput => ({
  docId: 'doc-a', pathToken: null, baseHash: null, sequence: 1, timestamp: 1000,
  encoding: 'UTF-8', lineEnding: 'LF', cursor: 0, text: 'text', ...over,
});

describe('groupRecoveryDrafts (Batch 2)', () => {
  it('separates held drafts from companions by manifest association', () => {
    const held = mkDraft({ docId: 'doc-a', sequence: 3, text: 'held' });
    const live = mkDraft({ docId: 'doc-a~live', companionFor: 'doc-a', sequence: 4, text: 'live' });
    const other = mkDraft({ docId: 'doc-b', text: 'other' });
    const { heldByDoc, liveByDoc } = groupRecoveryDrafts([held, live, other]);
    expect(heldByDoc.get('doc-a')?.text).toBe('held');
    expect(liveByDoc.get('doc-a')?.text).toBe('live');
    expect(heldByDoc.get('doc-b')?.text).toBe('other');
    expect(liveByDoc.has('doc-b')).toBe(false);
  });

  it('falls back to the companion id suffix when the association is absent', () => {
    const live = mkDraft({ docId: 'doc-x~live', sequence: 2, text: 'suffix live' });
    const { heldByDoc, liveByDoc } = groupRecoveryDrafts([live]);
    expect(heldByDoc.size).toBe(0);
    expect(liveByDoc.get('doc-x')?.text).toBe('suffix live');
  });

  it('keeps only the newest companion when several claim one tab', () => {
    const older = mkDraft({ docId: 'doc-a~live', companionFor: 'doc-a', sequence: 4, timestamp: 100, text: 'older' });
    const newer = mkDraft({ docId: 'doc-a~live', companionFor: 'doc-a', sequence: 9, timestamp: 90, text: 'newer' });
    expect(groupRecoveryDrafts([older, newer]).liveByDoc.get('doc-a')?.text).toBe('newer');
    expect(groupRecoveryDrafts([newer, older]).liveByDoc.get('doc-a')?.text).toBe('newer');
  });

  it('compares content without the cursor', () => {
    const a = mkDraft({ text: 'same', cursor: 1 });
    const b = mkDraft({ text: 'same', cursor: 9 });
    expect(draftContentEquals(a, b)).toBe(true);
    expect(draftContentEquals(a, mkDraft({ text: 'same', encoding: 'UTF-16 LE' }))).toBe(false);
    expect(draftContentEquals(a, mkDraft({ text: 'diff' }))).toBe(false);
  });
});

describe('planHeldRestore (Batch 2)', () => {
  const relations = ['equal-hash', 'draft-newer', 'disk-newer', 'unsaved', null] as const;

  it('preserves the pre-Batch-2 behaviour when only a held draft exists', () => {
    for (const relation of relations) {
      const expected = relation === 'disk-newer' ? 'review-held' : 'apply-held';
      expect(planHeldRestore({ hasHeld: true, hasLive: false, snapshotHasUnsavedEdits: false, relation })).toBe(expected);
    }
  });

  it('never applies or drops the held draft once live edits exist, whatever the relation', () => {
    for (const relation of relations) {
      expect(planHeldRestore({ hasHeld: true, hasLive: true, snapshotHasUnsavedEdits: false, relation }))
        .toBe('review-held-live');
    }
  });

  it('treats unsaved snapshot edits as live work (pre-companion snapshots)', () => {
    expect(planHeldRestore({ hasHeld: true, hasLive: false, snapshotHasUnsavedEdits: true, relation: 'draft-newer' }))
      .toBe('review-held-live');
    expect(planHeldRestore({ hasHeld: true, hasLive: false, snapshotHasUnsavedEdits: true, relation: null }))
      .toBe('review-held-live');
  });

  it('applies a companion when no held draft exists, and the snapshot when neither does', () => {
    expect(planHeldRestore({ hasHeld: false, hasLive: true, snapshotHasUnsavedEdits: false, relation: null })).toBe('apply-live');
    expect(planHeldRestore({ hasHeld: false, hasLive: false, snapshotHasUnsavedEdits: true, relation: 'disk-newer' })).toBe('snapshot');
  });
});

describe('startup restore decision', () => {
  it('keeps the snapshot when there is no draft or the text is the same', () => {
    expect(decideRestore(false, true, 'draft-newer')).toBe('snapshot');
    expect(decideRestore(true, false, 'draft-newer')).toBe('snapshot');
  });

  it('never applies a draft whose file changed on disk; it goes to review', () => {
    expect(decideRestore(true, true, 'disk-newer')).toBe('review');
    expect(decideRestore(true, true, null)).toBe('draft');
  });

  it('applies the draft when it is newer, unsaved, or identical to the file', () => {
    expect(decideRestore(true, true, 'draft-newer')).toBe('draft');
    expect(decideRestore(true, true, 'unsaved')).toBe('draft');
    expect(decideRestore(true, true, 'equal-hash')).toBe('draft');
  });
});
