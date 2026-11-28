import { AI_PROVIDERS, type AiProvider } from './ai-provider';
import { buildAskScopePreview, type AskAnswerResult, type AskScopePreview, type DocumentChunk } from './ask-document';
import { streamAskDocument, type OllamaFetch } from './ai';
import { requestArenaAskStream } from './arena';

export interface AskProviderRequest {
  readonly provider: AiProvider;
  readonly model: string;
  readonly question: string;
  readonly passages: readonly DocumentChunk[];
  readonly scopeLabel: string;
  readonly sourceRevision: number | null;
  readonly apiKey?: string;
}

export interface AskConfirmationDetails {
  readonly title: string;
  readonly eyebrow: string;
  readonly summaryLines: readonly string[];
  readonly message: string;
  readonly preview: AskScopePreview;
}

export interface ProviderTransports {
  readonly ollama?: OllamaFetch;
  readonly arena?: (url: string, init: RequestInit & { maxRedirections?: number; connectTimeout?: number }) => Promise<Response>;
}

/** Build a human-readable pre-send preview and explicit cost/size notice before any provider call. */
export function buildAskConfirmation(request: AskProviderRequest): AskConfirmationDetails {
  const preview = buildAskScopePreview({
    provider: request.provider,
    model: request.model,
    question: request.question,
    passages: request.passages,
    sourceRevision: request.sourceRevision,
  });

  const fileSpans = new Map<string, string[]>();
  for (const passage of preview.passages) {
    const list = fileSpans.get(passage.sourceId) ?? [];
    list.push(`${passage.chunkId} L${passage.lineStart}–L${passage.lineEnd}`);
    fileSpans.set(passage.sourceId, list);
  }
  const filesLine = [...fileSpans.entries()]
    .map(([source, spans]) => `${source} (${spans.join(', ')})`)
    .join('; ');

  const isCloud = request.provider === 'arena' || preview.route === 'cloud';
  const title = isCloud
    ? 'Send excerpts to Arena cloud API?'
    : 'Ask via local Ollama endpoint?';
  const eyebrow = isCloud ? 'CLOUD COST & PRIVACY CHECK' : 'YOUR CHOICE';
  const costNote = isCloud
    ? 'Cloud billing check: this single streaming request sends your question and excerpts off-device and may incur charges on your API account. No automatic retries or fallback calls will be made.'
    : 'Session consent applies to this model; no automatic retries or fallback calls will be made.';

  const summaryLines = [
    `Scope: ${request.scopeLabel}`,
    `Provider: ${request.provider === 'arena' ? 'Arena API (cloud)' : 'Ollama (loopback)'}`,
    `Destination: ${preview.destination}`,
    `Model: ${preview.model}`,
    `Excerpts: ${preview.passages.length} chunk(s) · ${filesLine}`,
    `Payload size: ${preview.payloadPreview.sourceCodeUnits.toLocaleString()} excerpt chars + ${preview.payloadPreview.instructionCodeUnits.toLocaleString()} question chars (~${preview.payloadPreview.bodyBytes.toLocaleString()} UTF-8 bytes)`,
  ];

  const message = [
    `Scope: ${request.scopeLabel}.`,
    `Destination: ${preview.destination} using “${preview.model}”.`,
    `Included: ${preview.passages.length} excerpt(s) [${filesLine}] — ${preview.payloadPreview.sourceCodeUnits.toLocaleString()} source chars, ${preview.payloadPreview.instructionCodeUnits.toLocaleString()} question chars (~${preview.payloadPreview.bodyBytes.toLocaleString()} UTF-8 bytes).`,
    preview.warning,
    costNote,
  ].join(' ');

  return { title, eyebrow, summaryLines, message, preview };
}

/** Execute a read-only streaming Q&A request strictly on the chosen provider with zero silent fallback. */
export async function executeProviderAskStream(
  request: AskProviderRequest,
  onChunk?: (accumulated: string) => void,
  signal?: AbortSignal,
  transports?: ProviderTransports,
): Promise<AskAnswerResult> {
  if (!AI_PROVIDERS[request.provider]) {
    throw new Error('Unsupported AI provider.');
  }
  if (request.provider === 'arena') {
    return requestArenaAskStream(
      {
        key: request.apiKey ?? '',
        model: request.model,
        question: request.question,
        passages: request.passages,
        onChunk,
      },
      signal,
      transports?.arena,
    );
  }
  return streamAskDocument(
    {
      model: request.model,
      question: request.question,
      passages: request.passages,
      onChunk,
    },
    signal,
    transports?.ollama,
  );
}
