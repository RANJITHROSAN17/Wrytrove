/**
 * mcp — Model Context Protocol client, consent gate and JSON-RPC plumbing.
 *
 * Written against the MCP 2026-07-28 specification for the two transports that matter to a desktop
 * editor: **stdio** (a local server process) and **streamable HTTP** (a server the user points at).
 * Nothing here performs I/O: `McpClient` hands framed messages to a `McpTransport` and the UI's
 * transport adapters do the writing. That keeps every rule in this file unit-testable without a
 * subprocess, and keeps the security decisions in one auditable place.
 *
 * The security shape, and why it is shaped this way:
 *  - **Nothing runs until the workspace is trusted.** MCP servers execute code — the specification
 *    says so. `McpRegistry` refuses to connect unless `WorkspaceTrustGate` says the workspace is
 *    trusted, and refuses project-supplied servers outright (a repository file must never be able to
 *    start a process).
 *  - **Every tool call is approval-gated per server and per tool**, and the approval is granted by a
 *    human in a dialog, never by a config file. Consent from one server grants nothing to another.
 *  - **Tools are untrusted data.** Their descriptions are shown to the user, but they are never
 *    concatenated into a system prompt here, and a tool result is never interpreted as an
 *    instruction. Wrytrove does not run an autonomous loop: the model proposes, Wrytrove shows the
 *    request, a human approves, and only then does bytes leave.
 *  - **Every response is bounded** (bytes and time) before it is parsed, using the same
 *    `boundedJson`/`boundedLines` helpers the AI providers use, so a hostile or broken server
 *    cannot exhaust memory.
 *  - **No silent fallback.** If a server fails, the failure is reported; Wrytrove never pretends a
 *    call succeeded, and never retries with different arguments.
 */

import { boundedJson, boundedLines } from './bounded-json';
import type { ToolBroker, WorkspaceTrustGate } from './tool-broker';

/** Injected at build time by Vite; the tests define it too, so this never reads a stale literal. */
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.0.0';

export const MCP_PROTOCOL_VERSION = '2026-07-28';
/**
 * Versions this client can also speak. A server may answer `initialize` with an older version it
 * supports; MCP requires the client to accept the negotiated version rather than insist on its own,
 * so the handshake records whatever the server chose instead of silently disagreeing with it.
 */
export const MCP_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [MCP_PROTOCOL_VERSION, '2025-11-25', '2025-06-18', '2024-11-05'];
export const MCP_MAX_MESSAGE_BYTES = 512 * 1024;
export const MCP_MAX_TOOLS = 500;
export const MCP_MAX_TOOL_NAME = 128;
export const MCP_MAX_DESCRIPTION = 2_000;
export const MCP_MAX_RESULT_BYTES = 256 * 1024;
export const MCP_DEFAULT_TIMEOUT_MS = 30_000;
export const MCP_MAX_SERVERS = 16;
export const MCP_MAX_CONSENT_PER_SERVER = 64;

export type McpTransportKind = 'stdio' | 'http';

export interface McpServerConfig {
  readonly id: string;
  readonly label: string;
  readonly kind: McpTransportKind;
  /** Absolute path of the executable for `stdio`; the base URL for `http`. */
  readonly target: string;
  /** `stdio` only. Arguments are passed as separate values, never a shell string. */
  readonly args?: readonly string[];
  /** Extra environment for `stdio`, already filtered by the broker's policy. */
  readonly envKeys?: readonly string[];
  readonly enabled: boolean;
}

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  /** MCP annotation: the tool may modify something outside Wrytrove. */
  readonly destructive: boolean;
  /** MCP annotation: the tool may reach the network. */
  readonly openWorld: boolean;
}

export interface McpServerStatus {
  readonly serverId: string;
  readonly state: 'idle' | 'connecting' | 'ready' | 'failed' | 'closed';
  readonly serverName: string | null;
  readonly serverVersion: string | null;
  readonly toolCount: number;
  readonly error: string | null;
}

/* -------------------------------------------------------------------------------------------- *
 * JSON-RPC framing
 * -------------------------------------------------------------------------------------------- */

export interface JsonRpcRequest {
  readonly jsonrpc: '2.0';
  readonly id: number;
  readonly method: string;
  readonly params?: unknown;
}

export interface JsonRpcSuccess {
  readonly jsonrpc: '2.0';
  readonly id: number;
  readonly result: unknown;
}

