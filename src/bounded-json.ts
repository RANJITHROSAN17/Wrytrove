/** Read a JSON response with an enforced byte limit even when Content-Length is absent or wrong. */
export async function boundedJson(response: Response, maxBytes: number, tooLargeMessage: string): Promise<unknown> {
  const advertised = Number(response.headers.get('content-length'));
  if (Number.isFinite(advertised) && advertised > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(tooLargeMessage);
  }
  if (!response.body) throw new Error('The response body is empty.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(tooLargeMessage);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } finally {
    reader.releaseLock();
  }
}

/** Stream UTF-8 text lines from a Response with an enforced byte limit and abort support. */
export async function boundedLines(
  response: Response,
  maxBytes: number,
  tooLargeMessage: string,
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const advertised = Number(response.headers.get('content-length'));
  if (Number.isFinite(advertised) && advertised > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error(tooLargeMessage);
  }
  if (!response.body) throw new Error('The response body is empty.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let buffer = '';
  const flushLines = (final: boolean) => {
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).replace(/\r$/u, '');
      buffer = buffer.slice(newlineIndex + 1);
      if (line.trim()) onLine(line);
      newlineIndex = buffer.indexOf('\n');
    }
    if (final && buffer.trim()) {
      const tail = buffer.replace(/\r$/u, '');
      buffer = '';
      onLine(tail);
    }
  };
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {});
        throw new Error('Request cancelled.');
      }
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(tooLargeMessage);
      }
      buffer += decoder.decode(value, { stream: true });
      flushLines(false);
    }
    buffer += decoder.decode();
    flushLines(true);
  } finally {
    reader.releaseLock();
  }
}
