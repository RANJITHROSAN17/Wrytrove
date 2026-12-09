import { describe, expect, it } from 'vitest';
import {
  executeNoteMoveTransaction,
  planNoteMove,
  planNoteMoveTransaction,
  type NoteFileSnapshot,
  type NoteTransactionFs,
} from '../src/note-transaction';

function makeMockFs(initial: NoteFileSnapshot[]) {
  const store = new Map<string, { content: string; sha256: string }>();
  for (const f of initial) {
    if (f.readable !== false) {
      store.set(f.path, { content: f.content, sha256: f.sha256 });
    }
  }
  let indexRebuilt = 0;

  const fs: NoteTransactionFs = {
    async readHash(path) {
      return store.get(path)?.sha256 ?? null;
    },
    async readContent(path) {
      return store.get(path)?.content ?? null;
    },
    async stageWrite(path, content, expectedHash) {
      const current = store.get(path)?.sha256 ?? null;
      if (current !== expectedHash) {
        throw new Error(`Hash mismatch for ${path}`);
      }
      store.set(path, { content, sha256: `hash:${content.length}:${path}` });
    },
    async removeFile(path, expectedHash) {
      const current = store.get(path)?.sha256 ?? null;
      if (current !== expectedHash) {
        throw new Error(`Hash mismatch on remove for ${path}`);
      }
      store.delete(path);
    },
    async rebuildIndex() {
      indexRebuilt += 1;
    },
  };

  return { fs, store, getIndexRebuilt: () => indexRebuilt };
}

describe('note rename/move transaction planner and executor', () => {
  it('previews affected links, ambiguous links, and skipped files', () => {
    const files: NoteFileSnapshot[] = [
      { path: 'notes/alpha.md', content: '# Alpha', sha256: 'h-alpha' },
      { path: 'archive/alpha.md', content: '# Old Alpha', sha256: 'h-alpha-2' },
      { path: 'notes/index.md', content: 'See [[alpha]] and [[notes/alpha|Alpha Note]].', sha256: 'h-index' },
      { path: 'notes/binary.bin', content: '', sha256: 'h-bin', readable: false, skipReason: 'binary' },
    ];

    const plan = planNoteMoveTransaction({
      oldPath: 'notes/alpha.md',
      newPath: 'notes/alpha-renamed.md',
      files,
    });

    expect(plan.affectedLinks).toHaveLength(2);
    expect(plan.ambiguousLinks).toHaveLength(1);
    expect(plan.ambiguousLinks[0].originalLink).toBe('[[alpha]]');
    expect(plan.ambiguousLinks[0].accepted).toBe(false);
    expect(plan.affectedLinks[1].ambiguous).toBe(false);
    expect(plan.affectedLinks[1].accepted).toBe(true);
    expect(plan.skippedFiles).toEqual([{ path: 'notes/binary.bin', reason: 'binary' }]);
  });

  it('commits move, repairs accepted links, removes old path, and rebuilds index', async () => {
    const files: NoteFileSnapshot[] = [
      { path: 'notes/alpha.md', content: '# Alpha', sha256: 'h-alpha' },
      { path: 'notes/index.md', content: 'See [[alpha#intro|Intro]].', sha256: 'h-index' },
    ];
    const { fs, store, getIndexRebuilt } = makeMockFs(files);

    const plan = planNoteMoveTransaction({
      oldPath: 'notes/alpha.md',
      newPath: 'notes/beta.md',
      files,
    });

    const result = await executeNoteMoveTransaction(plan, fs);
    expect(result.status).toBe('committed');
    expect(store.has('notes/alpha.md')).toBe(false);
    expect(store.get('notes/beta.md')?.content).toBe('# Alpha');
    expect(store.get('notes/index.md')?.content).toBe('See [[beta#intro|Intro]].');
    expect(getIndexRebuilt()).toBe(1);
  });

  it('aborts cleanly on external hash conflict without mutating files', async () => {
    const files: NoteFileSnapshot[] = [
      { path: 'notes/alpha.md', content: '# Alpha', sha256: 'h-alpha' },
      { path: 'notes/index.md', content: 'See [[alpha]].', sha256: 'h-index' },
    ];
    const { fs, store, getIndexRebuilt } = makeMockFs(files);

    const plan = planNoteMoveTransaction({
      oldPath: 'notes/alpha.md',
      newPath: 'notes/beta.md',
      files,
    });

    // Simulate external modification to index.md
    store.set('notes/index.md', { content: 'Modified externally', sha256: 'h-index-modified' });

    const result = await executeNoteMoveTransaction(plan, fs);
    expect(result.status).toBe('aborted');
    expect(result.manualCopyPath).toBe('notes/alpha.md');
    expect(store.has('notes/alpha.md')).toBe(true);
    expect(store.has('notes/beta.md')).toBe(false);
    expect(getIndexRebuilt()).toBe(0);
  });

  it('updates only manually checked lines when duplicate wikilinks appear in one note and reports partial if remove fails', async () => {
    const files: NoteFileSnapshot[] = [
      { path: 'notes/alpha.md', content: '# Alpha', sha256: 'h-alpha' },
      { path: 'archive/alpha.md', content: '# Old Alpha', sha256: 'h-old' },
      { path: 'notes/ref.md', content: 'First [[alpha]]\nSecond line\nThird [[alpha]]', sha256: 'h-ref' },
    ];
    const plan = planNoteMove({ oldPath: 'notes/alpha.md', newPath: 'notes/gamma.md', files });
    expect(plan.affectedLinks).toHaveLength(2);
    expect(plan.affectedLinks[0].accepted).toBe(false);
    expect(plan.affectedLinks[1].accepted).toBe(false);
    // Accept only the third-line link explicitly.
    plan.affectedLinks[1].accepted = true;

    const { fs, store, getIndexRebuilt } = makeMockFs(files);
    const partialFs: NoteTransactionFs = {
      ...fs,
      async removeFile() { throw new Error('Delete unsupported'); },
    };
    const result = await executeNoteMoveTransaction(plan, partialFs);
    expect(result.status).toBe('partial');
    expect(result.manualCopyPath).toBe('notes/alpha.md');
    expect(store.get('notes/gamma.md')?.content).toBe('# Alpha');
    expect(store.get('notes/ref.md')?.content).toBe('First [[alpha]]\nSecond line\nThird [[gamma]]');
    expect(getIndexRebuilt()).toBe(0);
  });
});