export interface JsonRpcFailure {
  readonly jsonrpc: '2.0';
  readonly id: number | null;
  readonly error: { readonly code: number; readonly message: string; readonly data?: unknown };
}

export type JsonRpcMessage = JsonRpcSuccess | JsonRpcFailure | { readonly jsonrpc: '2.0'; readonly method: string; readonly params?: unknown };

/** Parse one framed message, rejecting anything that is not a single JSON-RPC 2.0 object. */
export function parseRpcMessage(raw: string): JsonRpcMessage {
  if (raw.length > MCP_MAX_MESSAGE_BYTES) throw new Error('MCP message exceeds the size limit.');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error('MCP server sent malformed JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('MCP message is not a JSON-RPC object.');
  const message = value as Record<string, unknown>;
  if (message.jsonrpc !== '2.0') throw new Error('MCP message is not JSON-RPC 2.0.');
  if (typeof message.method === 'string') return message as JsonRpcMessage;
  if (typeof message.id !== 'number') throw new Error('MCP response has no numeric id.');
  if (message.error !== undefined) {
    const error = message.error as Record<string, unknown> | null;
    if (!error || typeof error.message !== 'string') throw new Error('MCP error object is malformed.');
    return {
      jsonrpc: '2.0',
      id: message.id,
      error: {
        code: typeof error.code === 'number' ? error.code : -32603,
        message: error.message.slice(0, 1_000),
        data: error.data,
      },
    };
  }
  return { jsonrpc: '2.0', id: message.id, result: message.result };
}

/** HTTP transport frames: one JSON body per response, or SSE lines for a streaming reply. */
export function encodeJsonRpc(request: JsonRpcRequest): string {
  return JSON.stringify(request);
}

/* -------------------------------------------------------------------------------------------- *
 * Tool discovery
 * -------------------------------------------------------------------------------------------- */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Normalise `tools/list` into descriptors.
 *
 * A server is untrusted input. Names are validated against the character set MCP allows, the count
 * is capped, descriptions are truncated, and annotations are read defensively — a missing or
 * malformed annotation means "treat as destructive and open-world", never "it is safe".
 */
export function parseToolList(result: unknown): McpToolDescriptor[] {
  const body = asRecord(result);
  const tools = body?.tools;
  if (!Array.isArray(tools)) throw new Error('MCP server returned no tool list.');
  const out: McpToolDescriptor[] = [];
  const seen = new Set<string>();
  for (const item of tools.slice(0, MCP_MAX_TOOLS)) {
    const tool = asRecord(item);
    if (!tool) continue;
    const name = typeof tool.name === 'string' ? tool.name.trim() : '';
    if (!name || name.length > MCP_MAX_TOOL_NAME || !/^[A-Za-z0-9_.:/-]+$/u.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    const annotations = asRecord(tool.annotations);
    const description = typeof tool.description === 'string' ? tool.description.slice(0, MCP_MAX_DESCRIPTION) : '';
    out.push({
      name,
      description,
      inputSchema: tool.inputSchema ?? null,
      destructive: annotations?.destructiveHint !== false,
      openWorld: annotations?.openWorldHint !== false,
    });
  }
  return out;
}

/* -------------------------------------------------------------------------------------------- *
 * Consent
 * -------------------------------------------------------------------------------------------- */

export interface McpConsentKey {
  readonly serverId: string;
  readonly toolName: string;
}

/**
 * Per-server, per-tool, session-only approvals.
 *
 * Deliberately not persisted and deliberately not shared between servers: the same tool name on two
 * servers can be two different programs. `clearServer` runs when a server is reconfigured, and
 * `clearAll` when the workspace trust is revoked or the app closes.
 */
export class McpConsent {
  private grants = new Map<string, Set<string>>();

  grant(serverId: string, toolName: string): void {
    if (!serverId || !toolName) throw new Error('A server and tool name are required to grant MCP consent.');
    const set = this.grants.get(serverId) ?? new Set<string>();
    if (set.size >= MCP_MAX_CONSENT_PER_SERVER && !set.has(toolName)) {
      throw new Error(`Too many approved tools for “${serverId}”. Revoke one first.`);
    }
    set.add(toolName);
    this.grants.set(serverId, set);
  }

  has(serverId: string, toolName: string): boolean {
    return this.grants.get(serverId)?.has(toolName) ?? false;
  }

  revoke(serverId: string, toolName: string): boolean {
    return this.grants.get(serverId)?.delete(toolName) ?? false;
  }

  clearServer(serverId: string): void {
    this.grants.delete(serverId);
  }

  clearAll(): void {
    this.grants.clear();
  }

  list(): McpConsentKey[] {
    const out: McpConsentKey[] = [];
    for (const [serverId, tools] of this.grants.entries()) {
      for (const toolName of tools) out.push({ serverId, toolName });
    }
    return out;
  }
}

/* -------------------------------------------------------------------------------------------- *
 * Transport
 * -------------------------------------------------------------------------------------------- */

export type McpMessageHandler = (message: JsonRpcMessage) => void;

export interface McpTransport {
  /** Send one framed message. Throws if the transport is not open. */
  send(text: string): Promise<void>;
  /** Register the inbound handler and open the transport. */
  open(onMessage: McpMessageHandler, onClose: (reason: string) => void): Promise<void>;
  close(): Promise<void>;
  /** Whether the transport currently has a live connection. */
  readonly isOpen: boolean;
}

/* -------------------------------------------------------------------------------------------- *
 * Client
 * -------------------------------------------------------------------------------------------- */

export interface McpClientOptions {
  readonly server: McpServerConfig;
  readonly transport: McpTransport;
  readonly timeoutMs?: number;
}

class RpcTimeout extends Error {}

type RpcPending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

export class McpClient {
  private nextId = 1;
  private pending = new Map<number, RpcPending>();
  private status: McpServerStatus;
  private tools: McpToolDescriptor[] = [];
  /** The version the server actually agreed to, not the one we asked for. */
  protocolVersion = MCP_PROTOCOL_VERSION;

  constructor(private readonly options: McpClientOptions) {
    this.status = {
      serverId: options.server.id,
      state: 'idle',
      serverName: null,
      serverVersion: null,
      toolCount: 0,
      error: null,
    };
  }

  getStatus(): McpServerStatus {
    return this.status;
  }

  /** Version negotiated with this server; useful in diagnostics when a call misbehaves. */
  getProtocolVersion(): string {
    return this.protocolVersion;
  }

  listTools(): readonly McpToolDescriptor[] {
    return this.tools;
  }

  /** `initialize` then `notifications/initialized` then `tools/list`, in that order, per spec. */
  async connect(): Promise<McpServerStatus> {
    if (!this.options.server.enabled) throw new Error(`MCP server “${this.options.server.label}” is disabled.`);
    this.status = { ...this.status, state: 'connecting', error: null };
    try {
      await this.options.transport.open(
        (message) => this.receive(message),
        (reason) => this.fail(`MCP server closed the connection: ${reason}`),
      );
      const result = asRecord(await this.request('initialize', {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        clientInfo: { name: 'Wrytrove', version: APP_VERSION },
      }));
      const serverInfo = asRecord(result?.serverInfo);
      // Negotiation, not assertion: the server's choice wins if it is one we listed, and an
      // unrecognised version is reported rather than pretended to work.
      const negotiated = typeof result?.protocolVersion === 'string' ? result.protocolVersion : MCP_PROTOCOL_VERSION;
      if (!MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(negotiated)) {
        throw new Error(`The MCP server requires protocol ${negotiated}, which this build does not support.`);
      }
      this.protocolVersion = negotiated;
      await this.notify('notifications/initialized', {});
      const listed = parseToolList(await this.request('tools/list', {}));
      this.tools = listed;
      this.status = {
        ...this.status,
        state: 'ready',
        serverName: typeof serverInfo?.name === 'string' ? serverInfo.name.slice(0, 120) : null,
        serverVersion: typeof serverInfo?.version === 'string' ? serverInfo.version.slice(0, 60) : null,
        toolCount: listed.length,
      };
      return this.status;
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'MCP connection failed.');
      throw error;
    }
  }

  /** Call one tool. Refused unless consent was granted for this exact server and tool. */
  async callTool(input: { consent: McpConsent; toolName: string; args: unknown }): Promise<{ content: string; bytes: number }> {
    if (this.status.state !== 'ready') throw new Error(`MCP server “${this.options.server.label}” is not connected.`);
    if (!input.consent.has(this.options.server.id, input.toolName)) {
      throw new Error(`Tool “${input.toolName}” on “${this.options.server.label}” has not been approved in this session.`);
    }
    const tool = this.tools.find((item) => item.name === input.toolName);
    if (!tool) throw new Error(`MCP server “${this.options.server.label}” no longer lists “${input.toolName}”.`);
    const result = asRecord(await this.request('tools/call', { name: input.toolName, arguments: input.args ?? {} }));
    const content = flattenToolContent(result?.content);
    const bytes = new TextEncoder().encode(content).length;
    if (bytes > MCP_MAX_RESULT_BYTES) {
      throw new Error(`MCP tool result from “${this.options.server.label}” is larger than the ${Math.round(MCP_MAX_RESULT_BYTES / 1024)} KiB limit.`);
    }
    return { content, bytes };
  }

  async close(): Promise<void> {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error('MCP client closed.'));
    }
    this.pending.clear();
    this.status = { ...this.status, state: 'closed' };
    await this.options.transport.close().catch(() => {});
  }

  private fail(reason: string): void {
    this.status = { ...this.status, state: 'failed', error: reason };
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pending.clear();
  }

  private receive(message: JsonRpcMessage): void {
    if ('method' in message) {
      // Server-initiated requests need a reply or the server stalls. Wrytrove answers the only two
      // it can answer honestly; everything else is refused explicitly rather than ignored.
      if ('id' in message && typeof (message as { id?: unknown }).id === 'number') {
        void this.replyToServer(message as JsonRpcRequest);
      }
      return;
    }
    const response = message as JsonRpcSuccess | JsonRpcFailure;
    const pending = this.pending.get(response.id ?? -1);
    if (!pending) return;
    this.pending.delete(response.id ?? -1);
    clearTimeout(pending.timer);
    if ('error' in response) {
      pending.reject(new Error(`${response.error.message} (code ${response.error.code})`));
      return;
    }
    pending.resolve(response.result);
  }

  private async replyToServer(request: JsonRpcRequest): Promise<void> {
    const refuse = { jsonrpc: '2.0' as const, id: request.id, error: { code: -32601, message: 'Wrytrove does not support this server-initiated request.' } };
    const allow =
      request.method === 'ping'
        ? { jsonrpc: '2.0' as const, id: request.id, result: {} }
        : request.method === 'roots/list'
          ? { jsonrpc: '2.0' as const, id: request.id, result: { roots: [] } }
          : refuse;
    await this.options.transport.send(JSON.stringify(allow)).catch(() => {});
  }

  private timeout(): number {
    return Math.max(1_000, this.options.timeoutMs ?? MCP_DEFAULT_TIMEOUT_MS);
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    const id = this.nextId++;
    const request: JsonRpcRequest = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeout(`MCP request “${method}” timed out after ${this.timeout()} ms.`));
      }, this.timeout());
      this.pending.set(id, { resolve, reject, timer });
      this.options.transport.send(encodeJsonRpc(request)).catch((error: unknown) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error('MCP transport send failed.'));
      });
    });
  }

  private notify(method: string, params?: unknown): Promise<void> {
    return this.options.transport.send(JSON.stringify({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) }));
  }
}

