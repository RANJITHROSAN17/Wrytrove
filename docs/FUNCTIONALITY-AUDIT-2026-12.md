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

## What is still open (and why)

- **Rust is uncompiled.** `mcp_stdio.rs`, the five `mcp_*` commands, the capability entries and the
  `build.rs` manifest are written with unit tests, but nothing here could build them. Run
  `cargo test` on Windows and Linux before release; the stdio path in particular must be exercised
  against a real MCP server.
- **HTTP MCP servers outside the capability allow-list are blocked** by design. Granting arbitrary
  hosts would delete the only static guarantee that Wrytrove talks to known endpoints.
- **Keybindings remain a six-command surface.** Extending it (Save As, Replace, New, Close, Split,
  Quick Open, Go to Line all have documented chords but no editable row) was attempted and reverted:
  the built-in resolver short-circuits those chords *before* user bindings are consulted, so an
  editable row would have been a lie that also broke `Ctrl+W`'s own default. Doing it properly means
  moving the built-in table into the configurable set and re-deriving the reserved-navigation list —
  a keyboard-model change that deserves its own tested change.
- **Translation is still partial by design.** Menus, the command palette, the command table, the
  move-plan and MCP panels are English only; the locale switch covers a handful of labels. Full
  translation is a content project, not a code fix.
- **No accessibility, contrast, screen-reader or Windows-scaling pass** was performed here; the
  repository's own docs already list those as release blockers.
- **Autosave is still not automatic**: recovery drafts exist, but a save still requires an explicit
  action.
- **No live model, no live MCP server, no e2e run** in this environment. Every AI and MCP claim above
  is a unit-level claim about Wrytrove's own code, not about a provider's behaviour.
