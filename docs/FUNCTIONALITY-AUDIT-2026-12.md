# Wrytrove functionality audit — verification record (December 2026)

This is the verification half of the audit: what was checked, what was broken, what changed, and
what remains open. The roadmap matrix it complements is
[`COMPETITIVE-AUDIT-AND-ROADMAP-2026-11.md`](COMPETITIVE-AUDIT-AND-ROADMAP-2026-11.md); the MCP
design is in [`MCP-INTEGRATION-2026-12.md`](MCP-INTEGRATION-2026-12.md).

## How this was checked

| Layer | Method | Result |
| --- | --- | --- |
| Whole TypeScript surface (14.8k lines, 60 modules) | Read in full or in targeted slices; every claim below was reproduced before it was changed | — |
| Unit / invariant tests | `npx vitest run` — inherited 604 tests, now **682 passing** across 74 files | green |
| Types | `npx tsc --noEmit` (strict, `noUnusedLocals`, `noUnusedParameters`) | clean |
| Static security gate | `npm run audit:static` | clean |
| Roadmap / scripts | `npm run validate:roadmap`, `npm run check:scripts` | clean |
| Dev server | `vite` on `0.0.0.0:1420`, new modules fetched and transformed successfully | served |
| Rust (`src-tauri`, 2.4k lines) | Read; **not compiled** — no `cargo`/`rustc` in this environment | unverified |

Known environment limits, stated rather than hidden: no Playwright browser binary (so the 13 e2e
specs did not run), no Rust toolchain, no Windows machine, and no live Ollama/Arena/MCP endpoint.

## What was actually broken, and what it is now

### Coding / editing

1. **Bold on part of a bold word turned it into literal asterisks.** `text **hello** end`, select
   `he`, press bold → `text **h**el**lo** end`. The opener search accepted a marker whose *last*
   character sat before the selection, so a `**` pair was matched one character off. Fixed by
   anchoring opener and closer to the exact span edges and by rejecting a closer that is really the
   second half of a `**` pair. Covered by the new invariant suite.
2. **Bold → italic produced `*_word_*`**, and bold never chose `__word__` where it was safe. The
   conversion path now exists explicitly (step 3 of `toggleWrap`), and `strict()` variant choice
   works again after the `canOpen`/`canClose` policy was fixed to allow `**` anywhere and restrict
   only `__`.
3. **Two list toggles lost indentation.** `  indented` → `-   indented` → `indented`. The remove
   branch's regex could not see a prefix sitting at column 0 after the marker was inserted before
   the spaces. Now `-   indented` round-trips back to `  indented` for bullets, numbers and tasks.
4. **Heading toggle on a blank line inside a selection** produced `######`. Fixed earlier in this
   branch; regression-tested.
5. **Dirty-file detection compared incompatible path shapes.** The workbench compared
   folder-relative paths to absolute ones, so "unsaved edits block this move/replace" never fired
   for a file the user had typed into. Both call sites now build the absolute path with the root's
   own separator style.
6. **A save that raced an edit marked the tab saved.** `saveDoc` called `canSave` and then passed
   the same revision in both branches of the ternary. Now a denied decision leaves the store dirty
   and the toast says so.

### Note taking

7. **Moving a note silently broke every non-wiki link.** Only `[[wikilinks]]` were repaired, so
   ordinary Markdown inline links, `note:` links, root-absolute links and link reference definitions
   all went dead. The planner now finds all four spellings (plus aliases, titles and `./` prefixes) and the
   executor rewrites exactly the target substring.
8. **Link repair could corrupt the wrong line.** The executor had a dead comparator branch and an
   `else` that did a whole-document `replace(firstOccurrence)` — repairing the first occurrence of a
   link instead of the reviewed one, then shifting every later offset. It now edits by recorded
   byte offset, back to front, and abstains (reporting `partial`) when the bytes no longer match.
9. **Outline could go stale** because its cache key included `text.length` but not a content
   identity, so swapping one heading for another of the same length kept the old outline. The key is
   now the document revision alone.
10. **The minimap marker tracked the caret, not the viewport.** Scrolling away from the caret left a
    marker claiming you were somewhere you were not. It now uses `visibleRanges`, with the caret as
    a fallback.
11. **`dirtyWorkspacePaths` was always empty for dirty files** (see 5) — this also affected
    Find & Replace in files.

### Notes, notes-adjacent and writing surface

12. **A goal write on every stats refresh.** `renderGoal()` persisted to `localStorage` (and
    serialised JSON) several times a second while typing. It now skips identical state.
