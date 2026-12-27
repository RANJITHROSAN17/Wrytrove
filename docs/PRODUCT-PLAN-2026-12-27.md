# Wrytrove product plan · 27 December 2026

Baseline `9e1c5e9` on main. This plan follows the [December audit](FUNCTIONALITY-AUDIT-2026-12.md).
The first audience is Windows users who switch between code, Markdown and plain files.
The release test is whether someone can edit, recover, compare and move those files confidently.

## 1. Protect unsaved work (P0, started)

- In `src/main.ts`, `writeJournal` skips held drafts. Previously `confirmClose` handled the draft before checking for newer edits. The first patch routes dirty conflicts to Compare draft, selects the active conflict and checks the journal before allowing automatic desktop exit.
- Browser unload previously treated enabled recovery as sufficient during the 1,200 ms debounce. The patch compares current text, encoding and line endings with the committed draft on exit. Browser prompts still depend on user activation and browser policy.
- Remaining risk: fresh edits on a tab awaiting review have no independent journal entry. An abrupt kill bypasses close prompts. Store both versions under separate IDs, persist their association and test interrupted writes, quota exhaustion, sealed recovery and repeated restarts. Exercise the empty draft case in `compareDraft`, which currently uses an empty saved baseline.
- Windows gate: change a file externally between journal and snapshot writes. Restart, type, try tab and window close, compare, restart again and verify both texts and unchanged disk bytes. Repeat with two conflicts, a format-only edit and a failed save.

## 2. Make editing predictable (P1)

Trace primary and secondary pane changes through `onSplitEditorUpdate`, `switchDoc` and `scheduleAutosave`. Background edits schedule recovery while autosave targets the active tab. Show which tabs are saved to disk versus held locally. Test split edits, undo, focus, external replacement and close in both orders. Keep autosave opt-in.

Move recovery coordination out of the 4,597-line baseline `src/main.ts` after the tests cover these transitions. Keep one owner for the journal queue and session snapshot. Require delayed-write tests to prove older completions cannot clear newer changes.

## 3. Measure startup and large files (P1)

The Linux production build emitted an approximately 911 kB minified entry chunk. This is a bundle warning, not a measured latency regression. Use `benchmarks/product/run.mjs` and the Windows probe on the same machine and fixture set for Wrytrove, Notepad++, VS Code and Obsidian where workflows overlap. Record versions, hardware and raw results.

Measure cold open to first editable keystroke, typing latency, search, peak memory and exit with dirty tabs. Include a long line, multilingual Markdown and files on each side of the editable limit. Profile before deferring optional panels. Require repeatable improvement with no recovery or offline regression before shipping.

## 4. Finish everyday workflows (P1)

- Run the [accessibility checks](ACCESSIBILITY-VALIDATION.md) with keyboard, Narrator, high contrast and Windows scaling. Require visible focus and return to the initiating control after every dialog.
- Finish localized command labels through the existing GitHub issue. Verify menu, palette and shortcut dialog agree after rebinding and switching locale.
- Exercise note moves with duplicate names, stale previews and rollback. Require a readable change list, cancellation without disk changes and verified links after restart.

## 5. Prove optional integrations and release readiness (P2)

Exercise local AI with provider offline, stale citations and cancellation. Run MCP against a controlled local fixture with denied permissions and timeouts. Core editing must work offline with integrations disabled. Gate release on Windows installation, upgrade with existing drafts, native file tests, uninstall behavior and published benchmark evidence. Defer broader IDE features until the core workflows pass.
