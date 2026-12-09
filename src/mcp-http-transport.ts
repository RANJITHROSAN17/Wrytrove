/**
 * The HTTP MCP transport's I/O: `invoke` instead of `fetch`.
 *
 * The webview cannot reach an arbitrary HTTP MCP endpoint — tauri-plugin-http's capability scope and
 * the CSP `connect-src` directive both refuse it — so the request leaves from Rust and the response
 * arrives over IPC. `docs/MCP-HTTP-ALLOWLIST-DESIGN.md` explains why that is the only workable shape.
 *
 * What stays here is the part that must be *shared* with the rest of the app: the MCP framing and
 * consent rules live in `src/mcp.ts`, and this module does not duplicate them. The native command is
 * handed a pre-normalised origin and a path, never a URL it composed.
 */
import { invoke } from '@tauri-apps/api/core';
import { describeMcpRequestProblem, parseMcpOrigin, type McpOrigin } from './mcp-http';

/** Paths are taken from the server's configured target; the origin comes from the approval list. */
export function splitServerTarget(target: string): { origin: McpOrigin; path: string } | null {
  const parsed = parseMcpOrigin(target);
  if (!parsed.ok) return null;
  let path = '/';
  try {
    const url = new URL(target);
    // A query string is part of where the server lives, so it stays with the path.
    path = `${url.pathname || '/'}${url.search}` || '/';
  } catch {
    return null;
  }
  // `new URL()` resolves `/../admin` to `/admin` while parsing, so the segments are already gone by
  // the time the path is read. The raw text is the only place that intent is still visible, and a
  // target that tried to traverse is a configuration mistake worth refusing rather than silently
  // rewriting into a different endpoint.
  const rawPath = target.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/iu, '').split(/[?#]/u)[0];
  if (rawPath.split('/').some((segment) => segment === '..' || segment === '.')) return null;
  // A path the Rust side would refuse must not be sent hopefully.
  if (!path.startsWith('/') || path.split(/[/?#]/u).some((segment) => segment === '..' || segment === '.')) return null;
  return { origin: parsed.facts.origin, path };
}

/**
 * The approved origins, as stored by the native side.
 *
 * An error here is not treated as "nothing approved": the IPC layer reports it and the caller shows
 * it, because silently falling back to an empty list would look like the user's approvals vanished.
 */
export async function listApprovedHttpHosts(): Promise<string[]> {
  return invoke<string[]>('mcp_http_hosts');
}

export async function approveHttpHost(origin: string): Promise<string[]> {
  const parsed = parseMcpOrigin(origin);
  if (!parsed.ok) throw new Error(describeMcpRequestProblem(parsed.problem));
  return invoke<string[]>('mcp_http_approve', { origin: parsed.facts.origin });
}

export async function forgetHttpHost(origin: string): Promise<string[]> {
  const parsed = parseMcpOrigin(origin);
  if (!parsed.ok) throw new Error(describeMcpRequestProblem(parsed.problem));
  return invoke<string[]>('mcp_http_forget', { origin: parsed.facts.origin });
}

/**
 * One JSON-RPC frame to one endpoint.
 *
 * The origin is split out of the configured target here rather than passed through, so a caller
 * cannot hand this function a URL that bypasses the native shape check.
 */
export async function postMcpFrame(target: string, frame: string): Promise<string> {
  const split = splitServerTarget(target);
  if (!split) {
    throw new Error('This MCP server’s address is not a valid http(s) origin with a path.');
  }
  const text = await invoke<string>('mcp_http_request', {
    origin: split.origin,
    path: split.path,
    frame,
  });
  return text;
}
