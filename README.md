<p align="center">
  <img src="src-tauri/icons/128x128.png" alt="Wrytrove logo" width="96" height="96" />
</p>

<h1 align="center">Wrytrove</h1>

<p align="center">
  <strong>A local-first Windows editor for code, Markdown and plain text, with crash recovery and reviewable AI suggestions.</strong>
</p>

<p align="center">
  <a href="https://github.com/RANJITHROSAN17/Wrytrove/actions/workflows/ci.yml"><img src="https://github.com/RANJITHROSAN17/Wrytrove/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/RANJITHROSAN17/Wrytrove/releases"><img src="https://img.shields.io/github/v/release/RANJITHROSAN17/Wrytrove?include_prereleases&label=release" alt="Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white" alt="Node.js 22" />
</p>

<p align="center">
  <a href="#why-wrytrove">Why Wrytrove</a> ·
  <a href="#key-features">Features</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#security-and-trust">Security</a> ·
  <a href="#contributing">Contributing</a>
</p>

---

## Why Wrytrove

- **The Problem:** Modern editors force a trade-off between heavyweight, telemetry-heavy, extension-risky IDEs and bare-bones text editors that lack Markdown structure, crash-safe recovery, or safe AI workflows.
- **The Solution:** Wrytrove combines a **Rust / Tauri 2** native shell with **CodeMirror 6** and strict capability boundaries—keeping your notes and code as ordinary UTF-8 files on disk while adding verifiable AI, hash-checked note moves, and an append-only draft journal.
- **The Value:** Zero telemetry, no account required, no proprietary database lock-in, and explicit pre-send visibility before any byte leaves your machine.

---

## Key Features

