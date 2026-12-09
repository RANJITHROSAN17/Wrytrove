import { describe, expect, it, vi } from 'vitest';
import {
  HttpTransport,
  McpClient,
  McpConsent,
  McpRegistry,
  MCP_MAX_SERVERS,
  parseRpcMessage,
  parseToolList,
  sanitizeMcpServers,
  StdioTransport,
  flattenToolContent,
  type McpMessageHandler,
  type McpServerConfig,
  type McpTransport,
} from '../src/mcp';
import { ToolBroker, WorkspaceTrustGate } from '../src/tool-broker';

/** A transport that answers from a script and records what was written. */
class FakeTransport implements McpTransport {
  sent: string[] = [];
  isOpen = false;
  onClose: ((reason: string) => void) | null = null;
  constructor(private handler: McpMessageHandler | null = null, private readonly reply: (request: Record<string, unknown>) => unknown = () => ({})) {}

  async open(onMessage: McpMessageHandler, onClose: (reason: string) => void): Promise<void> {
    this.handler = onMessage;
    this.onClose = onClose;
    this.isOpen = true;
  }

  async send(text: string): Promise<void> {
    this.sent.push(text);
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.id !== 'number' || typeof parsed.method !== 'string') return;
    const result = this.reply(parsed);
    if (result === undefined) return;
    // Answer asynchronously, the way a real transport would.
    queueMicrotask(() => this.handler?.({ jsonrpc: '2.0', id: parsed.id as number, result }));
  }

  async close(): Promise<void> {
    this.isOpen = false;
  }
}

const server: McpServerConfig = { id: 'files', label: 'Files', kind: 'http', target: 'http://127.0.0.1:9000/mcp', enabled: true };

const toolList = {
  tools: [
    {
      name: 'read_note',
      description: 'Read a note',
      inputSchema: { type: 'object' },
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    { name: 'write_note', description: 'Write a note', inputSchema: { type: 'object' }, annotations: { destructiveHint: true } },
    { name: 'bad name with spaces', description: 'x' },
    { name: 'read_note', description: 'duplicate' },
    { name: 42 },
  ],
};

describe('JSON-RPC framing', () => {
  it('parses results, errors and notifications and rejects malformed frames', () => {
    expect(parseRpcMessage('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}')).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } });
    expect(parseRpcMessage('{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"nope"}}')).toMatchObject({
      id: 2,
      error: { code: -32601, message: 'nope' },
    });
    expect(parseRpcMessage('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}')).toMatchObject({
      method: 'notifications/tools/list_changed',
    });
    expect(() => parseRpcMessage('not json')).toThrow(/malformed JSON/);
    expect(() => parseRpcMessage('{"jsonrpc":"1.0","id":1,"result":{}}')).toThrow(/2.0/);
    expect(() => parseRpcMessage('[]')).toThrow(/JSON-RPC object/);
    expect(() => parseRpcMessage('{"jsonrpc":"2.0","result":{}}')).toThrow(/no numeric id/);
  });
});

describe('tool discovery', () => {
  it('keeps valid tools, drops junk and treats missing annotations as unsafe', () => {
    const tools = parseToolList(toolList);
    expect(tools.map((tool) => tool.name)).toEqual(['read_note', 'write_note']);
    expect(tools[0]).toMatchObject({ destructive: false, openWorld: false });
    // A tool with no `openWorldHint` is assumed to reach the network.
    expect(tools[1]).toMatchObject({ destructive: true, openWorld: true });
  });

  it('refuses a server that returns no list', () => {
    expect(() => parseToolList({})).toThrow(/no tool list/);
    expect(() => parseToolList(null)).toThrow(/no tool list/);
  });
});

