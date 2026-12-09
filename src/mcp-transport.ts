/**
 * mcp-transport — the two webview-side transport adapters.
 *
 * `src/mcp.ts` holds every rule (framing, consent, trust, bounds) and no I/O. This file is only the
 * I/O: it turns the abstract transports into `invoke` calls and a `fetch`, and it is the one place
 * that knows the Tauri command names.
 *
 * A browser preview has no native process and no native fetch, so both factories return `null`
 * there. The settings panel uses that to say "requires the desktop app" instead of showing a
 * connect button that cannot work.
 */
import { invoke } from '@tauri-apps/api/core';
import { fetch as nativeFetch } from '@tauri-apps/plugin-http';
import { HttpTransport, StdioTransport, type McpServerConfig, type McpSpawner, type McpTransport } from './mcp';
import { checkMcpRequest, describeMcpRequestProblem, parseMcpOrigin, type McpOrigin } from './mcp-http';
import { desktop } from './platform';

/**
 * Spawner over the `mcp_spawn` / `mcp_write` / `mcp_read_line` / `mcp_stop` commands.
 *
 * `mcp_read_line` is one blocking read per call. Serialising it here (a promise chain) keeps the
 * protocol in order: MCP allows one response per request, and a webview that issued two concurrent
 * reads would reorder the frames.
 */
export function createNativeSpawner(): McpSpawner {
  let queue: Promise<unknown> = Promise.resolve();
  return async (input) => {
    const spawned = await invoke<{ serverId: string; pid: number }>('mcp_spawn', {
      input: {
        serverId: input.serverId ?? '',
        executable: input.executable,
        args: [...input.args],
        env: { ...input.env },
      },
    }).catch((error: unknown) => {
      throw new Error(typeof error === 'string' ? error : 'The desktop app refused to start the MCP server.');
    });

    return {
      write: async (data: string) => {
        await invoke('mcp_write', { serverId: spawned.serverId, data });
      },
      nextLine: () => {
        const next = queue.then(() => invoke<string | null>('mcp_read_line', { serverId: spawned.serverId }));
        // Keep the chain alive after a rejection, otherwise one failed read stops every later one.
        queue = next.catch(() => null);
        return next as Promise<string | null>;
      },
      kill: () => {
        void invoke('mcp_stop', { serverId: spawned.serverId }).catch(() => {});
      },
    };
  };
}

/**
 * Transport factories for the registry.
 *
 * The stdio factory passes only the keys the user listed for this server; `mcp_stdio` filters them
 * against its own allow-list again. Neither side trusts the other.
 */
export function createMcpTransportFactory(approvedOrigins: readonly McpOrigin[] = []): ((server: McpServerConfig) => McpTransport) | null {
  if (!desktop) return null;
  return (server) => {
    if (server.kind === 'http') {
      // The desktop build only reaches endpoints compiled into its capability file, so a request to
      // any other origin fails inside the plugin with "failed to fetch" — true, useless, and it
      // looked like a bug. Checking the approved list first turns that into a sentence that says
      // which address is missing and where to add it. It is not the security boundary: the plugin
      // scope and the CSP `connect-src` are, and both still refuse anything they do not list.
      return new HttpTransport(server, (url, init) => {
        const bodyBytes = typeof init.body === 'string' ? new TextEncoder().encode(init.body).length : 0;
        const check = checkMcpRequest({
          url,
          method: String(init.method ?? 'POST'),
          bodyBytes,
          approved: approvedOrigins,
        });
        if (!check.ok) throw new Error(describeMcpRequestProblem(check.problem));
        return nativeFetch(url, init);
      });
    }
    const spawner = createNativeSpawner();
    const env: Record<string, string> = {};
    for (const key of server.envKeys ?? []) env[key] = '';
    return new StdioTransport(spawner, server, env);
  };
}

/**
 * The origin a configured HTTP server points at, normalised for display.
 *
 * Returns `null` for anything the parser refuses, so the panel can say "that address is not valid"
 * rather than showing a half-parsed origin that would not be the thing actually contacted.
 */
export function describeHttpServerOrigin(server: McpServerConfig): string | null {
  if (server.kind !== 'http') return null;
  const parsed = parseMcpOrigin(server.target);
  return parsed.ok ? parsed.facts.origin : null;
}

export interface McpDiagnostics {
  readonly running: boolean;
  readonly runningCount: number;
  readonly stderr: readonly string[];
}

/** Stderr tail for one server, shown in the panel when a tool call fails. */
export async function readMcpDiagnostics(serverId: string): Promise<McpDiagnostics | null> {
  if (!desktop) return null;
  try {
    const result = await invoke<{ running: boolean; runningCount: number; stderr: string[] }>('mcp_status', { serverId });
    return { running: !!result.running, runningCount: Number(result.runningCount) || 0, stderr: Array.isArray(result.stderr) ? result.stderr.slice(0, 64) : [] };
  } catch {
    return null;
  }
}

/** Stop every child process — called when workspace trust is revoked or a root is removed. */
export async function stopAllMcpServers(serverIds: readonly string[]): Promise<void> {
  if (!desktop) return;
  await Promise.all(serverIds.map((serverId) => invoke('mcp_stop', { serverId }).catch(() => {})));
}
