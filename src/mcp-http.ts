/**
 * mcp-http — the rules for reaching an HTTP MCP server, with no I/O.
 *
 * ## Why this exists
 *
 * The desktop build can only fetch endpoints compiled into its Tauri capability file. That is a real
 * guarantee (a hostile page in the webview cannot reach a host that is not on the list) but it also
 * means an HTTP MCP server on any other host can never work, and "failed to fetch" is the only
 * explanation a user ever gets.
 *
 * Making the list dynamic is a consent and audit change, not a containment change, and the doc says
 * so plainly: `docs/MCP-HTTP-ALLOWLIST-DESIGN.md`. What this module owns is the arithmetic that must
 * never be done loosely — deciding whether a URL belongs to an origin the user actually approved.
 *
 * ## The rules encoded here
 *
 *  * An origin is `scheme://host:port`, exactly. Two spellings of the same origin must normalise to
 *    one string, and two *different* origins must never compare equal.
 *  * Only `http` and `https`. No `file:`, no `ws:`, no schemes that a browser might resolve oddly.
 *  * No userinfo: `http://user:pass@host` is rejected rather than silently stripped, because the
 *    visible host and the connected host would differ and that is how allow-lists get bypassed.
 *  * No path, query or fragment in an origin: approval is for a service, not one URL.
 *  * A default port is written explicitly (`:80` for http, `:443` for https) so `example.com` and
 *    `example.com:443` cannot both exist as separate approvals for the same place.
 *  * `localhost` and `127.0.0.1` are *different* origins and are not interchangeable. Treating them
 *    as equal is a guess about the resolver; the UI can offer both, and the user picks.
 */

/** Origins are compared as strings, so the parser is the only thing that may build one. */
export type McpOrigin = string;

/** The same ceilings the stdio transport uses, so one server cannot be cheap in one mode. */
export const MCP_HTTP_MAX_HOSTS = 16;
export const MCP_HTTP_MAX_URL_BYTES = 2_048;
export const MCP_HTTP_MAX_REQUEST_BYTES = 512 * 1024;
export const MCP_HTTP_MAX_RESPONSE_BYTES = 256 * 1024;
export const MCP_HTTP_TIMEOUT_MS = 30_000;

/** Only these reach a network; anything else is a scheme we have no business speaking. */
const ALLOWED_SCHEMES = new Set(['http', 'https']);
const DEFAULT_PORTS: Readonly<Record<string, string>> = { http: '80', https: '443' };

export interface McpOriginFacts {
  readonly origin: McpOrigin;
  readonly scheme: 'http' | 'https';
  readonly host: string;
  readonly port: string;
  /** True for loopback and private ranges: the request reaches this machine or its network. */
  readonly local: boolean;
}

export type McpOriginProblem =
  | 'empty'
  | 'unparseable'
  | 'scheme'
  | 'credentials'
  | 'no-host'
  | 'not-an-origin';

export type McpOriginResult =
  | { readonly ok: true; readonly facts: McpOriginFacts }
  | { readonly ok: false; readonly problem: McpOriginProblem };

/**
 * Loopback, link-local, and the RFC 1918 / unique-local ranges.
 *
 * This is not a security decision — a local MCP server is the main use case and must be allowed.
 * It is a *disclosure* decision: the panel tells the user when an approved origin reaches something
 * on their own machine or network rather than the public internet, because those are the requests
 * that can touch an unauthenticated local service.
 */
function isLocalHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower === '[::1]' || lower === '::1') return true;
  if (lower.startsWith('127.') || lower === '0.0.0.0') return true;
  if (lower.startsWith('10.') || lower.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./u.test(lower)) return true;
  // IPv6 unique-local (fc00::/7) and link-local (fe80::/10), as written in a URL.
  if (/^\[f[cd][0-9a-f]{2}:/iu.test(lower) || /^\[fe[89ab][0-9a-f]:/iu.test(lower)) return true;
  if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  return false;
}

/**
 * Parse a URL or origin into the identity an approval is keyed by.
 *
 * Accepts a bare origin (`http://127.0.0.1:9000`) and a full URL (`http://127.0.0.1:9000/mcp`), and
 * returns the same facts for both: the user approves a service, and which path a particular server
 * happens to live at is not part of that identity.
 */
export function parseMcpOrigin(input: unknown): McpOriginResult {
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return { ok: false, problem: 'empty' };
  if (text.length > MCP_HTTP_MAX_URL_BYTES) return { ok: false, problem: 'unparseable' };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, problem: 'unparseable' };
  }

  const scheme = url.protocol.replace(/:$/u, '').toLowerCase();
  if (!ALLOWED_SCHEMES.has(scheme)) return { ok: false, problem: 'scheme' };
  // `URL` parses `http://user:pass@host` happily and hides the credentials in `username`/`password`.
  // Reject instead of stripping: what the user typed and what we would connect to must agree.
  if (url.username || url.password) return { ok: false, problem: 'credentials' };
  if (!url.hostname) return { ok: false, problem: 'no-host' };

  const host = url.hostname.toLowerCase();
  // An explicit `:0` or an out-of-range port would silently become the default. `URL` already
  // normalises a default port away, so an empty `port` here means "the scheme's default".
  const port = url.port || DEFAULT_PORTS[scheme];

  return { ok: true, facts: { origin: `${scheme}://${host}:${port}`, scheme: scheme as 'http' | 'https', host, port, local: isLocalHost(host) } };
}