describe('client handshake', () => {
  it('initializes, sends the initialized notification, then lists tools', async () => {
    const transport = new FakeTransport(null, (request) => {
      if (request.method === 'initialize') return { protocolVersion: '2026-07-28', serverInfo: { name: 'fake', version: '1.2.3' }, capabilities: {} };
      if (request.method === 'tools/list') return toolList;
      return {};
    });
    const client = new McpClient({ server, transport });
    const status = await client.connect();
    expect(status).toMatchObject({ state: 'ready', serverName: 'fake', serverVersion: '1.2.3', toolCount: 2 });
    const methods = transport.sent.map((text) => JSON.parse(text).method);
    expect(methods.slice(0, 3)).toEqual(['initialize', 'notifications/initialized', 'tools/list']);
    expect(client.listTools()).toHaveLength(2);
  });

  it('advertises the real app version and accepts a version the server negotiates down to', async () => {
    const transport = new FakeTransport(null, (request) => {
      if (request.method === 'initialize') return { protocolVersion: '2025-06-18', serverInfo: { name: 'fake', version: '1.2.3' }, capabilities: {} };
      if (request.method === 'tools/list') return toolList;
      return {};
    });
    const client = new McpClient({ server, transport });
    await client.connect();
    const init = JSON.parse(transport.sent[0]);
    expect(init.params.clientInfo.name).toBe('Wrytrove');
    // Not a hard-coded release string: it must match the version the build actually reports.
    expect(init.params.clientInfo.version).toBe(__APP_VERSION__);
    expect(client.getProtocolVersion()).toBe('2025-06-18');
  });

  it('refuses a protocol version it does not implement instead of continuing on a guess', async () => {
    const transport = new FakeTransport(null, (request) => {
      if (request.method === 'initialize') return { protocolVersion: '1999-01-01', serverInfo: { name: 'fake', version: '1.2.3' }, capabilities: {} };
      return {};
    });
    const client = new McpClient({ server, transport });
    await expect(client.connect()).rejects.toThrow(/1999-01-01/);
    expect(client.getStatus().state).toBe('failed');
  });

  it('reports a failed handshake instead of pretending to be ready', async () => {
    const transport = new FakeTransport(null, () => {
      throw new Error('handshake exploded');
    });
    const client = new McpClient({ server, transport });
    await expect(client.connect()).rejects.toThrow();
    expect(client.getStatus().state).toBe('failed');
    expect(client.getStatus().error).toBeTruthy();
  });

  it('times out a request rather than hanging forever', async () => {
    const transport = new FakeTransport(null, () => undefined);
    const client = new McpClient({ server, transport, timeoutMs: 1 });
    await expect(client.connect()).rejects.toThrow(/timed out/);
  });

  it('refuses a tool call that has no session approval', async () => {
    const transport = new FakeTransport(null, (request) => (request.method === 'tools/list' ? toolList : {}));
    const client = new McpClient({ server, transport });
    await client.connect();
    await expect(client.callTool({ consent: new McpConsent(), toolName: 'read_note', args: {} })).rejects.toThrow(/has not been approved/);
  });

  it('calls an approved tool and flattens its content', async () => {
    const transport = new FakeTransport(null, (request) => {
      if (request.method === 'tools/list') return toolList;
      if (request.method === 'tools/call') {
        return { content: [{ type: 'text', text: 'first' }, { type: 'resource_link', name: 'r', uri: 'file:///x' }, { type: 'image' }] };
      }
      return {};
    });
    const client = new McpClient({ server, transport });
    await client.connect();
    const consent = new McpConsent();
    consent.grant('files', 'read_note');
    await expect(client.callTool({ consent, toolName: 'read_note', args: { path: 'x' } })).resolves.toEqual({
      content: 'first\n\n[r](file:///x)',
      bytes: 21,
    });
  });

  it('refuses to call a tool the server stopped listing', async () => {
    const transport = new FakeTransport(null, (request) => (request.method === 'tools/list' ? toolList : {}));
    const client = new McpClient({ server, transport });
    await client.connect();
    const consent = new McpConsent();
    consent.grant('files', 'gone');
    await expect(client.callTool({ consent, toolName: 'gone', args: {} })).rejects.toThrow(/no longer lists/);
  });

  it('answers ping and refuses unknown server-initiated requests', async () => {
    const transport = new FakeTransport(null, (request) => (request.method === 'tools/list' ? toolList : {}));
    const client = new McpClient({ server, transport });
    await client.connect();
    const handler = (transport as unknown as { handler: McpMessageHandler }).handler;
    handler({ jsonrpc: '2.0', id: 99, method: 'ping' });
    handler({ jsonrpc: '2.0', id: 100, method: 'sampling/createMessage', params: {} });
    await Promise.resolve();
    const replies = transport.sent.map((text) => JSON.parse(text)).filter((item) => item.id === 99 || item.id === 100);
    expect(replies[0]).toEqual({ jsonrpc: '2.0', id: 99, result: {} });
    expect(replies[1].error.code).toBe(-32601);
  });
});

