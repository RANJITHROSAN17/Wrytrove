# Wrytrove product plan · 27 December 2026

Baseline `9e1c5e9` on main. This plan follows the [December audit](FUNCTIONALITY-AUDIT-2026-12.md).
The first audience is Windows users who switch between code, Markdown and plain files.
The release test is whether someone can edit, recover, compare and move those files confidently.

## 1. Protect unsaved work (P0, Batch 2 landed)

- In `src/main.ts`, `writeJournal` skips held drafts. Previously `confirmClose` handled the draft before checking for newer edits. The first patch routes dirty conflicts to Compare draft, selects the active conflict and checks the journal before allowing automatic desktop exit.
- Browser unload previously treated enabled recovery as sufficient during the 1,200 ms debounce. The patch compares current text, encoding and line endings with the committed draft on exit. Browser prompts still depend on user activation and browser policy.
- Batch 2 (this change): fresh edits on a tab awaiting review are journaled under a separate companion id (`liveDraftDocId`, `src/recovery-journal.ts`) with the association persisted in the manifest (`companionFor`), so an abrupt kill preserves both versions independently across repeated restarts, including sealed (DPAPI) drafts. Startup groups held/live entries per tab (`groupRecoveryDrafts`/`planHeldRestore`, `src/recovery-review.ts`); live edits are never replaced by the held draft, and pre-companion snapshots that carry live edits in their text are treated the same way. Companion entries are deleted only after the superseding snapshot is durable. Recovery flushes are serialized (`enqueueRecovery`), one tab's journal failure no longer skips later tabs, and a tab changed mid-write is rewritten from fresh state instead of letting an older completion stand. `compareDraft` now uses the file version as the copy's saved baseline, covering the empty-draft case that previously read as clean and skipped journaling.
- Batch 2 storage hardening (`src/recovery-journal-store.ts`): a quota failure evicts reclaimable older timeline entries (never the pinned newest entry of any document) and retries instead of deadlocking against retention; garbage collection pins the newest structurally complete entry per document so an interrupted partial write cannot turn retention against the last complete draft; orphan chunks without a manifest are swept. Covered by fault-injection tests (interrupted commits commit nothing) and a repeated-restart simulation in `tests/recovery-journal-store.test.ts`, plus an abrupt-restart browser test in `tests/e2e/external-change.spec.ts`.
- Windows gate (still pending): change a file externally between journal and snapshot writes. Restart, type, try tab and window close, compare, restart again and verify both texts and unchanged disk bytes. Repeat with two conflicts, a format-only edit and a failed save. Also verify sealed companions with the DPAPI key present and absent, and a kill during the 1,200 ms debounce window.

## 2. Make editing predictable (P1, Batch 2 landed)

Batch 1 covers keyboard Save and Save As in the focused split, continued typing after a shared-document save, and switching a secondary document back into the primary editor. The secondary pane now sends edits and selections to the document's primary state so the primary update listener survives closing the split. See `tests/e2e/editor.spec.ts`.

Batch 2 (this change): toolbar, menu, command-palette and keyboard commands resolve the pane that last held editor focus (`EditorPane`, `resolveCommandPane`/`resolveCommandDocId` in `src/tab-ops.ts`), so formatting, undo, redo, select-all, save, export and close act on the document the user was typing in even after a click blurs both editors. Undo histories stay pane-local: primary edits reach a shared split view as unrecorded changes, and split-pane undos reach the document state as external changes mapped through its history, so closing the split never lets one pane's undo consume the other pane's edits. Autosave passes run over the set of documents edited since the last pass (either pane, background replace, or tab switch-away), refuse documents with a detected external change, and re-queue a document edited again during its write. Tabs and the split header distinguish saved-to-disk from held-in-local-recovery and recovery-unavailable (`describeDocPersistence`), refreshed after each journal pass. External-change probes now cover the file shown in the secondary pane too, with its own header warning; the save-time hash check remains the authoritative gate. Recovery coordination was extracted to `src/recovery-coordinator.ts` — one owner for the serialized flush queue and the journal-slot registries, with unit tests proving a slow older flush cannot clear newer changes. Split edits, per-pane undo/redo, toolbar targeting and recovery indicators are covered in `tests/e2e/editor.spec.ts`; native Windows verification remains pending (see §1 gate).

## 3. Measure startup and large files (P1)

Batch 1 deferred Print / Export and its Markdown parser. On Linux with Vite 8.4.4, the entry script fell from 923.22 to 811.23 kB (299.77 to 249.56 kB gzip) against 4663617. Reproduce with `npm run build -- --manifest` and check that `src/export-document.ts` is a dynamic entry in `dist/.vite/manifest.json`. Chromium requested the 112.12 kB export chunk only on first use. Startup latency and native WebView2 measurements remain pending.

The Linux production build emitted an approximately 911 kB minified entry chunk. This is a bundle warning, not a measured latency regression. Use `benchmarks/product/run.mjs` and the Windows probe on the same machine and fixture set for Wrytrove, Notepad++, VS Code and Obsidian where workflows overlap. Record versions, hardware and raw results.

Measure cold open to first editable keystroke, typing latency, search, peak memory and exit with dirty tabs. Include a long line, multilingual Markdown and files on each side of the editable limit. Profile before deferring optional panels. Require repeatable improvement with no recovery or offline regression before shipping.

## 4. Finish everyday workflows (P1)

- Run the [accessibility checks](ACCESSIBILITY-VALIDATION.md) with keyboard, Narrator, high contrast and Windows scaling. Require visible focus and return to the initiating control after every dialog.
- Finish localized command labels through the existing GitHub issue. Verify menu, palette and shortcut dialog agree after rebinding and switching locale.
- Exercise note moves with duplicate names, stale previews and rollback. Require a readable change list, cancellation without disk changes and verified links after restart.

## 5. Prove optional integrations and release readiness (P2)

Exercise local AI with provider offline, stale citations and cancellation. Run MCP against a controlled local fixture with denied permissions and timeouts. Core editing must work offline with integrations disabled. Gate release on Windows installation, upgrade with existing drafts, native file tests, uninstall behavior and published benchmark evidence. Defer broader IDE features until the core workflows pass.
