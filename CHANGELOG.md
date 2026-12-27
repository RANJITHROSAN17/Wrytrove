# Changelog

## Unreleased — after 0.5.0

### Phase 3 Batch 4 — large-file editor benchmark

- **Large-file behavior is measured in the production editor** (`scripts/benchmark-large-editor.mjs`, `npm run benchmark:large-editor`, CI e2e job): open-to-editable and verified typing latency for a ~5 MB / 120,000-line document, a single 2 MB long line, and a multilingual document (CJK, emoji, combining marks, Arabic), plus jump-to-end responsiveness, in-editor find time-to-first-match, longtask accounting, and JS heap growth over 120 sustained keystrokes. Any verification failure fails the job.

### Phase 3 Batch 2 — bundle budget gate and startup baseline

- **Entry-chunk growth now fails CI** (`scripts/check-bundle-budget.mjs`): after the production build with manifest, entry JS must stay within 860 kB raw / 262 kB gzip (measured 811.2 / 246.8 kB after Batch 1), total JS within 2,400 kB, and Print / Export must remain a dynamic entry chunk. Raising a budget requires a documented reason in the product plan.
- **Repeatable startup floor** (`scripts/benchmark-startup.mjs`, `npm run benchmark:startup`): records production build time, dev/preview server cold start to first HTTP 200, and manifest asset sizes with optional JSON output. Sandbox baseline: build 7.3 s, dev ready ~0.34-0.44 s, preview ready ~0.22 s (Linux, Node 22, 2 CPUs — regression comparison only, not a product claim).
- **Recorded large-file and pure-path baselines**: full-file search over real 100 MiB / 500 MiB fixtures completed in 879 ms / 3,811 ms with ~16-19 MiB peak RSS growth (`npm run benchmark:large-file`); 20 MiB decode 18.3 ms mean and 5,000-file Quick Open ranking 3.9 ms (`npm run benchmark`).
- Browser cold-open and WebView2 measurements, plus Workbench/language-data lazy-loading candidates, remain tracked in `docs/PRODUCT-PLAN-2026-12-27.md` §3.

### Phase 2 Batch 2 — focus-aware commands, per-pane undo, honest save state

- **Toolbar, menu and palette commands now act on the pane you were typing in** (`src/main.ts`, `src/tab-ops.ts`): formatting, undo/redo, select-all, save, export and close resolve the last-focused editor pane instead of always hitting the primary editor. A toolbar click blurs both panes, so the target is remembered from the last pane that held focus — Bold clicked after selecting text in the split pane now formats the split pane.
- **Undo histories stay with their pane** (`src/main.ts`): edits made in the secondary pane are recorded in that document's history (forwarded user events), while an undo in the split pane reaches the document state as an external change mapped through its history rather than consuming the primary pane's undo stack. Closing the split and pressing Ctrl+Z undoes the last primary edit — never a split-pane edit — and each pane undoes/redoes its own work while open.
- **Autosave covers edits from either pane** (`src/main.ts`): passes run over the documents edited since the last pass (split-pane typing, background replace, switching away from a dirty tab), still refuse tabs with a detected external change, and re-queue a document edited again during its write.
- **Saved vs held is visible per tab** (`src/tab-ops.ts`, `src/main.ts`): tabs and the split header now distinguish saved-to-disk, held in local recovery, and recovery-unavailable, refreshed after each recovery journal pass.
- **External changes are detected in the split pane too** (`src/main.ts`): the file shown in the secondary pane gets the same focus-time disk probe and its own header warning, so autosave suppression and save-time conflict prompts behave the same in both panes.
- **Recovery queue and journal slots have one owner** (`src/recovery-coordinator.ts`): the serialized flush queue, live-companion registries and retired-entry deletion moved out of `src/main.ts` into a tested module; a slow older flush still cannot finish after a newer one.
- Tests: pane-resolution and persistence-state units (`tests/tab-ops.test.ts`), coordinator queue/slot tests (`tests/recovery-coordinator.test.ts`), and browser regressions for toolbar targeting, per-pane undo and recovery indicators (`tests/e2e/editor.spec.ts`). Native Windows verification remains pending.

