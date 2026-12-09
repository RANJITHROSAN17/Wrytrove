# MCP AI integration — design, guarantees and verification

Status: **implemented** in this branch (0.6.0). Unit-tested here; the Rust half is written but not
compiled in this environment (no Rust toolchain — see "What could not be verified").

## Why MCP, and why this shape

MCP is a protocol for connecting tools and data to a model; it is **not** an AI provider. Wrytrove
already had two providers (local Ollama, Arena cloud) behind a no-silent-fallback adapter and a
resource broker (`src/tool-broker.ts`) that could supervise a process but had no protocol on top of
it. Users of comparable editors now expect "let the assistant search my notes and call my tooling",
so the gap was real — but MCP servers execute code, and the specification itself says so. The design
therefore optimises for **a person deciding**, not for autonomy:

| Decision | Rule | Where |
| --- | --- | --- |
| Nothing runs without a trusted workspace | `McpRegistry.connect` refuses an untrusted root; a project file can never start a server | `src/mcp.ts` |
| Every tool needs approval, per server, per tool | Session-only `McpConsent`; revoked on disconnect, trust loss, folder removal and app exit | `src/mcp.ts` |
| One call, then a human decides | The model may request exactly one tool; Wrytrove shows the exact arguments; the result comes back as labelled untrusted data and there is no second tool turn | `src/mcp-tools.ts` |
| No shell, ever | `mcp_spawn` takes an absolute existing file, separate argv, a filtered environment, no PATH lookup, no `sh -c`; the CI audit fails if a shell plugin appears | `src-tauri/src/mcp_stdio.rs`, `scripts/security-audit.mjs` |
| Every response is bounded | 512 KiB per frame, 256 KiB per tool result, 30 s per request, 8 KiB argument cap, 40 tools in the catalog, 1 500 chars of schema per tool | `src/mcp.ts`, `src/mcp-tools.ts` |
| Failures are reported, never papered over | A failed handshake, timeout, HTTP error or oversized frame is surfaced with the server's own stderr tail | `src/mcp.ts`, `src/workbench.ts` |

## Components

- **`src/mcp.ts`** — protocol only: JSON-RPC 2.0 framing and validation, `initialize` →
  `notifications/initialized` → `tools/list`, `tools/call`, `ping`/`roots/list` answers (everything
  else refused with `-32601`), tool-list normalisation, consent store, registry with the trust gate,
  and the two transport adapters.
- **`src/mcp-transport.ts`** — the only file that knows Tauri command names or does fetch. Returns
  `null` in a browser preview so the UI can say "desktop only" instead of failing obscurely.
- **`src/mcp-tools.ts`** — the human-in-the-loop protocol as pure functions: catalog rendering,
  strict single-request parsing, the approval dialog text, and the follow-up prompt.
- **`src-tauri/src/mcp_stdio.rs`** — process supervision: absolute-path validation, environment
  allow-list, one process per id, bounded line reads, drained stderr ring buffer, kill on
  stop/exit/trust loss.
- **`src-tauri/src/lib.rs`** — five thin commands (`mcp_spawn`, `mcp_write`, `mcp_read_line`,
  `mcp_stop`, `mcp_status`), registered in `generate_handler!` **and** `build.rs`, and granted only
  to the `main` webview in `capabilities/default.json`.
- **Settings → AI tools (MCP)** — add/remove a server, connect/disconnect, per-tool checkboxes that
  show each tool's self-reported risk, and a plain-language warning when no root is trusted.
- **Ask this document** — approved tools are offered as a catalog; if the model asks for one, the
  approval dialog shows the exact JSON arguments, the tool runs, and the result returns fenced and
  labelled as data.

## Transport reality, stated plainly

- **stdio** is fully supported on desktop. It needs the five new commands above; anything else is
  denied by capability.
- **HTTP** reuses `tauri-plugin-http`, whose capability is an exact allow-list (currently six URLs).
  A user-supplied MCP URL will be **blocked by that allow-list** until it is added there. That is a
  deliberate tension: the alternative — a wildcard `https:*` — would remove the only static
  guarantee that Wrytrove talks to a known set of hosts. The honest position is: HTTP MCP works for
  the hosts in the allow-list, and adding an arbitrary host is an explicit, reviewed change. This is
  the one area where "the best in all areas" is capped by a security property the project has chosen
  to keep.
- **Browser preview**: no MCP at all, and the panel says so.

## Verification

`tests/mcp.test.ts` (22 tests) and `tests/mcp-tools.test.ts` (9 tests) cover:

- framing: result/error/notification parsing, non-2.0 rejection, missing ids, malformed JSON, size cap
- discovery: invalid names dropped, duplicates dropped, missing annotations treated as *unsafe*,
  schema and tool-count caps
- handshake order, failure reporting, request timeout
- consent: per server, per tool, revocation, grant cap
- registry: untrusted refusal, project-config refusal, unknown workspace, target validation, server
  cap, failure recording and clean reconnect, revocation on trust loss
- transports: stdio line pumping and exit reporting, filtered environment, no shell string; HTTP
  JSON and SSE bodies, `redirect: 'error'`, HTTP error surfacing
- tool loop: one request only, unapproved tools ignored, oversized arguments refused, approval text
  showing exact arguments and risk flags, tool output labelled untrusted and truncated
- config: sanitisation, and that consent is never persisted

Static gates: `npm run audit:static` now also fails if the shell plugin is added, if a broad
`shell:`/`process:`/`mcp:*` permission appears, or if the stdio module gains a shell invocation.

## What could not be verified here

- **Rust does not compile in this sandbox** (no `cargo`/`rustc`). `mcp_stdio.rs` and the `lib.rs`
  wiring have unit tests written but unrun; they must be built and `cargo test`ed on Windows and
  Linux before release.
- No end-to-end run against a real MCP server: the sandbox has no desktop webview and no Playwright
  browser binary. The transports are therefore proven against fakes, not processes.
- The HTTP allow-list limitation above is a design constraint, not a tested path.
