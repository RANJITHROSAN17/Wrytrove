import { describe, expect, it } from 'vitest';
import { RecoveryCoordinator, type LiveJournalSlots } from '../src/recovery-coordinator';

const slots = (over: Partial<LiveJournalSlots> = {}): LiveJournalSlots => ({
  liveJournalId: null, liveSeq: -1, liveKey: null, liveCursor: null, ...over,
});

describe('RecoveryCoordinator queue', () => {
  it('runs operations serially in enqueue order even when the first is slow', async () => {
    const coordinator = new RecoveryCoordinator();
    const finished: string[] = [];
    const slow = coordinator.enqueue(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
      finished.push('slow');
      return 1;
    });
    const fast = coordinator.enqueue(async () => {
      finished.push('fast');
      return 2;
    });
    await expect(fast).resolves.toBe(2);
    await expect(slow).resolves.toBe(1);
    expect(finished).toEqual(['slow', 'fast']);
  });

  it('keeps running later operations after one rejects', async () => {
    const coordinator = new RecoveryCoordinator();
    const failing = coordinator.enqueue(async () => { throw new Error('boom'); });
    const after = coordinator.enqueue(async () => 'recovered');
    await expect(failing).rejects.toThrow('boom');
    await expect(after).resolves.toBe('recovered');
  });
});

describe('RecoveryCoordinator live slots', () => {
  it('retires only tracked companion entries and clears the document slots', () => {
    const coordinator = new RecoveryCoordinator();
    const untracked = slots({ liveJournalId: 'ghost~live', liveSeq: 3, liveKey: 'k', liveCursor: 1 });
    expect(coordinator.retireLive(untracked)).toBe(false);
    expect(untracked).toEqual({ liveJournalId: 'ghost~live', liveSeq: 3, liveKey: 'k', liveCursor: 1 });

    coordinator.trackLive('doc-a~live', 'doc-a');
    const doc = slots({ liveJournalId: 'doc-a~live', liveSeq: 3, liveKey: 'k', liveCursor: 1 });
    expect(coordinator.retireLive(doc)).toBe(true);
    expect(doc).toEqual({ liveJournalId: null, liveSeq: -1, liveKey: null, liveCursor: null });
    expect(coordinator.retiredLiveDraftIds.has('doc-a~live')).toBe(true);
    // A second retire is a no-op now that the slots are cleared.
    expect(coordinator.retireLive(doc)).toBe(false);
  });

  it('deletes retired entries and forgets them, keeping failures queued for the next flush', async () => {
    const coordinator = new RecoveryCoordinator();
    coordinator.trackLive('doc-a~live', 'doc-a');
    coordinator.retireLive(slots({ liveJournalId: 'doc-a~live', liveSeq: 1, liveKey: 'k', liveCursor: 0 }));

    let calls = 0;
    await coordinator.deleteRetiredLive(async () => {
      calls += 1;
      if (calls === 1) throw new Error('store busy');
    });
    expect(coordinator.retiredLiveDraftIds.has('doc-a~live')).toBe(true);
    expect(coordinator.liveJournaledIds.has('doc-a~live')).toBe(true);

    await coordinator.deleteRetiredLive(async () => { calls += 1; });
    expect(calls).toBe(2);
    expect(coordinator.retiredLiveDraftIds.size).toBe(0);
    expect(coordinator.liveJournaledIds.has('doc-a~live')).toBe(false);
    expect(coordinator.liveJournalOwners.has('doc-a~live')).toBe(false);
  });

  it('forgetLive and clearSlots drop every registry entry', () => {
    const coordinator = new RecoveryCoordinator();
    coordinator.journaledIds.add('doc-a');
    coordinator.trackLive('doc-a~live', 'doc-a');
    coordinator.trackLive('doc-b~live', 'doc-b');
    coordinator.retiredLiveDraftIds.add('doc-b~live');
    coordinator.forgetLive('doc-b~live');
    expect(coordinator.liveJournalOwners.has('doc-b~live')).toBe(false);
    expect(coordinator.retiredLiveDraftIds.has('doc-b~live')).toBe(false);

    coordinator.clearSlots();
    expect(coordinator.journaledIds.size).toBe(0);
    expect(coordinator.liveJournaledIds.size).toBe(0);
    expect(coordinator.liveJournalOwners.size).toBe(0);
    expect(coordinator.retiredLiveDraftIds.size).toBe(0);
  });
});