- **Plain-File Markdown & Code Editing:** Native Windows file I/O with UTF-8/UTF-16 validation, NUL-byte/surrogate checks, line-ending normalization, Markdown preview worker, side-by-side **Split editor view** (`Ctrl+\`), self-contained CSP-safe **Print / Export HTML…** (`src/export-document.ts`), outline/minimap/ruler, optional smart typography, focus/typewriter/zen modes, customizable keybindings (`src/keybindings.ts`), `en`/`ta`/`ar` localization with RTL support (`src/i18n.ts`), tab context menu / middle-click close / drag reordering, built-in **Compare files…** (`src/tab-ops.ts`), and 100+ CodeMirror language modes.
- **Crash-Safe Draft Journal & 3-Way Review:** Append-only IndexedDB draft journal (`src/recovery-journal.ts`) with a 3-way restore review (disk vs. last saved snapshot vs. newest draft) that never silently overwrites files, opt-in desktop AES-256-GCM draft sealing backed by a Windows DPAPI key, and `DocumentStore` revision/conflict tracking (`src/services/document-store.ts`).
- **Capability-Gated AI, Workspace Q&A & Streaming Review:** Explicit session consent and pre-send byte/hash previews (`src/ai-provider.ts`, `src/ai-provider-adapter.ts`) across **Ollama** (loopback NDJSON streaming) and **Arena Cloud API** (SSE streaming with mandatory per-request cloud cost/size confirmation and zero silent fallback), supporting verified line-and-file-cited read-only Q&A across the active document or indexed workspace notes (`src/ask-document.ts`, `src/ask-workspace.ts`) with live **Cancel** — plus **MCP tool servers** (`src/mcp.ts`, `src/mcp-tools.ts`, `src-tauri/src/mcp_stdio.rs`): stdio and streamable-HTTP transports, trust-gated connection, per-server/per-tool session approval, one model-requested tool call per answer behind an explicit approval dialog, bounded frames and results, and no shell capability at all. See [docs/MCP-INTEGRATION-2026-12.md](docs/MCP-INTEGRATION-2026-12.md).
- **Bounded Workspace, Trust Gate & Notes Tools:** Multi-root local folder explorer with per-root **Workspace trust** and external-tool broker gating (`src/tool-broker.ts`), per-folder access leases and revocation (**Settings → Access leases**, `src/access-leases.ts` / `src/access-panel.ts`), multi-scope literal/regex search across saved files and open tabs (`src/workspace.ts`), reviewable per-file **Find & Replace** preview (`src/workspace-replace.ts`), reviewable note rename/move that repairs `[[wikilinks]]`, Markdown inline links, `note:` links and reference definitions without touching unrelated occurrences (`src/note-transaction.ts`), large-file streaming window viewer up to 1 GiB (`src/large-file-view.ts`), quick capture, daily notes, daily writing goals, and a local `[[wikilink]]` / `#tag` index.
- **On-Device Dictation:** `src/dictation.ts` records speech in the app and transcribes it with a speech server on your own computer (`Ctrl+Shift+M` or the toolbar mic). Consent is per-session and never persisted, and the reachable endpoints are three pinned loopback addresses — no audio can be sent to a third party.

> **Operator CLI Tooling:** Automated AI prompt/evaluation utilities (`src/ai-eval-ollama.ts` and `src/ai-evaluation-report.ts`) back the command-line harness (`npm run ai:eval`, `scripts/validation/run-ai-eval.ts`) and are not exposed as an in-app UI workflow. See [`.github/roadmap.json`](.github/roadmap.json) for contributor queue tracking.

---

## Architecture

```mermaid
flowchart LR
  UI["CodeMirror 6 + Workbench UI"] --> Platform["Platform Boundary (platform.ts)"]
  Platform --> Rust["Tauri 2 Rust Shell (save_transaction.rs, large_file.rs)"]
  UI --> AI["Ollama FIM/Actions & Arena Panel"]
  UI --> Journal["Crash-Safe Draft Journal (IndexedDB / DPAPI Seal)"]
  Rust --> Disk["Plain UTF-8 / UTF-16 Files on Disk"]
```

---

## Benchmarks

<!-- BENCHMARK_RESULTS:START -->
Measured large-file streaming & cancellation (`node scripts/benchmark-large-file.mjs`, Node v22.22.3, linux x64):

| File Size | First Window | Streaming Search | Worker Cancel | Peak RSS |
| --- | ---: | ---: | ---: | ---: |
| 100 MiB | 1.17 ms | 756.12 ms | 1.44 ms | 142,924 KiB |
| 500 MiB | 1.20 ms | 3,636.65 ms | 1.29 ms | 144,020 KiB |
<!-- BENCHMARK_RESULTS:END -->

> **Note:** These are synthetic Linux baseline measurements. Windows WebView2 startup, memory, and typing-latency benchmarks are defined in [`docs/VAL01-BENCHMARK-PROTOCOL.md`](docs/VAL01-BENCHMARK-PROTOCOL.md).

### Comparison with Other Editors

| Product | Their Best Technical Strengths | Where Wrytrove Stands Out |
| --- | --- | --- |
| **Wrytrove** | Tauri 2 + CodeMirror 6 + Rust native FS | Capability-gated AI with literal diff review, crash-safe draft journal & 3-way restore, folder access leases, loopback-only dictation |
| **VS Code / Zed** | Mature LSP/extension ecosystems; Zed's GPU-rendered Rust UI | Zero-telemetry local-first Markdown without account/extension-marketplace supply-chain exposure |
| **Notepad++** | Ultra-fast native Win32/Scintilla startup & large-file handling | Built-in Markdown preview, wikilink/backlink index, 3-way recovery review, and capability-gated AI |
| **MarkText / Joplin** | Rich WYSIWYG Markdown (MarkText); E2EE sync & plugins (Joplin) | Plain-file portability (no SQLite lock-in), pre-send AI byte/hash preview, and signed/attested release provenance |

---

## Quick Start

### Windows Installer (Preview `.exe`)

Download the **`v0.5.0` Windows x64 `.exe` installer** directly from [**GitHub Releases (`v0.5.0`)**](https://github.com/RANJITHROSAN17/Wrytrove/releases/tag/v0.5.0) (or browse all [**Releases**](https://github.com/RANJITHROSAN17/Wrytrove/releases)).

> **Signing notice:** Preview builds without a configured publisher certificate are labeled **`unsigned-preview`**. Windows SmartScreen may show an unknown-publisher warning. Every release includes `SHA256SUMS.txt`, CycloneDX/Cargo SBOMs, and GitHub SLSA provenance attestations—see the [release verification and rollback guide](docs/RELEASE-VERIFICATION.md).

### Test in Your Browser (No Windows Required)

Contributors on **Linux, macOS, or Windows** can test the editor UI and run the full test suite without installing Rust or Tauri:

```sh
git clone https://github.com/RANJITHROSAN17/Wrytrove.git
cd Wrytrove
npm ci
./run.sh        # Runs unit/fixture tests, tsc + vite build, static security audit, and roadmap check
./run.sh dev    # Starts the browser preview on http://localhost:5173
```

---

## Security and Trust

- **Static Security Gate:** `npm run audit:static` (`scripts/security-audit.mjs`) enforces CSP, capability scope, and forbids `innerHTML` and dynamic code execution.
- **No Silent Egress:** AI requests require session consent (`AiSessionConsent`), and cloud requests (`arena`) require explicit per-action confirmation with destination, model, and character-count previews.
- **Responsible Disclosure:** See [`SECURITY.md`](SECURITY.md).

---

## Documentation

- [`docs/USER-GUIDE.md`](docs/USER-GUIDE.md) — Keyboard shortcuts, workflows, and settings
- [`docs/RELEASE-VERIFICATION.md`](docs/RELEASE-VERIFICATION.md) — Offline checksum, SBOM, and provenance verification
- [`docs/ACCESSIBILITY-VALIDATION.md`](docs/ACCESSIBILITY-VALIDATION.md) — Keyboard-only, Narrator/NVDA, and 200% scaling matrix
- [`docs/VAL01-BENCHMARK-PROTOCOL.md`](docs/VAL01-BENCHMARK-PROTOCOL.md) — Competitor & Windows benchmark protocol

---

## Contributing

**Try a Markdown edit.** In a disposable document, type three lines, turn them into a checklist, then undo the change. If the text or selection surprises you, [check existing issues](https://github.com/RANJITHROSAN17/Wrytrove/issues) and include the sample text, exact steps, editor version and expected result.

**Contribute from Linux, macOS or Windows.** With the repository cloned and Node.js installed, run `npm ci` and then `npm test` from the project root. The TypeScript tests do not require the Windows desktop build. A focused regression test for a reproducible editing problem is a useful first patch.

Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md) before submitting.

## License

[MIT](LICENSE)