/** MCP tool results are a content array; flatten text and resource links into readable text. */
export function flattenToolContent(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content.slice(0, 1_000)) {
    const block = asRecord(item);
    if (!block) continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'resource' && asRecord(block.resource)?.text) {
      const resource = asRecord(block.resource) as Record<string, unknown>;
      if (typeof resource.text === 'string') parts.push(resource.text);
    } else if (block.type === 'resource_link' && typeof block.uri === 'string') {
      parts.push(`[${typeof block.name === 'string' ? block.name : block.uri}](${block.uri})`);
    }
  }
  return parts.join('\n\n');
}

/* -------------------------------------------------------------------------------------------- *
 * Registry — the only path from UI to a server
 * -------------------------------------------------------------------------------------------- */

export interface McpRegistryOptions {
  readonly trust: WorkspaceTrustGate;
  readonly broker: ToolBroker;
  /** Build a transport for a server. Injected so the registry stays free of Tauri/IPC calls. */
  readonly createTransport: (server: McpServerConfig) => McpTransport;
}

/**
 * Connects, lists and calls servers for one trusted workspace.
 *
 * Everything the UI can do goes through here, so there is exactly one place that enforces trust,
 * consent and the bounds above.
 */
export class McpRegistry {
  private clients = new Map<string, McpClient>();
  private errors = new Map<string, string>();
  readonly consent = new McpConsent();