13. **`.error` was only cleared on one of three status paths**, and the final guard in
    `renderKeybindingsSettings` was always true. Both cleaned up.
14. **A `data-action` with no handler failed silently.** 11 actions are only handled by the
    workbench and 17 switch cases are only built dynamically; anything that fell through both did
    nothing at all. `dispatchAction` now has a `default` that tells the user.
15. **`ai-ask` had an unreachable switch case** (`handleAction` runs the workbench first). Removed.
16. **Mixed-direction UI in Arabic.** `dir="rtl"` was set on `<html>` while most strings fall back to
    English. Translated strings are now marked with their real `lang`/`dir`, toasts are marked by
    content, and the language row says plainly that translation is partial instead of implying
    otherwise.
17. **A lone `$` forced the whole Markdown preprocessing pass** (prices, shell variables). Now only
    `$$…$$` or a `$…$` pair counts.

### Ask / retrieval (the "AI quality" half)

18. **Non-Latin questions retrieved nothing.** The tokenizer was ASCII-only, so Tamil, Arabic,
    Hebrew, Cyrillic and CJK queries produced zero terms and the answer silently fell back to the
    first chunks. It is now Unicode-aware (`\p{L}\p{N}\p{M}`) with character bigrams for scripts that
    do not separate words.
19. **Citations were normally unverifiable.** Only a literal `[chunk-1]` was recognised, while
    models emit `[Chunk 1]`, `[chunk-1, chunk-2]` and `[chunk 1 L5-8]`. The verifier accepts those
    spellings and still refuses ranges outside the sent chunk.
20. **MCP did not exist.** See the design doc: client, consent, trust gate, bounded transports,
    Rust process supervisor, settings panel, and a single-approval tool turn inside Ask, with the
    tool schema stripped of prose so a server cannot inject instructions through it.

### Access / errors

21. **Revocation was only recognised as a prefix of the top-level message.** Wrapped errors and
    strings from other layers fell through to "something failed". The predicate now walks the cause
    chain.

### Client identity and text direction (follow-up pass)

22. **The MCP handshake told servers it was version 0.6.0.** `clientInfo.version` was a literal
    while the application reports 0.5.0. It now comes from the same build-time constant the About
    box uses, so the two cannot drift again.
23. **The handshake asserted a protocol version instead of negotiating one.** The client sent its
    own version and kept it whatever the server answered. It now records the version the server
    chose, accepts the older published versions it can actually speak, and fails loudly when a
    server insists on a version this build does not implement — rather than continuing on a guess.
24. **Corrected during review: the "root RTL is a bug" claim was wrong.** I briefly forced
    `dir="ltr"` on the document root for Arabic and it broke the browser suite on both Linux and
    Windows — the RTL root is a documented, tested contract, and marking each *untranslated* string
    LTR is what keeps mixed content readable. Reverted to `getDirection(locale)`; the editor pane
    keeps its own LTR override. Recorded here because a wrong "fix" is worth as much as a right one:
    the earlier per-string marking was the fix, and the root flip was never the defect.

### Follow-up pass: the open list, closed where it could be

25. **Two advertised chords never fired.** `Ctrl+Shift+F` (find in folder) and `Ctrl+Shift+S` (save
    as) were matched against a lower-case key, but `KeyboardEvent.key` is `"F"`/`"S"` while Shift is
    held. Both menu hints were therefore decorative. The resolver now compares case-insensitively,
    and a test drives the real shifted key names.
26. **Keybindings went from 6 commands to 13.** New, Close Tab, Replace, Save As, Quick Open, Go to
    Line and Split View were hard-coded in the keydown resolver *before* user bindings were read, so
    an editable row for them would have been a lie — which is why widening the table was reverted
    earlier. They are now ordinary `DEFAULT_KEYBINDINGS` rows, and `RESERVED_NAVIGATION_CHORDS`
    shrank to the four chords that genuinely have a buffer-dependent meaning (`Ctrl+B`/`I`/`K`,
    folder search) plus tab cycling. Chords the resolver could never fire (bare keys, Alt chords)
    are now refused at the input with an explanation instead of being stored inert.
27. **Autosave exists, and is opt-in.** A new `src/autosave.ts` holds the policy — debounce 2 s, only
    the active document, and only when the file already has a destination, is not mid-save, is not a
    browser download, does not need the mixed-line-ending question answered, and is under 512K
    characters. Anything else keeps the manual behaviour, and an unsaved page says once that
    autosave needs a location rather than silently failing to protect it. Off by default: an editor
    should not begin writing to disk because an update made it able to.

