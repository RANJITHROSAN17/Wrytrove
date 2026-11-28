import { describe, expect, it } from 'vitest';
import { sha256 } from '../src/encoding';
import { applyWorkspaceReplacePlan, planWorkspaceReplace } from '../src/workspace-replace';
import { type OpenSearchDocument, type WorkspaceDirectory, type WorkspaceFile } from '../src/workspace';

type MockHandle = { kind: 'file' | 'directory'; name: string; [key: string]: unknown };
function file(name: string, text: string | Uint8Array): MockHandle {
  const content = typeof text === 'string' ? new TextEncoder().encode(text) : text;
  return { kind: 'file', name, getFile: async () => new File([new Uint8Array(content)], name) };
}
function dir(name: string, entries: MockHandle[]): MockHandle {
  return { kind: 'directory', name, values: async function* () { for (const entry of entries) yield entry; } };
}
function root(name: string, entries: MockHandle[]): WorkspaceDirectory {
  return { kind: 'browser', type: 'directory', name, relative: '', handle: dir(name, entries) } as unknown as WorkspaceDirectory;
}

describe('reviewable workspace replace', () => {
  it('plans diffs across open tabs and saved files while never mutating disk or dirty tabs', async () => {
    const folder = root('project', [
      file('clean.ts', 'const foo = 1;\r\nconst foo2 = foo;\r\n'),
      file('dirty.ts', 'const foo = "old on disk";\n'),
    ]);
    const openDocs: OpenSearchDocument[] = [
      { id: 'doc-dirty', name: 'dirty.ts', displayPath: 'project/dirty.ts', path: null, dirty: true, revision: 3, text: 'const foo = "unsaved";\n' },
      { id: 'doc-untitled', name: 'Untitled', displayPath: 'Untitled', path: null, dirty: true, revision: 1, text: 'foo in unsaved tab\n' },
    ];
    const plan = await planWorkspaceReplace({
      query: '\\bfoo\\b',
      replacement: 'bar',
      caseSensitive: true,
      regex: true,
      extensions: '',
      scope: 'both',
      roots: [folder],
      openDocs,
      openTabStateForFile: (entry: WorkspaceFile) => entry.name === 'dirty.ts' ? 'dirty' : 'none',
    });

    expect(plan.items.map((item) => `${item.kind}:${item.label}`)).toEqual([
      'open:project/dirty.ts',
      'open:Untitled',
      'file:clean.ts',
    ]);
    expect(plan.totalReplacements).toBe(4);
    expect(plan.skippedIssues.join(' ')).toContain('dirty.ts: open tab has unsaved edits');
    const diskItem = plan.items.find((item) => item.kind === 'file')!;
    expect(diskItem.lineEnding).toBe('CRLF');
    // decodeFile normalizes buffer text to LF while encodeFile restores CRLF on write.
    expect(diskItem.nextText).toBe('const bar = 1;\nconst foo2 = bar;\n');
    expect(diskItem.expectedHash).toBe(await sha256(new TextEncoder().encode('const foo = 1;\r\nconst foo2 = foo;\r\n')));
    expect(diskItem.diffSummary).toEqual({ addedLines: 2, removedLines: 2, unchangedLines: 0 });
  });

  it('applies only checked entries, preserves CRLF/encoding, and surfaces partial failures', async () => {
    const folder = root('project', [
      file('a.txt', 'alpha one\r\n'),
      file('b.txt', 'alpha two\n'),
    ]);
    const plan = await planWorkspaceReplace({
      query: 'alpha',
      replacement: 'omega',
      caseSensitive: false,
      regex: false,
      extensions: '.txt',
      scope: 'both',
      roots: [folder],
      openDocs: [
        { id: 'tab-1', name: 'draft.txt', displayPath: 'draft.txt', path: null, dirty: true, revision: 2, text: 'alpha three\n' },
      ],
    });

    const selected = new Set(plan.items.filter((item) => item.label !== 'b.txt').map((item) => item.key));
    const appliedOpen: string[] = [];
    const writtenFiles: Record<string, string> = {};
    const outcome = await applyWorkspaceReplacePlan(plan, selected, {
      applyOpenReplace(docId, expectedRevision, nextText) {
        expect(expectedRevision).toBe(2);
        appliedOpen.push(`${docId}:${nextText}`);
      },
      async writeDiskReplace(item, encodedBytes) {
        writtenFiles[item.label] = new TextDecoder().decode(encodedBytes);
      },
    });

    expect(outcome).toEqual({ appliedFiles: 2, appliedReplacements: 2, wroteDiskFiles: true, failed: [] });
    expect(appliedOpen).toEqual(['tab-1:omega three\n']);
    expect(writtenFiles).toEqual({ 'a.txt': 'omega one\r\n' });

    const failingOutcome = await applyWorkspaceReplacePlan(plan, new Set(plan.items.map((item) => item.key)), {
      applyOpenReplace() { throw new Error('Tab edited concurrently'); },
      async writeDiskReplace() { throw new Error('File changed on disk'); },
    });
    expect(failingOutcome.appliedFiles).toBe(0);
    expect(failingOutcome.failed).toHaveLength(3);
    expect(failingOutcome.failed[0]).toContain('Tab edited concurrently');
  });

  it('keeps browser keys distinct across same-named workspace roots', async () => {
    const first = root('docs', [file('note.md', 'hello\n')]);
    const second = root('docs', [file('note.md', 'hello\n')]);
    const plan = await planWorkspaceReplace({
      query: 'hello',
      replacement: 'hi',
      caseSensitive: true,
      regex: false,
      extensions: '',
      scope: 'files',
      roots: [first, second],
      openDocs: [],
    });
    expect(plan.items).toHaveLength(2);
    expect(new Set(plan.items.map((item) => item.key)).size).toBe(2);
  });
});
