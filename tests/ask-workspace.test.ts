import { describe, expect, it } from 'vitest';
import { ASK_MAX_DOCUMENT_BYTES, parseAndVerifyCitations } from '../src/ask-document';
import { ASK_WORKSPACE_MAX_NOTES, retrieveWorkspacePassages } from '../src/ask-workspace';

describe('workspace Q&A retrieval', () => {
  it('retrieves relevant passages across multiple notes and maps chunk IDs to file metadata', async () => {
    const res = await retrieveWorkspacePassages([
      {
        rootName: 'vault',
        relative: 'notes/shipping.md',
        name: 'shipping.md',
        text: '# Release Notes\n\nSigning uses RFC 3161 timestamps.\nAlways keep SHA256SUMS attached.\n',
      },
      {
        rootName: 'vault',
        relative: 'notes/grocery.md',
        name: 'grocery.md',
        text: '# Errands\n\nBuy apples and coffee beans.\n',
      },
      {
        rootName: 'vault',
        relative: 'notes/empty.md',
        name: 'empty.md',
        text: '   \n',
      },
    ], 'How does signing timestamping work?');

    expect(res.searchedNotes).toBe(2);
    expect(res.passages.length).toBeGreaterThanOrEqual(1);
    const first = res.passages[0];
    expect(first.chunkId).toBe('chunk-1');
    const meta = res.metadata.get('chunk-1');
    expect(meta?.relative).toBe('notes/shipping.md');
    expect(res.filesIncluded).toEqual(['vault/notes/shipping.md']);

    const verified = parseAndVerifyCitations(
      'Signing uses RFC 3161 timestamps [chunk-1:L1-L4]. Also check [chunk-99].',
      res.passages,
    );
    expect(verified.outcome).toBe('answered');
    expect(verified.citations[0].verified).toBe(true);
    expect(verified.citations[1].status).toBe('citation unavailable');
  });

  it('bounds scanned note count and skips oversized notes cleanly', async () => {
    const notes = [
      {
        rootName: 'root',
        relative: 'huge.md',
        name: 'huge.md',
        text: 'x'.repeat(ASK_MAX_DOCUMENT_BYTES + 32),
      },
      ...Array.from({ length: ASK_WORKSPACE_MAX_NOTES + 5 }, (_, i) => ({
        rootName: 'root',
        relative: `n-${String(i).padStart(3, '0')}.md`,
        name: `n-${i}.md`,
        text: `Note ${i} mentions deployment checklist item ${i}.`,
      })),
    ];

    const res = await retrieveWorkspacePassages(notes, 'deployment checklist');
    expect(res.searchedNotes).toBe(ASK_WORKSPACE_MAX_NOTES);
    expect(res.skippedNotes).toBe(6);
    expect(res.truncated).toBe(true);
    expect(res.passages.length).toBeLessThanOrEqual(8);
  });
});