### Follow-up pass, after the first PR merged

29. **Autosave could have opened a modal.** `saveDoc` answers "the file changed on disk" with a
    three-way dialog. The autosave policy now also refuses a tab that has already been flagged as
    changed on disk, so a timer can never steal input with a question the reader did not ask for.
30. **Editing a shortcut dropped focus to `<body>`.** The keybinding list is rebuilt on every save, so
    the field being edited was destroyed mid-edit and the next keystroke went nowhere. The list now
    restores focus and the caret to the row being edited; the browser suite asserts it.
31. **The MCP form promised endpoints that cannot be reached.** The HTTP placeholder suggested
    `127.0.0.1:9000`, but only the endpoints compiled into the capability file are permitted, so a
    copy-pasted example fails with a bare "failed to fetch". The hint now says which endpoints are
    reachable. This is a documentation defect with a security cause: see below.
32. A duplicated doc comment next to an unrelated method is gone.

33. **The user guide documented a build that no longer exists.** It still said "0.4.0 candidate" for
    the only installed-app smoke test, named a `glib` version that had moved, and said nothing about
    autosave or the widened shortcut table. `tests/docs-version.test.ts` now ties the guide to
    `package.json`, to the chords the binding table actually ships, and to the four cases autosave
    refuses — so the next drift fails a test instead of reaching a reader.

### Rust dependency advisories (the "7 vulnerabilities" question, answered)

34. **`npm audit` could never have seen these.** It does not read `src-tauri/Cargo.lock`, so a Rust
    advisory never reached the gate that runs on every pull request. Resolving the public RustSec
    database against the locked versions by hand found **ten** matches and, after filtering out
    advisories whose `unaffected` range covers the locked version, **four real ones**:
    `serde_json` 1.0.154 against RUSTSEC-2026-0649 (RawValue validation bypass), RUSTSEC-2026-0650
    (stack overflow on untrusted input), RUSTSEC-2026-0659 (non-UTF-8 error message), and `url`
    2.5.8 against RUSTSEC-2026-0592 (`Url::origin()` stack overflow on nested `blob:` URLs). Upgraded
    to `serde_json` 1.0.157 and `url` 2.5.9 with checksums read from the crates.io index, not guessed.
35. **The remaining five are unmaintained notices, not defects**: `bincode`, `chrono`, `zvariant`,
    `zvariant_derive` and `zbus_names` have no patch release at all, and three of those reach only the
    Linux GTK/D-Bus tree. `ring` looked like a sixth but the advisory's own `unaffected = [">= 0.17"]`
    covers the locked 0.17.14 — it was never vulnerable, and the checker refused to let it sit in the
    ignore list.
36. **A hand-edited lockfile cannot see a resolution conflict.** The first attempt bumped `url`
    alone, and the Windows build immediately failed: `url` 2.5.9 requires `form_urlencoded ^1.2.3`
    while the lockfile pinned 1.2.2, and the two `serde_urlencoded` / `reqwest` requirements could
    not both be satisfied. `form_urlencoded` was bumped to 1.2.3 with its index checksum and the
    build went green. This is the honest limit of editing a lockfile without cargo: the advisory
    arithmetic is checkable, the resolver is not, so the Windows job is the thing that proves it.
37. **`npm run audit:rust` makes this repeatable.** It runs in CI next to `audit:static`, fails on
    any advisory with an available fix, and fails on a stale exemption. Seven tests drive the real
    script against fixture lockfiles and a synthetic advisory database, including a range syntax it
    does not understand (which fails rather than assuming safety).

### HTTP MCP allow-list: design plus the testable half

38. **The HTTP MCP transport could not reach any server, by construction.** Every permitted endpoint
    in the capability file is a model, speech or search host; none is an MCP endpoint, so the HTTP
    transport always ended in `failed to fetch`. The design is now written down in
    `docs/MCP-HTTP-ALLOWLIST-DESIGN.md`, including the part the first draft missed: **the CSP
    `connect-src` directive is a second wall**, so widening the plugin scope alone would still fail.
    Any working design has to reach the network from a native command whose result arrives over IPC.
39. **`src/mcp-http.ts` now owns the decision, with 15 tests.** Origin normalisation (default ports
    explicit, so one service cannot be approved twice), exact whole-origin matching (so
    `notes.example.evil.test` and `notes.example@evil.test` both fail), credential-carrying URLs
    refused rather than stripped, schemes restricted to http(s), duplicate collapsing and a 16-host
    cap. Verified the suffix-lookalike assertions are not vacuous: `evil.test\@notes.example` parses
    to `https://evil.test:443` and does not match.
