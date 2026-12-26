import { describe, expect, it } from 'vitest';
import { buildCompareSources, chooseSplitDocId, computeCompareView, moveTabStep, reorderTabs, tabsToCloseOthers, tabsToCloseRight } from '../src/tab-ops';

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

  it('picks sensible split pane targets across multi-tab and single-tab workspaces', () => {
    expect(chooseSplitDocId(docs, 'a')).toBe('b');
    expect(chooseSplitDocId(docs, 'd')).toBe('a');
    expect(chooseSplitDocId(docs, 'a', 'c')).toBe('c');
    expect(chooseSplitDocId([{ id: 'solo' }], 'solo')).toBe('solo');
    expect(chooseSplitDocId([], 'none')).toBeNull();
  });
});