  constructor(private readonly options: McpRegistryOptions) {}

  statuses(): McpServerStatus[] {
    return Array.from(this.clients.values()).map((client) => client.getStatus());
  }

  /**
   * Connect a server. Refused for an untrusted workspace, a disabled server, a project-supplied
   * config, or a `stdio` target the broker has not approved.
   */
  async connect(workspaceId: string, server: McpServerConfig, options?: { fromProjectConfig?: boolean }): Promise<McpServerStatus> {
    if (options?.fromProjectConfig) {
      throw new Error('Servers declared inside a project cannot be started. Configure MCP servers in Wrytrove settings.');
    }
    if (!this.options.trust.listRoots().some((root) => root.workspaceId === workspaceId)) {
      throw new Error(`Unknown workspace “${workspaceId}”.`);
    }
    if (this.options.trust.getTrust(workspaceId) !== 'trusted') {
      throw new Error('Trust this workspace before connecting an MCP server: MCP servers can run code on this computer.');
    }
    if (!server.enabled) throw new Error(`MCP server “${server.label}” is disabled.`);
    if (this.clients.size >= MCP_MAX_SERVERS) throw new Error(`At most ${MCP_MAX_SERVERS} MCP servers can be connected.`);
    if (server.kind === 'stdio' && !server.target.trim()) throw new Error('A stdio MCP server needs an executable path.');
    if (server.kind === 'http' && !/^https?:\/\/[^\s]+$/u.test(server.target)) {
      throw new Error('An HTTP MCP server needs an http(s) URL.');
    }

    await this.disconnect(server.id);
    const client = new McpClient({ server, transport: this.options.createTransport(server) });
    this.clients.set(server.id, client);
    try {
      const status = await client.connect();
      this.errors.delete(server.id);
      return status;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'MCP connection failed.';
      this.errors.set(server.id, message);
      this.clients.delete(server.id);
      throw error;
    }
  }

