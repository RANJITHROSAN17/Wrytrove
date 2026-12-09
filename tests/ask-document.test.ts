import { describe, expect, it } from 'vitest';
import { buildAskDocumentRequest } from '../src/ai';
import {
  buildAskScopePreview,
  chunkDocument,
  parseAndVerifyCitations,
  retrievePassages,
  runAskDocumentEvaluation,
  type DocumentChunk,
  type AskEvalFixture,
} from '../src/ask-document';
import { previewAiPayload } from '../src/ai-provider';

describe('ask-document capability and chunking', () => {
  it('registers ask-document capability on ollama and arena providers', () => {
    const ollamaPreview = previewAiPayload({
      provider: 'ollama',
      capability: 'ask-document',
      body: { model: 'llama3.2' },
      sourceRevision: 1,
      sourceCodeUnits: 120,
      instructionCodeUnits: 25,
    });
    expect(ollamaPreview.capability).toBe('ask-document');
    expect(ollamaPreview.route).toBe('unknown');

    const arenaPreview = previewAiPayload({
      provider: 'arena',
      capability: 'ask-document',
      body: { model: 'gpt-4o-mini' },
      sourceRevision: 1,
      sourceCodeUnits: 120,
      instructionCodeUnits: 25,
    });
    expect(arenaPreview.capability).toBe('ask-document');
    expect(arenaPreview.route).toBe('cloud');
  });

  it('chunks documents by line boundaries with overlap, byte ranges, and SHA-256', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}: alpha beta`);
    const doc = lines.join('\n');
    const chunks = await chunkDocument(doc, {
      sourceId: 'doc-1',
      sourceRevision: 3,
      linesPerChunk: 15,
      overlapLines: 3,
    });

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0].lineStart).toBe(1);
    expect(chunks[0].lineEnd).toBe(15);
    expect(chunks[1].lineStart).toBe(13); // 15 - 3 + 1
    expect(chunks[0].byteStart).toBe(0);
    expect(chunks[0].sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it('fails closed on oversized documents', async () => {
    const big = 'a'.repeat(1024);
    await expect(
      chunkDocument(big, { sourceId: 'big-doc', maxBytes: 512 }),
    ).rejects.toThrow(/exceeds maximum ask-document size/u);
  });
});

describe('workspace passage retrieval and pre-send scope preview', () => {
  it('retrieves relevant passages and returns empty for no-result queries', async () => {
    const doc = [
      '# Architecture',
      'Wrytrove uses a capability-based AI provider registry.',
      '',
      '# Recovery',
      'Drafts are stored in an append-only IndexedDB journal.',
    ].join('\n');

    const chunks = await chunkDocument(doc, { sourceId: 'note-1', linesPerChunk: 2, overlapLines: 0 });
    const hits = retrievePassages(chunks, 'IndexedDB journal');
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].chunk.text).toContain('IndexedDB journal');

    const empty = retrievePassages(chunks, 'zzzznonexistentterm');
    expect(empty).toEqual([]);
  });

  it('builds a pre-send scope preview with cloud confirmation and no raw file paths', async () => {
    const chunks = await chunkDocument('Alpha line\nBeta line', { sourceId: 'doc-opaque-1', sourceRevision: 2 });
    const preview = buildAskScopePreview({
      provider: 'arena',
      model: 'claude-3-5-sonnet',
      question: 'What is on line 1?',
      passages: chunks,
      sourceRevision: 2,
    });

    expect(preview.requiresExplicitConfirmation).toBe(true);
    expect(preview.destination).toBe('https://api.arena.ai/v1/chat/completions');
    expect(preview.warning).toContain('Arena');
    expect(preview.passages[0].sha256).toBe(chunks[0].sha256);
    expect(preview.passages[0].lineStart).toBe(1);
  });
});

describe('citation verification and 30-fixture synthetic evaluation', () => {
  it('verifies valid citations and marks fabricated citations unavailable', async () => {
    const chunks = await chunkDocument('Line 1\nLine 2\nLine 3', { sourceId: 'doc-1', linesPerChunk: 3, overlapLines: 0 });
    const result = parseAndVerifyCitations(
      'The answer is on line 2 [chunk-1:L1-L2], not in [chunk-99].',
      chunks,
    );

    expect(result.outcome).toBe('answered');
    expect(result.citations).toHaveLength(2);
    expect(result.citations[0].verified).toBe(true);
    expect(result.citations[0].sha256).toBe(chunks[0].sha256);
    expect(result.citations[1].verified).toBe(false);
    expect(result.citations[1].status).toBe('citation unavailable');
    expect(result.unverifiableCount).toBe(1);
  });

  it('treats "not found in the sent scope" as a first-class not-found outcome', async () => {
    const chunks = await chunkDocument('Only about markdown.', { sourceId: 'doc-1' });
    const result = parseAndVerifyCitations('Not found in the sent scope.', chunks);
    expect(result.outcome).toBe('not-found');
    expect(result.unverifiableCount).toBe(0);
  });

  it('passes a 30-fixture synthetic evaluation for citation precision and not-found behavior', async () => {
    const fixtures: AskEvalFixture[] = Array.from({ length: 30 }, (_, idx) => {
      const isNotFound = idx % 5 === 0;
      const isFabricated = idx % 7 === 0 && !isNotFound;
      if (isNotFound) {
        return {
          id: `fx-${idx + 1}`,
          document: `Fixture ${idx + 1} discusses local encryption and key rotation.`,
          question: 'What is the weather in Tokyo?',
          modelResponse: 'Not found in the sent scope.',
          expectedOutcome: 'not-found',
          expectedVerifiedCount: 0,
          expectedUnverifiableCount: 0,
        };
      }
      if (isFabricated) {
        return {
          id: `fx-${idx + 1}`,
          document: `Fixture ${idx + 1} discusses local encryption and key rotation.`,
          question: 'What does it discuss?',
          modelResponse: 'It discusses local encryption [chunk-1] and magic [chunk-42].',
          expectedOutcome: 'answered',
          expectedVerifiedCount: 1,
          expectedUnverifiableCount: 1,
        };
      }
      return {
        id: `fx-${idx + 1}`,
        document: `Fixture ${idx + 1} discusses local encryption and key rotation.`,
        question: 'What does it discuss?',
        modelResponse: 'It discusses local encryption and key rotation [chunk-1].',
        expectedOutcome: 'answered',
        expectedVerifiedCount: 1,
        expectedUnverifiableCount: 0,
      };
    });

    const report = await runAskDocumentEvaluation(fixtures);
    expect(report.total).toBe(30);
    expect(report.passed).toBe(30);
    expect(report.notFoundAccuracy).toBe(1);
    expect(report.citationPrecision).toBeGreaterThan(0.8);
  });

  it('builds a bounded Ollama ask-document payload with chunk span headers', async () => {
    const chunks = await chunkDocument('Line 1: hello\nLine 2: world', { sourceId: 'doc-opaque', sourceRevision: 1 });
    const req = buildAskDocumentRequest({
      model: 'llama3.2',
      question: 'What is on line 2?',
      passages: chunks,
    });
    expect(req.model).toBe('llama3.2');
    expect(req.stream).toBe(false);
    expect(req.prompt).toContain('[chunk-1:L1-L2]');
    expect(req.system).toContain('Not found in the sent scope.');
    expect(() => buildAskDocumentRequest({ model: 'llama3.2', question: '   ', passages: chunks })).toThrow(/question/u);
    expect(() => buildAskDocumentRequest({ model: 'bad model name!', question: 'hi', passages: chunks })).toThrow(/model/u);
  });
});

describe('multilingual retrieval and flexible citations', () => {
  const doc = [
    '# திட்டம்', 'முதல் பத்தி: தமிழ் மொழியில் எழுதப்பட்ட குறிப்புகள் இங்கே உள்ளன.',
    '# مشروع', 'الفقرة الثانية تتحدث عن المشروع العربي والملاحظات المهمة.',
    '# 計画', '三番目の段落は日本語の計画について書かれています。',
    '# English', 'The fourth paragraph talks about the release checklist.',
  ].join('\n');

  it('retrieves the matching passage for Tamil, Arabic and Japanese questions', async () => {
    const chunks = await chunkDocument(doc, { sourceId: 'multi', linesPerChunk: 2, overlapLines: 0 });
    for (const [question, expected] of [
      ['தமிழ் மொழி எங்கே?', 'தமிழ்'],
      ['أين المشروع العربي والملاحظات؟', 'العربي'],
      ['日本語の計画は?', '日本語'],
    ] as const) {
      const top = retrievePassages(chunks, question, 1)[0];
      expect(top, question).toBeDefined();
      expect(top.chunk.text).toContain(expected);
    }
  });

  it('verifies the citation spellings models actually emit', () => {
    const chunks: DocumentChunk[] = [
      { chunkId: 'chunk-1', sourceId: 's', sourceRevision: null, lineStart: 1, lineEnd: 10, byteStart: 0, byteEnd: 10, sha256: 'a', text: 'one' },
      { chunkId: 'chunk-2', sourceId: 's', sourceRevision: null, lineStart: 11, lineEnd: 20, byteStart: 11, byteEnd: 20, sha256: 'b', text: 'two' },
    ];
    const result = parseAndVerifyCitations('Answer [Chunk 1] and [chunk-2, chunk-9] and [chunk 2 L5-8].', chunks);
    expect(result.citations.map((c) => [c.chunkId, c.verified])).toEqual([
      ['chunk-1', true],
      ['chunk-2', true],
      ['chunk-9', false],
      ['chunk-2', false], // line range outside chunk-2 (11-20)
    ]);
    expect(result.unverifiableCount).toBe(2);
  });
});