### Phase 1 Batch 2 — crash-proof recovery & independent draft preservation

- **Fresh edits made while a recovered draft awaits review now survive an abrupt kill** (`src/main.ts`, `src/recovery-journal.ts`, `src/recovery-review.ts`): they are journaled under a separate companion id (`<tabId>~live`) with the association persisted in the sealed-or-plain manifest (`companionFor`), instead of having no journal entry at all. Startup groups held and live entries per tab and never lets the held draft replace newer live edits — including snapshots written before companions existed, which can carry the live edits in their own text. This closes the sealed-recovery case too, where the snapshot is redacted and previously held nothing.
- **Recovery flushes are serialized and failure-isolated** (`src/main.ts`): queued flushes can no longer interleave so an older write finishes after a newer one; one tab's failed draft no longer aborts journaling for the tabs after it; and a tab edited while its draft was being written is rewritten from the fresh state. Companion entries made obsolete by a resolution are deleted only after the superseding snapshot is durable, and discarding a held draft removes exactly its entry (`deleteDraftAt`) after the live text is committed under the tab's own id.
- **Storage exhaustion no longer deadlocks against retention** (`src/recovery-journal-store.ts`): a quota-failed commit evicts reclaimable older timeline entries — never the pinned newest entry of any document — and retries. Garbage collection now pins the newest structurally complete entry per document, so an interrupted partial write cannot cause retention to delete the last complete draft it shadowed, and orphan chunks left by interrupted commits are swept.
- **Compare draft covers the empty-draft case** (`src/main.ts`): the copy's saved baseline is now the file version instead of empty text, so an empty held draft is journaled instead of reading as clean and vanishing in the crash window before its snapshot landed.
- Tests: fault-injection coverage for interrupted commits, quota eviction/retry, partial-entry pinning, sealed companions and repeated-restart grouping (`tests/recovery-journal-store.test.ts`, `tests/recovery-journal.test.ts`, `tests/recovery-review.test.ts`), plus an abrupt-restart browser test for edits made under review (`tests/e2e/external-change.spec.ts`). Native Windows verification (kill windows, DPAPI key present/absent) remains pending per `docs/PRODUCT-PLAN-2026-12-27.md`.

### AI workspace Q&A, streaming & sync guidance

- Upgrade **Ask your notes (read-only)** (`src/ask-workspace.ts`, `src/ai-provider-adapter.ts`): search bounded excerpts across open workspace folders and live open tabs (`Workspace notes`) or `Current document`, preview exact passages/bytes offline via **Preview scope**, and jump straight to verified file + line citations.
- Add incremental streaming with **Cancel** (`src/bounded-json.ts` `boundedLines`, Ollama NDJSON in `src/ai.ts`, Arena SSE in `src/arena.ts`) behind a unified provider adapter with strict per-request cloud cost/size confirmation for `Arena Cloud API` and zero silent fallback between providers.
- Document shared/synced-folder conflict safeguards for OneDrive, Dropbox, Google Drive, and iCloud Drive in `docs/USER-GUIDE.md` (focus-time clean-tab reload, SHA-256 save conflict checks, local-only recovery state, and `Compare files…` conflict resolution).

### Side-by-side editing, search & export