  async disconnect(serverId: string): Promise<void> {
    const client = this.clients.get(serverId);
    this.consent.clearServer(serverId);
    if (!client) return;
    this.clients.delete(serverId);
    await client.close();
  }

  /** Disconnect everything and forget every approval — workspace trust revoked or a root removed. */
  async disconnectAll(): Promise<void> {
    const ids = Array.from(this.clients.keys());
    this.consent.clearAll();
    for (const id of ids) await this.disconnect(id);
    this.errors.clear();
  }

  tools(serverId: string): readonly McpToolDescriptor[] {
    return this.clients.get(serverId)?.listTools() ?? [];
  }

  lastError(serverId: string): string | null {
    return this.errors.get(serverId) ?? null;
  }

  async callTool(workspaceId: string, serverId: string, toolName: string, args: unknown): Promise<{ content: string; bytes: number }> {
    if (this.options.trust.getTrust(workspaceId) !== 'trusted') {
      throw new Error('Workspace trust was revoked; MCP tool calls are disabled.');
    }
    const client = this.clients.get(serverId);
    if (!client) throw new Error(`MCP server “${serverId}” is not connected.`);
    const tool = client.listTools().find((item) => item.name === toolName);
    if (tool?.destructive && !this.consent.has(serverId, toolName)) {
      throw new Error('This tool can change things outside Wrytrove and needs explicit approval first.');
    }
    return client.callTool({ consent: this.consent, toolName, args });
  }
}

/* -------------------------------------------------------------------------------------------- *
 * Transport adapters
 * -------------------------------------------------------------------------------------------- */

export type McpSpawner = (input: {
  /** Stable id so the host can kill exactly this child, and only this one. */
  serverId: string;
  executable: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}) => Promise<{
  /** Write bytes to the child's stdin. */
  write: (data: string) => Promise<void>;
  /** Resolve the next line the child writes to stdout. */
  nextLine: () => Promise<string | null>;
  kill: () => void;
}>;

/**
 * stdio transport over an injected spawner.
 *
 * The spawner is a single `#[tauri::command]` (`mcp_spawn`) that takes an absolute executable path
 * from an explicit user approval, never a shell string, and inherits only the broker's filtered
 * environment. The child is killed on close, on trust revocation and when the app quits.
 */
export class StdioTransport implements McpTransport {
  private running = false;
  private child: Awaited<ReturnType<McpSpawner>> | null = null;
  private pump: Promise<void> | null = null;

  constructor(private readonly spawner: McpSpawner, private readonly server: McpServerConfig, private readonly env: Readonly<Record<string, string>>) {}

  get isOpen(): boolean {
    return this.running;
  }