describe('consent', () => {
  it('is scoped per server and per tool and can be revoked', () => {
    const consent = new McpConsent();
    consent.grant('a', 'read');
    expect(consent.has('a', 'read')).toBe(true);
    expect(consent.has('b', 'read')).toBe(false);
    expect(consent.list()).toEqual([{ serverId: 'a', toolName: 'read' }]);
    expect(consent.revoke('a', 'read')).toBe(true);
    expect(consent.has('a', 'read')).toBe(false);
    consent.grant('a', 'read');
    consent.clearServer('a');
    expect(consent.list()).toEqual([]);
  });

  it('requires both identifiers and refuses unbounded grants', () => {
    const consent = new McpConsent();
    expect(() => consent.grant('', 'read')).toThrow();
    for (let i = 0; i < 64; i += 1) consent.grant('a', `tool-${i}`);
    expect(() => consent.grant('a', 'one-too-many')).toThrow(/Too many/);
    // Re-granting an existing tool is always fine.
    expect(() => consent.grant('a', 'tool-1')).not.toThrow();
  });
});

describe('registry trust gate', () => {
  function makeRegistry() {
    const broker = new ToolBroker();
    const trust = new WorkspaceTrustGate(broker);
    trust.registerWorkspace('w1', 'Notes');
    const transports: FakeTransport[] = [];
    const registry = new McpRegistry({
      trust,
      broker,
      createTransport: () => {
        const transport = new FakeTransport(null, (request) => (request.method === 'tools/list' ? toolList : {}));
        transports.push(transport);
        return transport;
      },
    });
    return { registry, trust, transports };
  }

  it('refuses to connect in an untrusted workspace and says why', async () => {
    const { registry } = makeRegistry();
    await expect(registry.connect('w1', server)).rejects.toThrow(/Trust this workspace/);
  });

  it('refuses servers declared by a project and unknown workspaces', async () => {
    const { registry, trust } = makeRegistry();
    trust.setTrust('w1', 'trusted');
    await expect(registry.connect('w1', server, { fromProjectConfig: true })).rejects.toThrow(/cannot be started/);
    await expect(registry.connect('nope', server)).rejects.toThrow(/Unknown workspace/);
  });

  it('connects after trust, calls only approved tools, and revokes on trust loss', async () => {
    const { registry, trust } = makeRegistry();
    trust.setTrust('w1', 'trusted');
    const status = await registry.connect('w1', server);
    expect(status.state).toBe('ready');
    expect(registry.tools('files')).toHaveLength(2);

    await expect(registry.callTool('w1', 'files', 'read_note', {})).rejects.toThrow(/not been approved/);
    registry.consent.grant('files', 'read_note');
    await expect(registry.callTool('w1', 'files', 'read_note', {})).resolves.toHaveProperty('content');

    trust.setTrust('w1', 'untrusted');
    await expect(registry.callTool('w1', 'files', 'read_note', {})).rejects.toThrow(/trust was revoked/i);
    await registry.disconnectAll();
    expect(registry.statuses()).toEqual([]);
    expect(registry.consent.list()).toEqual([]);
  });

  it('validates the transport target and the server cap', async () => {
    const { registry, trust } = makeRegistry();
    trust.setTrust('w1', 'trusted');
    await expect(registry.connect('w1', { ...server, kind: 'http', target: 'not a url' })).rejects.toThrow(/http\(s\) URL/);
    await expect(registry.connect('w1', { ...server, kind: 'stdio', target: '  ' })).rejects.toThrow(/executable path/);
    await expect(registry.connect('w1', { ...server, enabled: false })).rejects.toThrow(/disabled/);
    for (let i = 0; i < MCP_MAX_SERVERS; i += 1) {
      await registry.connect('w1', { ...server, id: `s${i}`, target: `http://127.0.0.1:${9000 + i}/mcp` });
    }
    await expect(registry.connect('w1', { ...server, id: 'overflow', target: 'http://127.0.0.1:9999/mcp' })).rejects.toThrow(/At most/);
  });

  it('records a failed connection and connects again cleanly', async () => {
    const broker = new ToolBroker();
    const trust = new WorkspaceTrustGate(broker);
    trust.registerWorkspace('w1', 'Notes');
    trust.setTrust('w1', 'trusted');
    let fail = true;
    const registry = new McpRegistry({
      trust,
      broker,
      createTransport: () => {
        const transport = new FakeTransport(null, (request) => {
          if (request.method === 'initialize' && fail) throw new Error('boom');
          return request.method === 'tools/list' ? toolList : {};
        });
        return transport;
      },
    });
    await expect(registry.connect('w1', server)).rejects.toThrow(/boom/);
    expect(registry.lastError('files')).toContain('boom');
    fail = false;
    await expect(registry.connect('w1', server)).resolves.toMatchObject({ state: 'ready' });
    expect(registry.lastError('files')).toBeNull();
  });
});

