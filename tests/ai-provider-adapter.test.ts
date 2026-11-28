import { describe, expect, it } from 'vitest';
import { chunkDocument } from '../src/ask-document';
import { buildAskConfirmation, executeProviderAskStream } from '../src/ai-provider-adapter';

function streamFromStrings(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'Content-Type': 'text/plain' } });
}

describe('AI provider adapter and streaming Q&A', () => {
  it('builds explicit pre-send confirmation summaries with byte count and cloud warning', async () => {
    const passages = await chunkDocument('Consent resets on restart.\nLine two context.', {
      sourceId: 'docs/notes.md',
      sourceRevision: 3,
    });
    const cloud = buildAskConfirmation({
      provider: 'arena',
      model: 'coding-router-preview',
      question: 'When does consent reset?',
      passages,
      scopeLabel: 'Active document (docs/notes.md)',
      sourceRevision: 3,
      apiKey: 'secret-test-key',
    });

    expect(cloud.title).toContain('Arena cloud API');
    expect(cloud.eyebrow).toBe('CLOUD COST & PRIVACY CHECK');
    expect(cloud.summaryLines.some((line) => line.includes('https://api.arena.ai/v1/chat/completions'))).toBe(true);
    expect(cloud.summaryLines.some((line) => line.includes('UTF-8 bytes'))).toBe(true);
    expect(cloud.message).toContain('may incur charges');
    expect(cloud.message).not.toContain('secret-test-key');
  });

  it('streams Ollama NDJSON chunks incrementally and verifies cited spans', async () => {
    const passages = await chunkDocument('Line 1: hello\nLine 2: consent resets on restart.', {
      sourceId: 'doc-1',
      sourceRevision: 1,
    });
    const partials: string[] = [];
    const seenUrls: string[] = [];
    const result = await executeProviderAskStream(
      {
        provider: 'ollama',
        model: 'qwen2.5-coder:1.5b',
        question: 'When does consent reset?',
        passages,
        scopeLabel: 'Active document',
        sourceRevision: 1,
      },
      (text) => partials.push(text),
      undefined,
      {
        ollama: async (url) => {
          seenUrls.push(url);
          return streamFromStrings([
            `${JSON.stringify({ response: 'Consent resets ' })}\n`,
            `${JSON.stringify({ response: 'on restart [chunk-1:L1-L2].', done: true })}\n`,
          ]);
        },
      },
    );

    expect(seenUrls).toEqual(['http://127.0.0.1:11434/api/generate']);
    expect(partials).toEqual([
      'Consent resets ',
      'Consent resets on restart [chunk-1:L1-L2].',
    ]);
    expect(result.outcome).toBe('answered');
    expect(result.citations[0].verified).toBe(true);
  });

  it('streams Arena SSE frames with redirect blocking and fails cleanly without fallback', async () => {
    const passages = await chunkDocument('Arena response verification line.', {
      sourceId: 'doc-1',
      sourceRevision: 1,
    });
    const partials: string[] = [];
    let observedRedirects: number | undefined;
    const result = await executeProviderAskStream(
      {
        provider: 'arena',
        model: 'coding-router-preview',
        question: 'Summarize this line.',
        passages,
        scopeLabel: 'Active document',
        sourceRevision: 1,
        apiKey: 'arena-test-token',
      },
      (text) => partials.push(text),
      undefined,
      {
        arena: async (_url, init) => {
          observedRedirects = init.maxRedirections;
          return streamFromStrings([
            'data: {"choices":[{"delta":{"content":"Verified summary "}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"[chunk-1]."}}]}\n\n',
            'data: [DONE]\n\n',
          ]);
        },
      },
    );

    expect(observedRedirects).toBe(0);
    expect(partials).toEqual(['Verified summary ', 'Verified summary [chunk-1].']);
    expect(result.citations[0].verified).toBe(true);

    await expect(executeProviderAskStream(
      {
        provider: 'arena',
        model: 'coding-router-preview',
        question: 'Fail cleanly.',
        passages,
        scopeLabel: 'Active document',
        sourceRevision: 1,
        apiKey: 'arena-test-token',
      },
      undefined,
      undefined,
      {
        arena: async () => new Response('', { status: 429 }),
        ollama: async () => {
          throw new Error('Ollama must NEVER be called as fallback');
        },
      },
    )).rejects.toThrow(/HTTP 429/);
  });

  it('aborts an in-flight stream cleanly on cancellation', async () => {
    const passages = await chunkDocument('Abortable content line.', {
      sourceId: 'doc-1',
      sourceRevision: 1,
    });
    const controller = new AbortController();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(streamController) {
        streamController.enqueue(encoder.encode(`${JSON.stringify({ response: 'Partial' })}\n`));
        controller.abort();
      },
    });

    await expect(executeProviderAskStream(
      {
        provider: 'ollama',
        model: 'qwen2.5-coder:1.5b',
        question: 'Wait and cancel.',
        passages,
        scopeLabel: 'Active document',
        sourceRevision: 1,
      },
      undefined,
      controller.signal,
      {
        ollama: async () => new Response(stream, { status: 200 }),
      },
    )).rejects.toThrow(/cancelled/i);
  });
});
