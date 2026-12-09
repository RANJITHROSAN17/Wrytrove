# HTTP MCP servers: a runtime allow-list — design

Status: **design only**. The pure decision logic is implemented and tested
(`src/mcp-http.ts`, `tests/mcp-http.test.ts`). The native command and the settings UI are **not**
implemented here, and this document is explicit about why and what it would take.

## The problem, stated honestly

An HTTP MCP server only works today if its endpoint is compiled into
`src-tauri/capabilities/default.json`. The permitted list is:

```
http://127.0.0.1:11434/api/generate     (Ollama)
http://127.0.0.1:11434/api/tags
http://127.0.0.1:2700/api/v1/recognize  (speech)
http://127.0.0.1:5000/inference
http://127.0.0.1:8080/v1/audio/transcriptions
https://api.arena.ai/v1/chat/completions
```

None of those is an MCP endpoint. So the HTTP transport that `src/mcp.ts` implements cannot currently
reach *any* server, and the user sees `failed to fetch`. The settings form used to suggest
`127.0.0.1:9000`, which made this worse by looking like it should work.

That static list is not accidental. `scripts/security-audit.mjs` pins it, and the pin is a real
guarantee: the webview cannot be talked into fetching a host that is not on the list, so a script
injection that reaches the renderer still cannot exfiltrate to `attacker.example`.

## There are two walls, not one

Worth stating because the first design draft missed it:

1. **The Tauri HTTP plugin scope**, enforced in Rust by `tauri-plugin-http` before the request leaves
   the process.
2. **The CSP `connect-src` directive**, enforced by the webview. `tauri.conf.json` lists
   `connect-src ipc: http://ipc.localhost http://127.0.0.1:8080 http://127.0.0.1:5000 http://127.0.0.1:2700`
   and `index.html` has its own copy for the browser build.

A runtime allow-list that only widened the plugin scope would still be blocked by CSP. Any design
that wants arbitrary servers must therefore reach the network through a **native command** whose
result is delivered over IPC — `ipc:` and `http://ipc.localhost` are already permitted, and a command
response is not a `connect-src` subject at all.

## What the design gives up, and what it keeps

Give up: *the renderer can only reach endpoints we know about.* That guarantee cannot survive this
feature; it is the feature.

Keep:

- **No free-form requests.** The webview never supplies a method, header or URL to a generic
  fetcher. It supplies a *server id* the user configured and a JSON-RPC frame. The command builds
  the request itself.
- **Exact-origin matching.** Approval is `scheme://host:port` compared as a whole string. No prefix,
  no suffix, no regex — `https://notes.example.evil.test` does not match `https://notes.example`.
  This lives in `src/mcp-http.ts` and is tested, because it is the one place a mistake is silent.
- **An explicit, visible list.** The approved origins are shown in Settings with what they reach
  (`local` vs public), and removing one takes effect immediately.
- **The same bounds as stdio.** 16 servers, 512 KiB per request, 256 KiB per response, 30 s timeout,
  POST/GET only, no redirects.
- **Trust still gates connecting.** Approving an origin does not make a server connectable; the
  workspace must still be trusted and every tool still needs per-call approval.

## The threat model, stated so it can be argued with

| Threat | Before | With this design |
|---|---|---|
| Renderer compromised, exfiltrates to attacker host | Blocked by scope + CSP | **Possible** to any host the user approved; still blocked for any other host |
| Malicious MCP server returns huge/streaming data | n/a (could not connect) | Bounded by the command (256 KiB, no redirect follow) |
| Prompt injection makes the model call a hostile endpoint | n/a | The model can only name a *configured server id*; it cannot supply a URL |
| User approves a host that later becomes hostile | n/a | Same exposure as any allow-list; removal is one click, and the list is visible |
| Local unauthenticated service on the machine | Unreachable | Reachable if approved — this is the main legitimate use case, so the UI says "this reaches a service on this computer" |

The honest summary: **this converts a containment guarantee into a consent guarantee.** That is a
reasonable trade for a desktop editor whose whole point is connecting to local tooling, but it is a
trade, and the release notes must say so rather than presenting it as a pure improvement.

## The native half (not implemented)