40. **The transport gate is honest but not yet the boundary.** `createMcpTransportFactory` now takes
    the approved origins and refuses anything else *before* the fetch, so the user gets a sentence
    naming the missing address instead of `failed to fetch`. With the shipped empty list this refuses
    every HTTP server — which is accurate today. The plugin scope and CSP remain the actual boundary.
41. **The native command is deliberately not written.** The CI job uses `cargo test --locked`, and a
    native HTTP client needs a dependency the lockfile does not carry directly; adding it by hand is
    the same class of edit that broke the Windows build during the advisory work. The ordering in the
    design doc is: cargo-verified lockfile first, then the command, then the UI.

### HTTP MCP allow-list: shipped

42. **The native command now exists, and cargo is what proved it.** `reqwest` was added with the same
    feature set `tauri-plugin-http` already enables, so no new crates entered the graph. Two facts
    only CI could supply: the root package's dependency entry must read `"reqwest 0.12.28"` because
    two `reqwest` versions are in the tree, and `reqwest::blocking` would have pulled
    `futures-channel`/`futures-util` in — so the commands use the async client, which they were
    already able to await. A new `Cargo.lock is in sync with Cargo.toml` CI step prints the exact
    diff cargo wants instead of a bare `--locked` failure; that is how the disambiguation line was
    found rather than guessed.
43. **The command cannot be handed a URL.** `mcp_http_request(origin, path, frame)` re-checks the
    approval list inside Rust and refuses redirects. `audit:static` now fails if a `url` parameter,
    a non-`none()` redirect policy, a non-POST method, or a missing approval check appears in that
    module — the invariants that would make the design meaningless if they slipped.
44. **The UI is a consent record, not a decoration.** Settings → AI tools (MCP) lists approved
    addresses with what each one reaches (this computer or local network vs the internet), confirms
    the normalised origin before storing it, and removes in one click. A stored entry that no longer
    parses is reported rather than silently dropped.
45. **Still not proven: an actual round trip.** No HTTP MCP server is contacted in CI. The request
    path has input-rule tests, a compile and a wiring test, but not a live connection. The manual
    check is written into the design doc.

### Attempted and deliberately abandoned

28. **Manual chunk splitting made startup worse, so it was reverted.** The build warns that the entry
    chunk exceeds 500 KB. Grouping `@codemirror`/`@lezer` with a package rule folded the ~120
    per-language grammar chunks — which are otherwise fetched one at a time, only for the language
    actually open — into the startup bundle: 8 files and a 1.0 MB eager chunk instead of 120 files
    with everything lazy. The warning is a size heuristic, not a defect; the real fix is making the
    heavy dependency set optional, which is a release-level change, not a config line.

## What is still open (and why)

- **Rust is compiled by CI, not here.** This environment has no cargo, so `src-tauri` cannot be
  built locally. The repository's workflows do build it: "Rust file-safety tests" runs
  `cargo test --lib --locked` on Linux and the Windows job compiles the application. That is real
  evidence, but it is still not a local `cargo test`, and the stdio MCP path has not been exercised
  against a real MCP server — only against the fake transports in `tests/mcp.test.ts`.
- **HTTP MCP servers outside the capability allow-list are blocked** by design. Granting arbitrary
  hosts would delete the only static guarantee that Wrytrove talks to known endpoints.
- **Formatting chords stay fixed on purpose.** `Ctrl+B`/`I`/`K` mean inline formatting and are
  decided per buffer before bindings; they have no editable row and are reported as reserved if a
  custom binding collides with them.
- **Translation is still partial by design.** Menus, the command palette, the command table, the
  move-plan and MCP panels are English only; the locale switch covers a handful of labels. Full
  translation is a content project, not a code fix.
- **No accessibility, contrast, screen-reader or Windows-scaling pass** was performed here; the
  repository's own docs already list those as release blockers.
- **Autosave is opt-in and active-tab only.** Background tabs are not written while they are in the
  background; they are saved when you switch to them or when you leave the tab. Debouncing to a
  different idle time, or saving every dirty tab on a single timer, is a product decision, not a
  defect.
- **No live model, no live MCP server, no e2e run** in this environment. Every AI and MCP claim above
  is a unit-level claim about Wrytrove's own code, not about a provider's behaviour.