/** Why a particular request URL may not be sent to an approved origin. */
export type McpRequestProblem =
  | McpOriginProblem
  | 'origin-not-approved'
  | 'too-long'
  | 'method'
  | 'body-too-large';

export type McpRequestCheck =
  | { readonly ok: true; readonly facts: McpOriginFacts; readonly url: string }
  | { readonly ok: false; readonly problem: McpRequestProblem };

export interface McpRequestInput {
  readonly url: string;
  readonly method: string;
  readonly bodyBytes: number;
  /** Origins the user has approved, as returned by `sanitizeMcpHttpHosts`. */
  readonly approved: readonly McpOrigin[];
}

/**
 * Decide whether one HTTP request may leave the app.
 *
 * Order matters: the URL is validated first so a malformed input never reaches the comparison, and
 * the approval check is an exact string match against the normalised origin — never a prefix, never
 * a substring, never a hostname suffix. `https://example.com.evil.test` must not match
 * `https://example.com`, and the only way to guarantee that is to compare whole origins.
 */
export function checkMcpRequest(input: McpRequestInput): McpRequestCheck {
  const parsed = parseMcpOrigin(input.url);
  if (!parsed.ok) return { ok: false, problem: parsed.problem };
  if (input.url.length > MCP_HTTP_MAX_URL_BYTES) return { ok: false, problem: 'too-long' };
  const method = input.method.toUpperCase();
  // MCP over HTTP is a POST per request (GET only for the server's own discovery), and neither
  // carries credentials. Anything else is not a request this client makes.
  if (method !== 'POST' && method !== 'GET') return { ok: false, problem: 'method' };
  if (!Number.isFinite(input.bodyBytes) || input.bodyBytes < 0 || input.bodyBytes > MCP_HTTP_MAX_REQUEST_BYTES) {
    return { ok: false, problem: 'body-too-large' };
  }
  if (!input.approved.includes(parsed.facts.origin)) return { ok: false, problem: 'origin-not-approved' };
  return { ok: true, facts: parsed.facts, url: input.url };
}

export interface McpHttpHostRecord {
  readonly origin: McpOrigin;
  /** Short user-supplied label; the origin is what is enforced. */
  readonly label: string;
  /** Local origins are disclosed in the UI because they reach this machine or its network. */
  readonly local: boolean;
}

export type McpHttpHostProblem = McpOriginProblem | 'duplicate' | 'too-many';

export interface McpHttpHostResult {
  readonly hosts: McpHttpHostRecord[];
  /** Entries that were dropped, with the reason, so the panel can say what happened. */
  readonly rejected: { readonly input: string; readonly problem: McpHttpHostProblem }[];
}

/**
 * Sanitise a stored allow-list.
 *
 * Follows the same contract as `sanitizeMcpServers`: what survives loading is what the app will act
 * on, duplicates collapse to one approval, and nothing is silently repaired into something the user
 * did not type. The cap is enforced *after* normalisation so a list of twelve spellings of one
 * origin cannot consume the budget.
 */
export function sanitizeMcpHttpHosts(value: unknown): McpHttpHostResult {
  const rejected: { input: string; problem: McpHttpHostProblem }[] = [];
  const hosts: McpHttpHostRecord[] = [];
  if (!Array.isArray(value)) return { hosts, rejected };

  const seen = new Set<McpOrigin>();
  for (const raw of value) {
    const record = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    const candidate = typeof raw === 'string' ? raw : record?.origin;
    const text = typeof candidate === 'string' ? candidate : '';
    const parsed = parseMcpOrigin(text);
    if (!parsed.ok) {
      rejected.push({ input: text, problem: parsed.problem });
      continue;
    }
    if (seen.has(parsed.facts.origin)) {
      rejected.push({ input: text, problem: 'duplicate' });
      continue;
    }
    if (hosts.length >= MCP_HTTP_MAX_HOSTS) {
      rejected.push({ input: text, problem: 'too-many' });
      continue;
    }
    const label = typeof record?.label === 'string' && record.label.trim()
      ? record.label.trim().slice(0, 80)
      : parsed.facts.origin;
    seen.add(parsed.facts.origin);
    hosts.push({ origin: parsed.facts.origin, label, local: parsed.facts.local });
  }
  return { hosts, rejected };
}

/** User-facing explanation for each refusal, so the panel never shows a bare code. */
export function describeMcpRequestProblem(problem: McpRequestProblem | McpOriginProblem): string {
  switch (problem) {
    case 'empty': return 'Enter a URL such as http://127.0.0.1:9000.';
    case 'unparseable': return 'That is not a URL this app can read.';
    case 'scheme': return 'Only http and https servers can be added.';
    case 'credentials': return 'Remove the username and password from the URL; Wrytrove sends no credentials.';
    case 'no-host': return 'The URL has no host name.';
    case 'not-an-origin': return 'Enter a server address without a path.';
    case 'origin-not-approved': return 'This server’s address is not in the approved list. Add it in Settings → AI tools (MCP).';
    case 'too-long': return 'That URL is too long.';
    case 'method': return 'MCP servers are contacted with POST or GET only.';
    case 'body-too-large': return `A single MCP request is limited to ${Math.round(MCP_HTTP_MAX_REQUEST_BYTES / 1024)} KiB.`;
  }
}