describe('note move repairs every link spelling', () => {
  const files: NoteFileSnapshot[] = [
    { path: 'notes/alpha.md', content: '# Alpha', sha256: 'h-alpha' },
    {
      path: 'notes/index.md',
      content: [
        'wiki [[alpha]] and [[alpha#intro|Intro]]',
        'inline [Alpha](./alpha.md) and [Alpha](alpha.md "title")',
        'root [Alpha](/notes/alpha.md)',
        'note link [Alpha](note:alpha)',
        'ref [Alpha][a]',
        '',
        '[a]: alpha.md',
        'unrelated [other](beta.md) and http://x/alpha.md',
      ].join('\n'),
      sha256: 'h-index',
    },
  ];

  it('plans wiki, relative, root, note: and reference links but not unrelated or remote ones', () => {
    const plan = planNoteMove({ oldPath: 'notes/alpha.md', newPath: 'archive/gamma.md', files });
    const originals = plan.affectedLinks.map((e) => e.originalLink);
    expect(originals).toContain('[[alpha]]');
    expect(originals).toContain('[[alpha#intro|Intro]]');
    expect(originals).toContain('[Alpha](./alpha.md)');
    expect(originals).toContain('[Alpha](alpha.md "title")');
    expect(originals).toContain('[Alpha](/notes/alpha.md)');
    expect(originals).toContain('[Alpha](note:alpha)');
    expect(plan.affectedLinks.some((e) => e.originalLink.includes('beta.md'))).toBe(false);
    expect(plan.affectedLinks.some((e) => e.originalLink.includes('http://'))).toBe(false);

    const byOriginal = new Map(plan.affectedLinks.map((e) => [e.originalLink, e.proposedLink]));
    expect(byOriginal.get('[[alpha]]')).toBe('[[gamma]]');
    expect(byOriginal.get('[[alpha#intro|Intro]]')).toBe('[[gamma#intro|Intro]]');
    expect(byOriginal.get('[Alpha](./alpha.md)')).toBe('[Alpha](../archive/gamma.md)');
    expect(byOriginal.get('[Alpha](alpha.md "title")')).toBe('[Alpha](../archive/gamma.md "title")');
    expect(byOriginal.get('[Alpha](/notes/alpha.md)')).toBe('[Alpha](/archive/gamma.md)');
  });

  it('rewrites each reviewed occurrence in place, keeping every other link byte intact', async () => {
    const { fs, store } = makeMockFs(files);
    const plan = planNoteMove({ oldPath: 'notes/alpha.md', newPath: 'archive/gamma.md', files });
    const result = await executeNoteMoveTransaction(plan, fs);
    expect(result.status).toBe('committed');
    const text = store.get('notes/index.md')?.content ?? '';
    expect(text).toContain('wiki [[gamma]] and [[gamma#intro|Intro]]');
    expect(text).toContain('inline [Alpha](../archive/gamma.md) and [Alpha](../archive/gamma.md "title")');
    expect(text).toContain('root [Alpha](/archive/gamma.md)');
    expect(text).toContain('note link [Alpha](note:archive/gamma)');
    expect(text).toContain('unrelated [other](beta.md) and http://x/alpha.md');
  });

  it('aborts instead of guessing when a reviewed line changed at commit time', async () => {
    const { fs, store } = makeMockFs(files);
    const plan = planNoteMove({ oldPath: 'notes/alpha.md', newPath: 'archive/gamma.md', files });
    const text = store.get('notes/index.md')!.content;
    // Same hash but different body: the pre-flight hash gate cannot see this, the offset check must.
    store.set('notes/index.md', { content: text.replace('wiki [[alpha]]', 'wiki [[alpha ]]'), sha256: 'h-index' });
    const result = await executeNoteMoveTransaction(plan, fs);
    expect(result.status).toBe('partial');
    expect(result.reason).toContain('moved while committing');
    // The moved copy exists, but no half-repaired text was written over the original.
    expect(store.get('notes/index.md')?.content).toContain('[[alpha ]]');
  });
});

describe('reference definitions are repaired too', () => {
  it('rewrites a link reference definition target', async () => {
    const files: NoteFileSnapshot[] = [
      { path: 'notes/alpha.md', content: '# Alpha', sha256: 'h-alpha' },
      { path: 'notes/ref.md', content: 'See [Alpha][a] and [Alpha].\n\n[a]: alpha.md\n[alpha]: ./alpha.md\n', sha256: 'h-ref' },
    ];
    const { fs, store } = makeMockFs(files);
    const plan = planNoteMove({ oldPath: 'notes/alpha.md', newPath: 'notes/beta.md', files });
    const result = await executeNoteMoveTransaction(plan, fs);
    expect(result.status).toBe('committed');
    expect(store.get('notes/ref.md')?.content).toBe('See [Alpha][a] and [Alpha].\n\n[a]: beta.md\n[alpha]: ./beta.md\n');
  });
});