```rust
// src-tauri/src/mcp_http.rs — the shape, not the code that ships yet.
const MAX_HOSTS: usize = 16;
const MAX_REQUEST_BYTES: usize = 512 * 1024;
const MAX_RESPONSE_BYTES: usize = 256 * 1024;

/// The approved origins, as normalised strings. Loaded from app data at startup, written on change.
pub fn approved() -> Vec<String>;
pub fn approve(origin: &str) -> Result<(), String>;
pub fn forget(origin: &str) -> Result<(), String>;

/// One JSON-RPC frame to one endpoint. The caller names a host *already in the list* and a path
/// on it; it cannot name a scheme, a port, or a host it did not get from `approved()`.
pub fn post_blocking(host: &str, path: &str, frame: &str) -> Result<String, String>;
```

### Why it is not written yet — the blocking constraint

The scheduled CI job runs `cargo test --lib --locked`, and `--locked` means a lockfile that already
resolves. A native HTTP client needs a dependency the lockfile does not carry as a direct
dependency with the features required (redirect control, timeouts, bounded body). `reqwest 0.12.28`
is in the tree only as `tauri-plugin-http`'s internal dependency, not as a crate this application can
name.

Writing it anyway would fail CI with a resolution error, and hand-editing `Cargo.lock` to add a
`[[package]]` for a direct dependency — updating the root package's `dependencies` list and every
affected reverse dependency — is exactly the class of change that broke the Windows build during the
advisory work (see the `form_urlencoded` note in `docs/FUNCTIONALITY-AUDIT-2026-12.md`). Doing that
without cargo to verify it would be guessing.

**The two viable routes:**

1. **Let cargo do it.** Add `reqwest` to `src-tauri/Cargo.toml` with the needed features and run
   `cargo update`/`cargo build` on a machine with the toolchain — then commit the resulting lockfile.
   CI already proves the Windows build.
2. **Reuse the plugin's client.** `tauri_plugin_http::reqwest` is re-exported (`pub use reqwest;`),
   but that only compiles when the plugin's `reqwest` features happen to include what the command
   needs. This needs verification with cargo, not with a lockfile diff.

Either way the sequencing is: **cargo-verified lockfile first, then the command, then the UI.**

## The UI half (not implemented)

Settings → AI tools (MCP) gains an "Approved addresses" list above the servers:

- Add: paste an origin or URL; `parseMcpOrigin` normalises it and `describeMcpRequestProblem`
  explains any refusal in words.
- Each row shows the origin, its label, and a badge: **This computer** (loopback), **Local network**
  (RFC 1918), or **Internet**. The badge is a disclosure, not a warning decoration.
- Remove: one click, immediate, with a toast that names what was removed.
- The list is capped at 16 with the cap stated in the UI, not discovered by failure.

The panel's existing copy already says an HTTP URL "is contacted directly"; the new copy must add
that approving an address lets the app talk to it from then on, and that this is why the list is
visible.

## Test plan for the remaining halves

The pure logic already has 15 tests covering normalisation, lookalike hosts, credentials, scheme
handling, caps and duplicate collapsing. What is still needed:

- **Rust unit tests** beside the command: an origin not in the list is refused; a listed origin with
  a different port is refused; the response is truncated at the cap; a 30 s timeout errors rather
  than hanging; killing the app leaves no half-open handle.
- **A `tests/tauri-commands.test.ts` entry** asserting the command is registered in
  `invoke_handler` and permitted in `capabilities/default.json` — the same static check the stdio
  path already has.
- **An `audit:static` rule** that the new command never accepts a URL from the webview. That is the
  one invariant which, if it slipped, would quietly restore the old risk while looking safe.
- **A browser test** that the settings list round-trips and that a removed origin stops working.

## Decision record

| Decision | Alternatives considered | Why |
|---|---|---|
| Native command, not widened plugin scope | Dynamic scope mutation | CSP is a second wall; a command bypasses both, so one mechanism governs all HTTP MCP traffic |
| Exact-origin matching | Hostname-only, or prefix matching | Port matters (`:9000` vs `:9443` are different services), and prefix matching is the classic bypass |
| Separate allow-list from server config | Approve implicitly when a server is added | Config and consent should be separable: removing a server should not silently leave network access behind |
| `localhost` ≠ `127.0.0.1` | Normalise both to one identity | It is a guess about the resolver; the UI can offer both and the user decides |
| Design doc + pure logic now, Rust later | Ship the whole feature | The lockfile cannot be changed safely without cargo, and an unverified HTTP command in a security boundary is the worst place to guess |
