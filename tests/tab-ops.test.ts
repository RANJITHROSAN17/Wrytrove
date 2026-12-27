import { describe, expect, it } from 'vitest';
import {
  DOC_PERSISTENCE_LABELS, buildCompareSources, chooseSplitDocId, computeCompareView, describeDocPersistence,
  moveTabStep, reorderTabs, resolveCommandDocId, resolveCommandPane, tabsToCloseOthers, tabsToCloseRight,
} from '../src/tab-ops';

describe('tab management and compare helpers', () => {
  const docs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];

  it('reorders tabs cleanly across drag targets and keyboard steps', () => {
    expect(reorderTabs(docs, 'c', 0).map((d) => d.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(reorderTabs(docs, 'a', 99).map((d) => d.id)).toEqual(['b', 'c', 'd', 'a']);
    expect(moveTabStep(docs, 'a', -1).map((d) => d.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(moveTabStep(docs, 'b', 1).map((d) => d.id)).toEqual(['a', 'c', 'b', 'd']);
  });

  it('computes close-others and close-to-the-right targets accurately', () => {
    expect(tabsToCloseOthers(docs, 'b').map((d) => d.id)).toEqual(['a', 'c', 'd']);
    expect(tabsToCloseRight(docs, 'b').map((d) => d.id)).toEqual(['c', 'd']);
    expect(tabsToCloseRight(docs, 'd')).toEqual([]);
    expect(tabsToCloseOthers(docs, 'missing')).toEqual([]);
    expect(tabsToCloseOthers([], 'missing')).toEqual([]);
  });

  it('builds compare sources for open tabs and saved baselines and summarizes diffs', () => {
    const sources = buildCompareSources([
      { id: '1', name: 'notes.md', dirty: true, text: 'line 1\nline 2 edited\n', savedText: 'line 1\nline 2\n' },
      { id: '2', name: 'Untitled', dirty: false, text: 'other', savedText: null },
    ]);
    expect(sources.map((s) => s.key)).toEqual(['tab:1', 'saved:1', 'tab:2']);
    expect(computeCompareView('same\nline', 'same\r\nline').identical).toBe(true);
    const compared = computeCompareView(sources[1].text, sources[0].text);
    expect(compared.identical).toBe(false);
    expect(compared.summary).toEqual({ addedLines: 1, removedLines: 1, unchangedLines: 1 });
  });

  it('resolves the command pane from live focus, falling back to the last typing pane', () => {
    const base = { splitOpen: true, primaryHasFocus: false, splitHasFocus: false, lastPane: 'primary' as const };
    expect(resolveCommandPane({ ...base, splitHasFocus: true })).toBe('secondary');
    expect(resolveCommandPane({ ...base, splitHasFocus: true, primaryHasFocus: true, lastPane: 'primary' })).toBe('secondary');
    expect(resolveCommandPane({ ...base, primaryHasFocus: true, lastPane: 'secondary' })).toBe('primary');
    // Toolbar click: neither editor holds focus, so the last typing pane wins.
    expect(resolveCommandPane({ ...base, lastPane: 'secondary' })).toBe('secondary');
    expect(resolveCommandPane(base)).toBe('primary');
    // A closed split can never be the target, even if it was focused last.
    expect(resolveCommandPane({ ...base, splitOpen: false, lastPane: 'secondary' })).toBe('primary');
    expect(resolveCommandPane({ ...base, splitOpen: false, splitHasFocus: true, lastPane: 'secondary' })).toBe('primary');
  });

  it('resolves the command document for a pane, falling back to the active tab', () => {
    expect(resolveCommandDocId(docs, 'a', 'c', 'secondary')).toBe('c');
    expect(resolveCommandDocId(docs, 'a', 'c', 'primary')).toBe('a');
    expect(resolveCommandDocId(docs, 'a', 'missing', 'secondary')).toBe('a');
    expect(resolveCommandDocId(docs, 'a', null, 'secondary')).toBe('a');
  });

  it('describes how each tab persistence state protects unsaved work', () => {
    const base = { dirty: true, recoveryEnabled: true, recoveryBlocked: false, recoveryFailed: false, journaled: true };
    expect(describeDocPersistence({ ...base, dirty: false })).toBe('saved');
    expect(describeDocPersistence(base)).toBe('held-in-recovery');
    expect(describeDocPersistence({ ...base, journaled: false })).toBe('unsaved');
    expect(describeDocPersistence({ ...base, recoveryEnabled: false })).toBe('unsaved');
    expect(describeDocPersistence({ ...base, recoveryBlocked: true })).toBe('recovery-unavailable');
    expect(describeDocPersistence({ ...base, recoveryFailed: true, journaled: false })).toBe('recovery-unavailable');
    // A clean tab is saved even when recovery itself is unavailable.
    expect(describeDocPersistence({ ...base, dirty: false, recoveryEnabled: false, recoveryFailed: true })).toBe('saved');
    for (const label of Object.values(DOC_PERSISTENCE_LABELS)) expect(label.length).toBeGreaterThan(0);
    expect(DOC_PERSISTENCE_LABELS['held-in-recovery']).toMatch(/recovery/);
  });

  it('picks sensible split pane targets across multi-tab and single-tab workspaces', () => {
    expect(chooseSplitDocId(docs, 'a')).toBe('b');
    expect(chooseSplitDocId(docs, 'd')).toBe('a');
    expect(chooseSplitDocId(docs, 'a', 'c')).toBe('c');
    expect(chooseSplitDocId([{ id: 'solo' }], 'solo')).toBe('solo');
    expect(chooseSplitDocId([], 'none')).toBeNull();
  });
});