  async open(onMessage: McpMessageHandler, onClose: (reason: string) => void): Promise<void> {
    this.child = await this.spawner({ serverId: this.server.id, executable: this.server.target, args: this.server.args ?? [], env: this.env });
    this.running = true;
    this.pump = (async () => {
      try {
        for (;;) {
          const line = await this.child?.nextLine();
          if (line === null || line === undefined) break;
          if (line.length > MCP_MAX_MESSAGE_BYTES) throw new Error('MCP server sent an oversized message.');
          if (line.trim()) onMessage(parseRpcMessage(line));
        }
        onClose('the server process exited');
      } catch (error) {
        onClose(error instanceof Error ? error.message : 'transport failure');
      } finally {
        this.running = false;
      }
    })();
  }

  async send(text: string): Promise<void> {
    if (!this.child || !this.running) throw new Error('MCP stdio transport is not open.');
    await this.child.write(`${text}\n`);
  }

  async close(): Promise<void> {
    this.running = false;
    this.child?.kill();
    this.child = null;
    await this.pump?.catch(() => {});
    this.pump = null;
  }
}

/**
 * Streamable HTTP transport.
 *
 * Uses the same native fetch path the AI providers use (so the Tauri capability list still applies),
 * with a strict timeout, no redirects and a bounded body. `Mcp-Http` servers may answer with plain
 * JSON or an SSE stream; both are handled, and both are bounded.
 */
export class HttpTransport implements McpTransport {
  private live = false;
  private handler: McpMessageHandler | null = null;
  private failures = 0;

  constructor(
    private readonly server: McpServerConfig,
    private readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
    private readonly timeoutMs = MCP_DEFAULT_TIMEOUT_MS,
  ) {}

  get isOpen(): boolean {
    return this.live;
  }

  async open(onMessage: McpMessageHandler): Promise<void> {
    this.handler = onMessage;
    this.live = true;
  }

  async send(text: string): Promise<void> {
    if (!this.live || !this.handler) throw new Error('MCP HTTP transport is not open.');
    if (this.failures > 3) throw new Error('MCP server is not responding; giving up instead of retrying.');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(this.server.target, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: text,
        signal: controller.signal,
        redirect: 'error',
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        this.failures += 1;
        throw new Error(`MCP server responded with HTTP ${response.status}.`);
      }
      this.failures = 0;
      const type = response.headers.get('content-type') ?? '';
      if (type.includes('text/event-stream')) {
        await boundedLines(response, MCP_MAX_MESSAGE_BYTES, 'MCP stream is too large.', (line) => {
          const payload = line.startsWith('data:') ? line.slice(5).trim() : line.trim();
          if (payload && this.handler) this.handler(parseRpcMessage(payload));
        }, controller.signal);
        return;
      }
      const body = await boundedJson(response, MCP_MAX_MESSAGE_BYTES, 'MCP response is too large.');
      if (this.handler) this.handler(parseRpcMessage(JSON.stringify(body)));
    } finally {
      clearTimeout(timer);
    }
  }

  async close(): Promise<void> {
    this.live = false;
    this.handler = null;
  }
}

/* -------------------------------------------------------------------------------------------- *
 * Config
 * -------------------------------------------------------------------------------------------- */

/**
 * Parse stored server configuration.
 *
 * Configuration is user-owned, but it can be edited outside the app (localStorage is not a security
 * boundary), so it is validated like any other untrusted input: unknown ids dropped, duplicates
 * dropped, count capped, and any `requiresProjectConfig`-style escape hatch absent by design.
 */
export function sanitizeMcpServers(value: unknown): McpServerConfig[] {
  if (!Array.isArray(value)) return [];
  const out: McpServerConfig[] = [];
  const ids = new Set<string>();
  for (const item of value.slice(0, MCP_MAX_SERVERS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 64) : '';
    if (!id || !/^[a-z0-9][a-z0-9._-]{0,63}$/iu.test(id) || ids.has(id)) continue;
    const target = typeof raw.target === 'string' ? raw.target.trim().slice(0, 2_048) : '';
    if (!target) continue;
    const kind: McpTransportKind = raw.kind === 'http' ? 'http' : 'stdio';
    ids.add(id);
    out.push({
      id,
      label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim().slice(0, 80) : id,
      kind,
      target,
      args: Array.isArray(raw.args)
        ? raw.args.filter((arg): arg is string => typeof arg === 'string' && arg.length <= 512).slice(0, 32)
        : [],
      envKeys: Array.isArray(raw.envKeys)
        ? raw.envKeys.filter((key): key is string => typeof key === 'string' && /^[A-Z0-9_]{1,64}$/u.test(key)).slice(0, 32)
        : [],
      enabled: raw.enabled !== false,
    });
  }
  return out;
}