- Add **Split editor view** (`Ctrl+\`, toolbar toggle, or **View → Toggle split editor** / tab context menu **Open in split pane**): open two editable CodeMirror panes side by side showing either two different tabs or two scroll/cursor views of the same document with bidirectional edit sync (`src/tab-ops.ts`, `src/editor.ts`, `src/main.ts`).
- Add **Print / Export HTML…** (`File → Print / Export HTML…` or command palette): locally renders an inert preview (Markdown prose or escaped plain source), supports browser/PDF printing via `#print-sheet` `@media print`, and exports standalone UTF-8 HTML files embedded with `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none';` and zero external links, images, or scripts (`src/export-document.ts`).
- Upgrade **Find across tabs & folders** (`src/workspace.ts`, `src/workspace-replace.ts`): add **Open tabs**, **Saved files**, and **All** scopes, JavaScript regex matching, extension/filename filters, and a **Preview replace…** diff review across undoable open tabs and hash-checked saved workspace files.
- Improve **Tab management & file compare** (`src/tab-ops.ts`): add middle-click tab close, drag-and-drop tab reordering, keyboard/right-click tab context menu (**Close**, **Close others**, **Close to the right**, **Move tab left/right**, **Copy file path**, **Compare with…**), and inline line-diff **Compare tabs or saved version…** (`src/main.ts`).

### Keyboard, autosave & correctness fixes

- Fix **`Ctrl+Shift+F` and `Ctrl+Shift+S` doing nothing**: shifted chords were compared against a
  lower-case key, but `KeyboardEvent.key` is upper-case while Shift is held, so both menu hints were
  decorative (`src/shortcuts.ts`).
- Widen **custom shortcuts** from 6 to 13 commands — New, Close Tab, Replace, Save As, Quick Open,
  Go to Line and Split View are now editable rows instead of hard-coded chords that ignored user
  bindings (`src/keybindings.ts`, `src/shortcuts.ts`). Chords the resolver could never fire (bare
  keys, Alt chords) are rejected at the input with an explanation.
- Add opt-in **Autosave** (`src/autosave.ts`): a file that already has a location is written two
  seconds after typing stops. Unsaved pages, downloads, mixed line endings and buffers over 512K
  characters keep the manual behaviour, and an unsaved page says so once instead of failing quietly.
- Give the MCP client an honest identity: `clientInfo.version` now comes from `__APP_VERSION__`
  instead of a stale literal, and the handshake negotiates the protocol version (accepting the older
  versions this build speaks) rather than asserting its own and hoping (`src/mcp.ts`).

### HTTP MCP servers: a runtime allow-list

- Add **Approved web addresses** (Settings → AI tools (MCP)) so an HTTP MCP server can be connected at
  all: previously every permitted endpoint was a model, speech or search host, so the HTTP transport
  could not reach any server and always ended in `failed to fetch` (`src/mcp-http.ts`,
  `src-tauri/src/mcp_http.rs`, `src/mcp-http-transport.ts`, `src/workbench.ts`).
- Requests now leave from Rust and return over IPC. The webview cannot reach an arbitrary endpoint —
  the plugin capability scope and the CSP `connect-src` directive are both static — so the native
  command takes an **origin and a path**, never a URL, and re-checks the approval list before sending.
  Redirects are refused, bodies are bounded, and an unapproved address reports which address is
  missing and where to add it.
- The trade is documented in `docs/MCP-HTTP-ALLOWLIST-DESIGN.md`: a containment guarantee becomes a
  consent guarantee, which is why the list is visible, shows whether an address reaches this computer
  or the internet, and is removable in one click.

### Security, architecture & trust hardening

- Add **Workspace trust** per folder root (`src/workbench.ts`, `src/tool-broker.ts`, sidebar badge & command palette) so newly opened roots start untrusted and external tool execution stays gated until explicitly trusted.
- Wire compile-time `__APP_VERSION__` (`src/vite-env.d.ts`, `vite.config.ts`, `vitest.config.ts`), `DocumentStore` lifecycle revisions (`src/services/document-store.ts`), folder `LeaseRegistry` tracking (`src/access-leases.ts`), `a11y-validation` cues, memoized word-stats/minimap caching, and `Prec.high(smartTypingExtension())` prose smart-quote precedence (`src/editor.ts`).

## 0.5.0 — 2026-11-27

- Ship the `0.5.0` release baseline with the encrypted recovery journal foundation (desktop AES-256-GCM DPAPI sealing, 3-way recovery conflict review, bounded large-file viewer up to 1 GiB), `Ask this document` cited local Q&A (`src/ask-document.ts`), reviewable note move/rename with `[[wikilink]]` previews (`src/note-transaction.ts`), customizable keybindings with protected navigation chords (`src/keybindings.ts`), `en`/`ta`/`ar` localization with RTL layout (`src/i18n.ts`), and automated performance/security/documentation gates.

## Unreleased — post-0.4.0 archive (folded into 0.5.0)

### Release trust

- Add a read-only Windows build plus tag-only publish boundary with tag/version/commit/checksum guards, CycloneDX npm and Cargo metadata SBOMs, SPDX coverage validation, GitHub artifact attestations and downloadable offline provenance bundles.
- Add optional Authenticode signing with RFC 3161 timestamping and expected publisher-thumbprint verification. A missing certificate remains an explicitly labelled `unsigned-preview`; no automatic updater or forced migration is introduced. See [`docs/RELEASE-VERIFICATION.md`](docs/RELEASE-VERIFICATION.md).

### Brand rename

- Rename the product, package, Cargo crate/library, Tauri product name, window title, file-association label, UI copy, documentation and automation from Morrow to **Wrytrove**. The version remains `0.4.0`.
- Read pre-rename settings, daily goals and IndexedDB recovery snapshots as fallbacks; new writes use Wrytrove keys. The desktop bundle identifier stays `app.morrow.editor` so existing WebView storage and folder permissions are not orphaned. Keep old roadmap issue markers recognizable so closed tasks are not filed again.
- Rename the visual-explainer document and screenshot assets. Historical branch names, the published `Morrow_0.4.0_x64-setup.exe` filename, repository URLs and the naming-analysis record are intentionally preserved.

### The writing layer

- Add a **writing surface**: live words, characters, paragraphs, lines and reading time in the status bar; an optional **daily word goal** that counts only positive per-document deltas, resets at local midnight and is stored locally; and a **minimap** that tiles the document exactly, marks the caret, is click-to-jump, and disables itself above 400,000 characters instead of stalling.
- Add **focus**, **typewriter** and **zen** modes (`F8`, `F9`, `F11`), with a sentence or paragraph scope, plus a status chip that turns them off in one click.
- Add **Markdown editing commands** — bold, italic, inline code, strikethrough, link, block quote, bullet/numbered/task lists, fenced code block and heading levels (`Ctrl+B`/`Ctrl+I`/`Ctrl+K`, `Ctrl+Shift+1…6`, `Ctrl+Shift+Q`/`U`, `Ctrl+Shift+K`/`D`) — and line operations (duplicate, delete, sort, move up/down, trim, join). `Ctrl+B` still toggles the sidebar everywhere bold cannot apply.
- Add optional **smart typography** (curly quotes, dashes, ellipsis) that only ever rewrites a single typed character, never a paste or IME composition, and never inside code.
- Add settings for font family (editor/serif/sans/mono), browser spell-check, a ruler column, minimap, smart typography, focus scope, daily goal and the daily-note folder. Stored daily-note folders are validated as relative paths so a note can never be written outside the workspace.

### The caret

- Keep the caret in the editor after **every** menu action. Closing a menu hid the panel that held the focused menu item, so the browser blurred to `<body>` and the next keystroke — typed, pasted or dictated — was discarded with no visible error. That is the "text only appears once I click back into the editor" report, and it affected the View and Notes menus wholesale rather than one button.
- Keep the caret after **hiding and showing the sidebar**. Both buttons hide themselves as part of the toggle, which orphaned focus the same way.
- Keep the caret after a **confirm dialog opened from a menu**, even though the menu item that opened it is gone by the time the dialog closes. Showing a modal also disturbs CodeMirror's DOM selection, so the editor now gets a real `focus()` call rather than relying on the browser restoring it.
- Add `tests/e2e/caret-preservation.spec.ts` (18 tests). It checks the invariant after every interaction instead of on paths someone thought to write down, and it asserts the opposite rule too: focus that an action placed on purpose — a find box, a dialog input, a status-bar select, the menu trigger, a toolbar button — is never stolen back. Fixing the first rule by breaking the second is the easy mistake, and it wrecks keyboard use. Reverting either fix makes exactly four of these tests fail.

### Voice

- Add **dictation** (`Ctrl+Shift+M`, or the microphone button in the toolbar): speech is recorded in the app and transcribed by a speech server on your own computer, then inserted at the caret in one undo step per spoken chunk. Consent is per-session and never written to storage, so a restart always starts with the microphone closed, and a live session is shown as a pulsing **Listening** status chip.
- Dictation reaches only three pinned loopback addresses (`127.0.0.1:8080`, `127.0.0.1:5000`, `127.0.0.1:2700`) chosen in Settings, and those same addresses are pinned in the desktop capability file and the content security policy — no setting, file or extension can redirect recorded audio anywhere else. A missing server, a refused microphone or an unrecognised response is reported as a plain sentence and closes the session; it never retries in the background. Wake words are not implemented.

### The notes layer

- Add a **Notes rail** with three views: an **outline** of the current note, **tags** from `#tag` and front matter (for this note and across the index), and **links** — outbound `[[wiki links]]` with broken/ambiguous states, **backlinks**, and orphan notes.
- Add an on-demand, **local-only note index** with tag counts, backlink resolution and ambiguity reporting (two notes named `Plan` link to neither, rather than guessing). It reads only folders you opened, can be cleared from the menu, and is never uploaded.
- Add **quick capture** (`Ctrl+Alt+N`) that appends a timestamped block to `Inbox.md` (or a configured note), optionally as a task list; **daily notes** (`Ctrl+Alt+D`) from an expandable template with `yyyy-mm-dd`, `yyyy-mm`, `yyyy/mm/dd` and `dd-MM-yyyy` formats; and **new note from template**.
- Add a **note actions** set: tab outline palette (`Ctrl+Shift+O`), notes panel toggle (`Ctrl+Alt+B`), index build/clear.

### Local AI transport

- Stop Ollama requests from carrying an `Origin` header. `tauri-plugin-http` stamps every request with the webview's origin, which on a Windows release build is `https://tauri.localhost`; Ollama's default CORS allow-list covers `tauri://*` (Linux/macOS) but not that Windows origin, so every installed build was rejected with HTTP 403 before reaching the API while a dev build worked. Ollama requests now send an explicitly empty `Origin`, which the plugin drops via its `unsafe-headers` feature, so no origin leaves the app and a default Ollama install works unchanged. `docs/USER-GUIDE.md` documents the `OLLAMA_ORIGINS` workaround for older builds; unit tests pin the header on all three request paths.

### Installed-build fixes

- Fix saving from an installed Windows build, which failed with "Expected raw file data." `safe_write` accepted only `InvokeBody::Raw`, the shape Tauri produces while its IPC custom protocol is usable. When the webview refuses that fetch, Tauri silently retries the same call through `window.ipc.postMessage`, where the payload arrives as JSON instead — so no save could ever be committed. `safe_write` now reads the payload on either transport: raw bytes, the number array a `Uint8Array` becomes inside a JSON payload, a base64 string, or either of those under a `bytes` field. `tests/ipc-body.test.ts` copies Tauri's own payload conversion so the real body type is covered rather than mocked away, and the Rust decoder is unit-tested against every shape.
- Fix the tab close button disappearing behind a long file name. `.tab-name` had no `min-width: 0`, so as a flex item it kept its full min-content width and the 21px close button was laid out past the tab's 235px cap, outside the visible strip. The name now ellipsizes and the close button keeps its own width and contrast. Short fixtures never reproduced this, so a browser test opens a long-named file and asserts the button, its glyph and its position inside the tab.
- Stop the save-metadata notice from firing on every save. It was built from two hardcoded Rust fields (`acl` and `other`, always `not_verified`) plus the staged `permissions` operation, so every save — including a first save of a new file that had no metadata to preserve — raised `Saved "<name>". No existing permissions value was applied to the temporary file. ACLs and other metadata were not verified and may change.` The save now inspects the file it actually left behind and compares it with the one it replaced (Windows `FILE_ATTRIBUTE_READONLY`/`HIDDEN`/`SYSTEM` plus the read-only flag; Unix permission bits), reporting `preserved`, `changed`, `not_applicable` or `not_verified`. The banner appears only for a detected difference or a failed check, and a save that preserved everything it could check shows nothing at all. The staged operation is still reported for diagnostics but no longer described to the user, because it says nothing about the file they end up with. Verified in a browser across all six metadata shapes; the notice stays hidden for an ordinary save, a new file, a legacy report with no preservation field and a missing report, and appears — dismissibly — for `changed` and `not_verified`.
- Fix three paths that dropped the caret out of the document, so anything typed, pasted or dictated next went nowhere until the editor was clicked again — the reported "the text only appears once I click back into the editor" symptom. Closing the Markdown preview left focus on `<body>`, because the preview is not focusable and nothing handed the caret back. Closing a confirm dialog opened from a menu left focus on `<body>` too, because a modal dialog hides the element that had focus and the menu panel that owned it was already closed. Clicking the toolbar save button left focus on that button. All three now return focus to the editor, matching what every other panel and dialog in the app already did. `tests/e2e/focus-return.spec.ts` pins each one and asserts that externally inserted text really lands in the document afterwards; the three new tests fail without the fix.

### Tests and docs

- Add the VAL-05 pre-recruitment study kit for #69: a consent script, synthetic checksummed fixtures, privacy plan, coded observation template and codebook, facilitator and assistive-technology scripts, a decision ledger, pilot-size record, and privacy-preserving aggregation tooling. Maintainer v0.1 sign-off is recorded, but no user sessions were run and no product decisions are claimed; the issue remains open until sessions or a signed pilot exception produce evidence.
- 250 unit tests across 25 files, including new suites for word statistics, outlines, notes and front matter, Markdown formatting, focus modes, Markdown extensions, the note index, discovery, the daily goal and the minimap. `npx tsc --noEmit` is clean.
- Add [Wrytrove at a glance](docs/WRYTROVE-AT-A-GLANCE.md), a one-image visual explainer of what the app is, a day with it, and an honest list of what is still unproven.
- Add a `Content-Security-Policy` to the browser preview (`index.html`): same-origin scripts/styles/workers only, no remote origins, `connect-src` limited to `self` plus `ws:`/`wss:` for Vite HMR. Enforced by the static security audit. `frame-ancestors` cannot be expressed in a meta tag and remains covered by the desktop Tauri CSP. The desktop app keeps its own (stricter) policy; AI requests never use browser fetch in either surface.

- Add **reviewable AI actions on a selection**: Improve, Fix grammar, Shorten, Expand, Summarize, Bullet points, Explain and Custom. Replace actions open the existing diff review and never edit or save automatically; Explain is read-only. Only the selected text (up to 12,000 characters) and an optional instruction (up to 2,000) are sent to Ollama, after a separate per-session consent. Requests are cancellable, time out after 60 seconds, and are refused if the selection changed. Output is bounded, cleaned, and treated as untrusted text. Unit tests cover limits, delimiter collisions, output cleaning and the transport path; a real model response on Windows remains unverified.
- Add [competitive audit, user-expectation research and AI upgrade plan](docs/COMPETITIVE-AUDIT-AND-ROADMAP-2026-11.md), covering the most-starred notepad, note-taking and AI-editor repositories, licensing cautions, a table-stakes gap list and a phased roadmap.


## 0.4.0 — unreleased preview

- Refresh the dark and light palettes, app icon, connected tabs, editor chrome, dialogs and compact layout. Add a visible quick-open entry point and selected contrast/reduced-motion checks.
- Make the normal-browser Arena path the default: prepare a bounded, editable prompt from an explicit selection, copy only on request, sign in externally and review the pasted response. The website is not embedded and sessions are not transferred. The separate eligible-key API is still optional.
- Generate explicit permissions for the main bundled webview's Rust commands, deny remote editor navigation, narrow allowed external URLs, and test local versus remote IPC with Tauri's mock runtime.
- Enforce bounded no-follow native reads for individually opened files and bound Ollama JSON/error responses. Direct links/reparse points are rejected; parent-path races and existing-file save races remain.
- Preserve the unreleased 0.3.0 candidate's new-file save fix, multi-root workspaces, creation/search and API comparison. Consumer Windows, authenticated Arena and a complete security/accessibility audit remain unverified.


## 0.2.0 — 2026-10-30

### Folder, navigation and reviewed changes

- Open one explicitly selected folder, browse it lazily, and search its **saved files** with literal text and optional case/extension/name filters. Traversal, file sizes and results are bounded; generated folders, unsupported items and errors are disclosed. See the README for exact limits and exclusions.
- Add quick open (`Ctrl+P`), go to line (`Ctrl+G`), a command palette (`Ctrl+Shift+P`) and an optional, default-off recent native paths list with a clear control and storage-failure warnings.
- Compare a pasted replacement with one selected editor range before accepting it. Changes apply to the editor only, as one isolated undo step. Stale targets are rejected and Markdown is not silently stripped.
- Offer a normal-browser Arena workflow with manual copy/paste, plus an optional Arena API panel requiring an eligible key and explicit confirmation for every request. Keys are not persisted by Wrytrove. A Linux synthetic invalid-key request returned HTTP 401; authenticated success remains unverified. API access, model availability, billing and privacy depend on the user's account.
- Add an opt-in, locally rendered Markdown preview that follows unsaved edits. It uses an isolated worker and bounded inert DOM nodes; links and images are disabled and raw HTML is text. Limits and Windows verification caveats are in the README.
- Warn locally about a few potential credential patterns before an Arena API send. This is a limited, fallible heuristic, not a guarantee or a redaction tool. Clarify that Ollama's loopback API can route cloud models.
- Bound native folder enumeration and reads before IPC, skip detected links/reparse points, and restrict the HTTP plugin's redirect scope. Parent-directory and filesystem races remain; closing a folder view does not revoke persisted Tauri access.
- Add automated tests for search, navigation, review safety and undo, Arena request validation with a mock transport, and recent-path privacy. These do not replace hands-on Windows, live-provider, security or accessibility testing.

## 0.1.1 — 2026-10-30

### Trust and usability

- AI consent is session-only; AI starts off every time, including after upgrades from older saved settings.
- Settings and recovery failures show persistent, actionable warnings. Unreadable settings or recovery snapshots no longer cause existing recovery data to be silently overwritten.
- Recovery deletion failures can be retried, and closing with dirty work while recovery is unavailable prompts for confirmation. Recovery remains unencrypted, best-effort local storage—not a backup or secure erase.
- Opening or dropping multiple files now preserves successful opens and reports each failure by filename. Files remain subject to the 20 MiB limit and supported text encodings.
- Improved text contrast, keyboard focus indicators and suggestion readability in the dark and light themes.
- Added regression tests for settings/AI consent, recovery, mixed file-opening failures and selected contrast pairs. The Windows build workflow is configured to run browser UI tests as well as unit and Rust tests.
- Updated the development test runner to Vitest 4.1.12, removing the affected `tinypool` dependency and addressing reported Vitest/mocker advisories.

### Important limitations

- If saving settings fails, the current recovery preference may revert after restart; the app warns about this. Save and back up work separately.
- Browser UI tests simulate storage and picker failures. Native multi-file picker unit tests use mocks. The changes still require hands-on Windows/WebView2, real-AI, and full accessibility/security testing.
- Windows installers built by the workflow are unsigned and can trigger SmartScreen. An Actions artifact is not a signed release.

## 0.1.0

Initial open-source Windows preview: Tauri editor shell, CodeMirror editing and syntax coloring, local recovery, and optional Ollama inline suggestions.