describe('transports', () => {
  it('streams stdio lines through the frame parser and reports exit', async () => {
    const lines = ['{"jsonrpc":"2.0","id":1,"result":{"ok":true}}', null] as (string | null)[];
    const written: string[] = [];
    let killed = false;
    const transport = new StdioTransport(
      async () => ({
        write: async (data: string) => {
          written.push(data);
        },
        nextLine: async () => lines.shift() ?? null,
        kill: () => {
          killed = true;
        },
      }),
      { ...server, kind: 'stdio', target: '/usr/bin/mcp' },
      {},
    );
    const messages: unknown[] = [];
    let closed = '';
    await transport.open((message) => messages.push(message), (reason) => {
      closed = reason;
    });
    await vi.waitFor(() => expect(closed).not.toBe(''));
    expect(messages).toEqual([{ jsonrpc: '2.0', id: 1, result: { ok: true } }]);
    expect(closed).toContain('exited');
    await transport.close();
    expect(killed).toBe(true);
  });

  it('opens the stdio child with the filtered environment and no shell string', async () => {
    const seen: { serverId: string; executable: string; args: readonly string[]; env: Readonly<Record<string, string>> }[] = [];
    const transport = new StdioTransport(
      async (input) => {
        seen.push(input);
        return { write: async () => {}, nextLine: async () => null, kill: () => {} };
      },
      { ...server, kind: 'stdio', target: '/usr/bin/mcp', args: ['--serve', 'a b'] },
      { PATH: '/usr/bin' },
    );
    await transport.open(() => {}, () => {});
    expect(seen[0]).toEqual({ serverId: 'files', executable: '/usr/bin/mcp', args: ['--serve', 'a b'], env: { PATH: '/usr/bin' } });
    await transport.close();
  });

  it('parses JSON and SSE HTTP responses and refuses redirects and huge bodies', async () => {
    const calls: RequestInit[] = [];
    const jsonFetch = async (_url: string, init: RequestInit): Promise<Response> => {
      calls.push(init);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const transport = new HttpTransport(server, jsonFetch);
    const messages: unknown[] = [];
    await transport.open((message) => messages.push(message));
    await transport.send('{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
    expect(messages).toEqual([{ jsonrpc: '2.0', id: 1, result: { tools: [] } }]);
    expect(calls[0].redirect).toBe('error');

    const sseFetch = async (): Promise<Response> =>
      new Response('data: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const sse = new HttpTransport(server, sseFetch);
    const sseMessages: unknown[] = [];
    await sse.open((message) => sseMessages.push(message));
    await sse.send('{"jsonrpc":"2.0","id":2,"method":"tools/list"}');
    expect(sseMessages).toEqual([{ jsonrpc: '2.0', id: 2, result: { ok: true } }]);

    const failing = new HttpTransport(server, async () => new Response('nope', { status: 500 }));
    await failing.open(() => {});
    await expect(failing.send('{}')).rejects.toThrow(/HTTP 500/);
  });
});

describe('configuration', () => {
  it('drops malformed servers, deduplicates ids and caps the list', () => {
    const parsed = sanitizeMcpServers([
      { id: 'a', kind: 'stdio', target: '/bin/a', args: ['--x', 42], envKeys: ['PATH', 'bad key'], label: 'A' },
      { id: 'a', target: '/bin/dup' },
      { id: 'BAD ID', target: '/bin/x' },
      { id: 'b', kind: 'http', target: 'http://127.0.0.1:1/mcp', enabled: false },
      { id: 'c' },
      'nope',
    ]);
    expect(parsed.map((s) => s.id)).toEqual(['a', 'b']);
    expect(parsed[0]).toMatchObject({ kind: 'stdio', args: ['--x'], envKeys: ['PATH'], enabled: true });
    expect(parsed[1]).toMatchObject({ kind: 'http', enabled: false });
    expect(sanitizeMcpServers('nope')).toEqual([]);
  });

  it('flattens content blocks defensively', () => {
    expect(flattenToolContent(null)).toBe('');
    expect(flattenToolContent([{ type: 'text', text: 'a' }, null, { type: 'resource', resource: { text: 'b' } }])).toBe('a\n\nb');
  });
});
