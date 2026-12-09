# Wrytrove 0.5.0 — detailed user guide

[← Back to README](../README.md)

**A little space for notes, code, and everything in between.**

Wrytrove is an early, free and open-source Windows text-editor prototype. It aims to feel as approachable as Notepad while making quick source-code edits more comfortable. Inline AI completion is optional, starts off on every launch, and uses an Ollama server on your computer. Separately, a browser-first Arena workflow helps you prepare only your selected text and review a pasted reply. An optional in-app Arena API panel supports eligible API keys; cloud access may be paid. The Arena website is not embedded or automated.

> **Status: 0.5.0 preview, not a production replacement.** Keep backups and do not rely on this prototype as your only copy of important files. Consumer Windows 10/11, accessibility, performance, signing and full security assessments remain outstanding. “Wrytrove” is a working name; check trademark and app-store availability before release.

![Wrytrove's browser preview showing an example Python file](images/wrytrove-browser-preview.png)

*The screenshot shows the browser preview; native Windows integration is not demonstrated here.*

## What works

- Multiple editable tabs with middle-click close, drag-and-drop reordering, a keyboard/right-click tab context menu (**Move tab left/right**, **Close others**, **Close to the right**, **Copy file path**, **Open in split pane**, **Compare with…**), native open/save dialogs, undo/redo, close-with-unsaved-changes confirmation, and Windows-oriented keyboard shortcuts. When opening several files, readable files open even if others fail; the failed filenames and reasons are listed.
- **Split editor view** (`Ctrl+\`, the toolbar split toggle, **View → Toggle split editor**, or tab context menu **Open in split pane**) to view and edit two tabs side by side—or two independent scroll positions of the same file with live bidirectional sync.
- Side-by-side/inline **Compare tabs or saved version…** (**Edit → Compare tabs or saved version…** or tab context menu **Compare with…**) comparing any two open tabs or an edited tab against its last saved baseline with a Swap toggle.
- **Print / Export HTML…** (**File → Print / Export HTML…** or the command palette) to preview the active file as rendered Markdown or escaped source, print or save to PDF from your browser/OS print sheet, or export a self-contained `.html` document locked down with a strict offline CSP (`default-src 'none'`) and zero external links, images, or scripts.
- Syntax coloring selected by filename or manually. The bundled CodeMirror catalog contains **143 language descriptions**, including programming, markup and SQL dialects; that number is not a count of independently verified programming languages. Highlighting is not semantic analysis or a language server.
- Line numbers, bracket matching/closing, folding where supported, multiple selections, word wrap, dark/light themes, and a configurable font and indentation width.
- Find/replace in the current file, with case sensitivity and regular expressions. Browse up to 12 selected workspace folders, create files or folders, search across **Saved files**, **Open tabs**, or **All** locally with literal or regex patterns plus case and filename/extension filters, and review a per-file diff before selectively applying **Preview replace** changes across open tabs (undoable with `Ctrl+Z`) and saved workspace files.
- Quick open, go to line and a searchable command palette. Optionally remember up to 20 recent native paths; this is off by default and stored locally without encryption.
- Toggle an optional Markdown preview of the active, possibly unsaved buffer. Parsing runs in a worker; links are inactive, images are replaced by text and raw HTML is shown as text. Preview does not request document resources and never modifies the file. See the limits below.
- Review a pasted replacement against one selected range, including a bounded diff. Accepting changes only the editor buffer, as one undoable action; it never saves automatically. A stale target cannot be applied.
- Open Arena in your normal browser, prepare and explicitly copy a selected excerpt, then review a pasted response before applying it. Alternatively, the separate optional Arena API assistant can ask a question, propose a reviewed edit or compare two eligible models. API requests require confirmation and may cost money; Wrytrove does not automate or embed the website.
- UTF-8 (with or without BOM), BOM-marked UTF-16 LE/BE, and LF/CRLF/CR detection and output. Invalid UTF-8, UTF-32 BOMs, and text containing NUL are rejected. The app cannot detect every binary or legacy-encoded file. Mixed line endings are flagged; saving normalizes them after confirmation.
- Opt-out local session recovery, including unsaved content; local snapshots are **unencrypted** and are not a backup.
- A writing surface for ordinary Markdown files: live word count and reading time, an optional daily word goal, quick capture to a folder note, daily notes from an expandable template, outline/tags/backlinks, a bounded local note index and focus/typewriter/zen modes. See **Notes and the writing surface**.
- Optional dictation: click the microphone button in the toolbar, speak, and the text is inserted where the caret is. Audio is recorded in the app and transcribed by a speech server on your own computer. See **Dictation** below.
- Optional, opt-in, single-line inline AI suggestions from a locally addressed Ollama server. Tab accepts a suggestion; Esc dismisses it. The active document's nearby text is sent to Ollama only after opt-in; see **Privacy** below.
- Optional AI actions on one explicit selection (Improve, Fix grammar, Shorten, Expand, Summarize, Bullet points, Explain and Custom). Replace actions open the usual diff review; Explain is read-only. Only the selected text and your instruction are sent, after a separate per-session consent. See **AI actions on a selection** below.
- Save-time external-change check and same-directory temporary-file replacement for native saves. This mitigates common accidental overwrites, but is not a transactional guarantee across all filesystems; see limitations below.

Example buffers are intentionally labeled **SAMPLE**. They are editable but are not files on disk until you save them.

## Run the Windows application from source

**Prerequisites:** Windows 10/11 x64, Node.js 22 or newer, Rust stable (1.90+), Microsoft C++ Build Tools with **Desktop development with C++**, and the Microsoft Edge WebView2 runtime. See [Tauri's Windows prerequisites](https://v2.tauri.app/start/prerequisites/).

Open PowerShell in this project directory:

```powershell
npm ci
npm run tauri dev
```

Build an unsigned Windows x64 installer on Windows:

```powershell
npm ci
npm run tauri build -- --target x86_64-pc-windows-msvc
```

The NSIS setup executable is generated under `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/`. Unsigned builds can trigger Microsoft Defender SmartScreen; obtain and configure a code-signing certificate before public distribution. The installer uses the WebView2 download bootstrapper if the runtime is missing, so that step may require internet access. It is **not** an offline installer.

The included `../.github/workflows/windows.yml` is configured to produce an unsigned Windows x64 installer as a GitHub Actions artifact. Check the repository's **Actions** tab for the latest build result; an artifact is not a tested public release. No signed Windows release is available yet.

### Browser preview (not the Windows application)

```sh
npm ci
npm run dev
```

Open the address Vite prints. This preview exercises the same editing UI. Depending on browser support and permissions, it may use the File System Access API or download a copy when saving; it cannot access native Windows dialogs, file associations, or your PC's Ollama service. It does **not** demonstrate Windows integration.

## Dictation

Dictation turns speech into text in the editor. It is deliberately built so that no audio leaves your computer: the recording is captured inside the app and sent to a speech server running on this machine, not to a cloud service.

**Turning it on.** Open **Settings → Dictation** and turn the switch on. Consent lasts only until the app exits — it is never saved to storage, so a restart always begins with the microphone closed. Then click the microphone button in the toolbar, or press **Ctrl+Shift+M**. Press either again to stop. The status bar shows a pulsing **Listening** chip while a session is live.

**Where the text goes.** Recognised text is inserted at the caret in the active document, in one undo step per spoken chunk. Click into the editor first if you have not already; a document with no caret has nowhere to put the text. Dictation needs an open document.

**The speech server.** Dictation does not transcribe on its own — it needs one of these local servers running, with a model loaded:

| Choose in Settings | Run this on your computer |
| --- | --- |
| speaches / faster-whisper-server (port 8080) | an OpenAI-compatible local transcription server on `http://127.0.0.1:8080` |
| whisper.cpp server (port 5000) | `whisper-server` on `http://127.0.0.1:5000` |
| vosk-server (port 2700) | `vosk-server` on `http://127.0.0.1:2700` |

Those three addresses are the only ones the app can reach for dictation. They are pinned in the desktop capability file and in the app's content security policy, so no setting, file or extension can redirect your audio somewhere else. If the server is not running, or has no model loaded, the failure is reported as a plain sentence and the session closes — it does not retry in the background.

**Privacy.** Recorded audio and the transcript stay on this machine. Wrytrove adds no telemetry, and a dictated transcript is not used for anything except inserting it into your document. Because consent is per-session, a reload or restart cannot leave the microphone open.

## Set up optional AI suggestions

1. Install and start [Ollama for Windows](https://ollama.com/download/windows).
2. In a terminal, download the recommended model:
   ```powershell
   ollama pull qwen2.5-coder:1.5b
   ```
   The model download is separate (approximately 1 GB as of October 2026); inference uses your own CPU/GPU and memory.
3. In the **Windows app**, open **AI suggestions**, read the consent notice, and turn the switch on. Consent lasts only until the app exits; enabling AI again requires another explicit choice. Use **Check connection** if needed. No account or API key is required for a local Ollama model.
4. Type code and pause for a suggestion; press **Tab** to accept or **Esc** to dismiss. `Ctrl+Shift+Space` requests one manually.

The implementation uses Ollama's [`/api/generate`](https://docs.ollama.com/api/generate) fill-in-the-middle `prompt` and `suffix` fields, which require a compatible model. Suggestions are currently **single-line**, may be wrong, and are not semantic/LSP-aware. The quality and latency depend on the model and your computer.

**If *Check connection* reports `HTTP 403`**, Ollama refused the request itself — not a firewall. Builds before this fix sent an `Origin: https://tauri.localhost` header, which Ollama's default CORS allow-list rejects (it allows `tauri://*`, the Linux/macOS origin, but not the Windows one). Update Wrytrove, or add the origin to Ollama and restart it (quit from the tray, then relaunch):

```powershell
[Environment]::SetEnvironmentVariable('OLLAMA_ORIGINS', 'https://tauri.localhost', 'User')
```

`OLLAMA_ORIGINS` is added to Ollama's built-in origins, so nothing else stops working. If a 403 survives that, or you get a connection error instead, Ollama is not running or is not listening on the default `127.0.0.1:11434`.

## AI actions on a selection

AI actions are a separate, deliberately reviewable workflow. Inline suggestions can stay off; actions use the same Ollama model name you entered in the AI panel.

1. Select a range of text in the editor.
2. Open **AI suggestions** (or run **AI actions on selection** from the command palette) and choose an action under **AI actions on a selection**. Optionally add an instruction (for example, “keep it under 100 words”); it is appended to the built-in instruction.
3. Choose **Run on selection** and confirm the one-time-per-session notice. It names the model, the character count and the destination (`127.0.0.1:11434`), and explains that Ollama can route to a cloud model. The notice is asked once per session and again if you change the model.
4. For Improve, Fix grammar, Shorten, Expand, Summarize, Bullet points and Custom, Wrytrove opens the normal **review** dialog with a diff. Apply, edit the replacement first, or reject it. Applying changes only the editor buffer, as one undoable step; nothing is saved automatically.
5. **Explain** shows a read-only answer below the action buttons. It never changes the document.

**Limits:** up to 12,000 characters of selection, 2,000 characters of instruction and 20,000 characters of returned text. Requests time out after 60 seconds and can be cancelled. If the selection changes while the model is working, Wrytrove refuses to open the review. If the model returns the same text, there is nothing to review.

**Nothing is sent without an explicit action, and no output is applied automatically.** The selected text is framed as data for the model, but prompt injection is still possible; review the diff critically. File paths, filenames, other tabs and folder contents are not sent. See **Privacy** for the full boundary.

### Ask this document (desktop)

Inside the AI panel (**Ask this document**), you can ask a read-only question about the active document using the same Ollama model behind session consent. Wrytrove retrieves bounded line-numbered excerpts, previews the exact excerpt scope before sending, and checks returned line citations against the active document—displaying verified line references or `citation unavailable` badges without modifying the buffer.

### AI tools from MCP servers (desktop)

Model Context Protocol servers let the assistant use tools instead of only reading text: search a vault, look up a ticket, call your own script. A server is a program, so Wrytrove is deliberately slow about it.

1. Open **Settings → AI tools (MCP) → Add a server…**, choose **stdio** (an executable on this computer) or **HTTP** (a URL), and give it a name. Only configuration is saved.
2. Open a folder and mark it **Trusted** (sidebar → Workspace trust). No server connects while every folder is untrusted, and a server listed inside a project file can never start — only you can add one.
3. Press **Connect**. Wrytrove starts the program with a filtered environment (no shell, no PATH lookup, a short allow-list of variables), performs the MCP handshake, and lists its tools. A failure shows the server's own output.
4. Approve individual tools with the checkboxes. Approval is per server, per tool, for this session only: it is forgotten when you disconnect, mark the folder untrusted, remove the folder, or close the app.
5. In **Ask this document**, approved tools are offered to the model as a catalog. If the model wants one, an approval dialog shows the exact arguments, whether the server calls the tool destructive, and whether it may reach the network. One request per answer; Wrytrove will not chain tool calls.
6. The tool's output is returned to the model fenced and labelled as untrusted data. Logs and stderr stay on your machine.

**Limits:** 16 servers, 512 KiB per protocol message, 256 KiB per tool result, 8 000 characters of arguments, 30 seconds per request, 40 tools in a catalog. **stdio** servers work fully on desktop; an **HTTP** server must be a host already in the app's HTTP allow-list, because that list is a static security boundary rather than a wildcard — the panel reports a blocked host instead of silently failing.

**Nothing runs without a person approving that exact call.** MCP tool output can contain text that looks like instructions; Wrytrove labels it as data and does not follow it, but a model still might. Read the approval dialog.

## Folder browsing and navigation

1. Choose **File → Open folder** or **Open a folder** in the sidebar and read the access notice. Opening a folder replaces the folder view but does not close open files. To work on several projects, choose **File → Add folder to workspace** or the plus button in the folder heading. You can add up to 12 explicitly selected roots. Expand each project and subfolder to browse; remove an individual root with its × button, or close the workspace. **Removing a folder never deletes it or closes its open tabs.** The workspace list is session-only and is not automatically restored; Wrytrove does not read or write VS Code `.code-workspace` files. Every opened root starts **Untrusted** by default (`Workspace trust` in the command palette or sidebar), keeping external tool-broker execution disabled until you explicitly mark a root **Trusted**.
2. Use the **+** beside a project or subfolder to create a file or folder inside it, or choose **Move / Rename note…** in the workspace/command palette to plan a reviewable note rename or move inside the workspace with previewed `[[wikilink]]` updates (flagging ambiguous stem matches before committing). General file deletion and drag-and-drop moving are not provided. Creation is an explicit disk operation: a new file starts empty on disk immediately, then opens for editing; saving edits remains separate. Native creation checks names, the selected root, link/reparse-point parents, and existing destinations; it uses exclusive creation rather than truncating an existing entry. Browser preview cannot atomically distinguish an existing entry that appears during creation, though it does not truncate it; see the safety notes below.
3. Press `Ctrl+Shift+F` (or choose **Edit → Find across tabs & files…**) to search across **Saved files**, **Open tabs** (including unsaved edits, even without a folder open), or **Both**. Toggle **Regex** for JavaScript regular expressions, filter by comma-separated extensions or filenames (for example `.ts, *.md, README.md`), or enter replacement text and click **Preview replace…** to inspect a per-file line diff and choose which files to update before anything writes. Open-tab replacements stay undoable (`Ctrl+Z`); saved-file replacements verify the file hash before atomic replacement and automatically refuse overwriting open dirty tabs. Editing the query, scope, or filters clears old results until you search again. Click a result to jump to that tab/file and line.
4. Use `Ctrl+P` for open tabs, selected folders and opted-in recent native file paths; `Ctrl+G` for a line; and `Ctrl+Shift+P` for the command palette. Quick open shows up to 100 matching items at once—refine the search to see others.

Browsing is lazy. Search and quick-open traversal skip `.git`, `.hg`, `.svn`, `node_modules`, `target`, `dist`, `build`, `coverage`, `.cache`, `.next` and `.venv`; other generated directories and dotfiles may be included. A directory scan is capped at its first 2,000 entries (before sorting); a whole-workspace traversal at 5,000 files and 1,000 directories; each searched file at 2 MiB; and results at 500 matching lines. These are combined limits, not per-root allowances. Invalid or binary-looking text and unreadable items are skipped. The UI reports skipped items, errors and safety-limit truncation, so an incomplete search must not be interpreted as exhaustive. If roots overlap, the same file may occur more than once in search results. File opening has a separate editable-file budget and a native read-only large-file viewer (below). Searching does not replace files or modify the disk.

Desktop folder enumeration, reads and creation attempt to reject symbolic links, non-regular files and Windows reparse points, and native reads are bounded. Creation rechecks each parent and uses an exclusive final create. This is **not** a sandbox against a hostile or changing filesystem: parent-directory links, reparse points and time-of-check/time-of-use races are not comprehensively prevented. On desktop, choosing a folder grants recursive file-access scope, which Tauri's persisted-scope plugin can retain after the view closes or the app restarts. Closing the view or clearing recent files does not revoke that scope. The browser preview requires a browser supporting the File System Access API; browser creation cannot guarantee exclusive creation against another process racing to create the same name.

### Quick capture and open notes

Quick capture appends directly to the saved folder note, not to an editor buffer. If that note is already open, its tab is left unchanged, including any unsaved edits, and may not show the capture. Review the disk version before saving the tab; the normal save conflict check warns if the saved file changed. If the capture succeeds but the note cannot be opened or the view cannot be updated, check the note on disk before retrying to avoid adding the same capture twice. Filesystem races and uncertain write outcomes remain possible; keep backups.

## Large text files (desktop)

When a native file is above the current editable budget, Wrytrove offers a separate **read-only** viewer for files up to 1 GiB. The editable budget is at most 20 MiB and can be lower when the WebView reports low JavaScript heap headroom. Select **Load first window** to begin, or close the viewer before any file content is transferred. Use **Previous window**, **Next window**, or a zero-based **Byte offset** to navigate; only the current text window is shown. UTF-8 is required in the viewer; the ordinary editor keeps its existing encoding support. The viewer is not a live tail: close and reopen if the file changes.

**Find in file** supports case-sensitive literal and JavaScript Unicode regex searches within LF/CRLF-delimited lines. Results give one-based line numbers and half-open UTF-8 byte ranges. Select a result to jump to its byte offset. The search scans in chunks, can be cancelled, skips lines larger than 256 KiB, and stops after 200 matches or when a worker exceeds its time budget. Partial results are labeled as such. **Export matched ranges** downloads a JSON report with offsets, excerpts and completion status; it does not write to the source file.

The viewer is separate from the editor. It does not save or edit the file, syntax-highlight it, render Markdown, build a note index or minimap, compute document statistics, submit AI context, or store the viewed text in recovery. The browser fallback still rejects oversized files rather than loading them in full.

## Markdown preview

Use the **Preview** button, **View → Toggle Markdown preview**, or the command palette to preview the active buffer as Markdown. It updates while you edit and follows the selected tab. Headings, emphasis, code, lists, blockquotes and tables are supported; exact rendering can differ from other Markdown applications. The preview is intentionally conservative: raw HTML is displayed as text, links cannot be clicked and images are replaced with placeholders. No document-specified URLs or local images are loaded. It works without an AI provider or account.

Parsing runs in a separate worker. To protect responsiveness, the preview refuses documents over 150,000 UTF-16 code units or output over 5,000 nodes, and stops waiting after eight seconds. These are preview-only limits: the buffer is unchanged and the editable-file limit still applies. The preview is not a security audit or a full CommonMark implementation. It was tested in Chromium and a Linux native WebKit smoke test; Windows WebView2 remains to be tested.

## Notes and the writing surface

Wrytrove has a writing side for ordinary Markdown files. The notes tools live in the **Notes** menu and the status bar and work on a folder you opened — notes stay `.md` files on disk, and nothing here uploads anything. If a tool needs a folder and none is open, the status bar says so instead of failing silently.

**Live stats and the daily goal.** The status bar shows the word count and, on hover, characters and estimated reading time. Click **Settings → Daily writing goal → Set a goal…** (or the goal chip once one is set) to pick a target; only words you add count, deleting never subtracts, and the counter resets at local midnight. The chip shows progress and never blocks typing.

**Quick capture (`Ctrl+Alt+N`).** Type a thought into the box and choose **Append** (or check *Make each line a task* to turn each line into a `- [ ]` item). The text is appended to the capture note — `Inbox.md` in the open folder by default — under a time heading. Nothing is written until you choose Append. The task list checkbox only rewrites lines that are not already list items. An already-open tab showing the capture note is left unchanged and may not show the capture; review the disk before relying on it.

**Today's note (`Ctrl+Alt+D`).** Opens (or creates) today's note from the daily template, inside the folder configured under **Settings → Daily note folder** (default `Daily`, relative to the open folder). The default filename pattern is `yyyy-mm-dd`; `yyyy-mm`, `yyyy/MM/dd` (as nested folders) and `dd-MM-yyyy` are supported. The template is shared with **Notes → New note from template…** — open that dialog to review or edit it, and to see the placeholders it expands: `{{date}}`, `{{time}}`, `{{title}}`, `{{weekday}}` and `{{iso}}`.

**Outline, tags and links.** `Ctrl+Alt+B` (or the Notes chip in the status bar, or **Notes → Notes, tags & backlinks**) toggles a rail with three views:

- **Outline** — the headings of the active note; click one to jump. `Ctrl+Shift+O` opens the outline as a filterable palette.
- **Tags** — every `#tag` and `tags:` front-matter entry, in this note or across the index.
- **Links** — outgoing `[[wiki links]]` with broken and ambiguous states, backlinks (notes that link here), and orphan notes (indexed notes that nothing links to).

**The local note index.** Cross-note views need an index, built on demand from **Notes → Index folder notes…**. It reads only folders you opened — up to 2,000 indexable notes of up to 512 KB each (`.md`, `.markdown`, `.mdown`, `.mkd`, `.mdx`, `.txt`, `.text`, `.kanban`) — stores nothing on disk, never leaves the machine, and refreshes after saves. Two notes with the same name are reported as ambiguous rather than guessed at. **Notes → Clear note index** discards it at any time; nothing on disk changes. The index is not a live filesystem watcher: files changed outside the app are picked up on the next rebuild.

### Shared & synced folders (OneDrive, Dropbox, iCloud)

Wrytrove works with plain UTF-8 files, so you can store notes in a synced folder (OneDrive, Dropbox, Google Drive, or iCloud Drive), with important precautions:

- **Per-device state stays local:** Session recovery drafts, settings, and note indexes stay in Wrytrove's local WebView directory on each machine and never write lockfiles or hidden metadata into your synced folder.
- **On focus and before saving:** When a desktop window regains focus, unmodified tabs automatically check disk and offer **Reload from disk** if a sync client updated the file. Before saving any modified tab, Wrytrove verifies both filesystem identity and the original SHA-256 hash; if the remote machine synced a newer version, Wrytrove pauses saving and asks whether to reload, save a copy, or overwrite.
- **Avoid simultaneous edits & resolve conflicts safely:** Wait for sync status to settle before editing on another device, and avoid leaving the same note unsaved across two machines. If a sync client produces a conflicted copy (such as `note (conflicted copy).md`), open **Tab context menu → Compare with…** (or **View → Compare tabs or saved version…**) to review differences line by line before merging and deleting the extra copy.
- **Cloud placeholders:** Windows OneDrive *Files On-Demand* dehydrated placeholders may require syncing locally before Wrytrove can read or search them.

**Ask your notes (read-only Q&A, `src/ask-workspace.ts`, `src/ai-provider-adapter.ts`).** In the AI assistant sidebar (**Ask your notes (read-only)**), choose **Current document** or **Workspace notes (open folders)**, select **Ollama (loopback)** or **Arena Cloud API**, and click **Preview scope** at any time to inspect the exact matching passages, destination URL, model ID, character count, and UTF-8 byte count before any request is sent. **Ask** streams read-only output incrementally with **Cancel** (never silently falling back between Ollama and Arena) and verifies `[chunk-N:Lstart-Lend]` citations locally so verified citations jump directly to the referenced file and line while unverified citations remain flagged `citation unavailable`.

**Markdown editing commands.** In a Markdown note with a selection, `Ctrl+B`/`Ctrl+I`/`Ctrl+K` apply bold/italic/link (elsewhere `Ctrl+B` toggles the sidebar). `Ctrl+Shift+1`…`Ctrl+Shift+6` set the heading level, `Ctrl+Shift+Q` quotes, `Ctrl+Shift+U` creates a bullet list, `Ctrl+Shift+D` duplicates a line, `Ctrl+Shift+K` deletes it, and `Alt+↑`/`Alt+↓` move it. Inline code, strikethrough, numbered and task lists, quotes, a fenced code block, smart typography for the selection, sorting, joining and trailing-whitespace trim are searchable in the command palette (`Ctrl+Shift+P`).

**Focus, typewriter and zen.** `F8` focus mode dims everything outside the sentence or paragraph around the caret, `F9` typewriter mode keeps the caret vertically centered, and `F11` zen mode hides the chrome (`Escape` or the status-bar chip exits Zen mode). A chip in the status bar turns the active mode off in one click.

**Writing comforts.** Optional smart typography (Settings; off by default) curls quotes and rewrites `--` and `...` as you type. It only ever rewrites a single typed character — never a paste, never an IME composition, never inside code. The Edit menu's **Smart quotes in selection** applies the same conversion to a selection. Settings also has the editor typeface (monospace, sans or serif), font size (12–24 px, matching zoom bounds), a long-line ruler (80/100/120 columns), spell-check for the editor and the optional **minimap** — a click-to-jump map of the document that disables itself above 400,000 characters rather than stalling the editor.

## Arena and reviewed changes

**Direct API path (desktop only):** Open **Arena** from the top bar or **Edit → Arena**, then choose **API key**. Enter your own eligible Arena API key and an enabled model ID. Choose **Ask a question** (no selection required) or **Propose an edit to selection** (select text in the editor first, then choose **Capture selection**). Inspect the question and captured text, then choose **Send to Arena** and confirm the cloud-consent dialog. The key is held only in memory and cleared when the panel closes; do not paste it into the editor or share it in support messages.

For a side-by-side comparison, enable **Compare two models** and enter two distinct model IDs your account can use. The confirmation identifies both models and explains that **two separate requests** are made and both may incur charges. This is Wrytrove's comparison of API responses, not the Arena website's blind battles, voting, rankings, or website login. Partial failures are shown per model.

Wrytrove sends the question or instruction (up to 4,000 UTF-16 code units), explicitly captured selection if any (up to 12,000), a fixed task instruction and model ID to `https://api.arena.ai/v1/chat/completions`. It does not add the file path or other files, although your text can contain them. Each request is independent: previous questions and answers are not sent. Redirects are disabled; requests can be cancelled and time out after 60 seconds. Responses are displayed as inert text; an edit requires a separate **Review this edit** step and explicit apply, and is never saved automatically. The API key, question, selection and response are cleared from the panel on close and are not intentionally stored by this feature.

**Browser path:** Select the text you intend to change, then open **Arena → Website**. Optionally enter an instruction and choose **Capture selection**; inspect and edit the prepared prompt, then choose **Copy preview**. Use **Open Arena in browser**, sign in normally and paste and submit the text yourself. Return to Wrytrove, choose **Review a pasted change**, paste the replacement, and explicitly apply or reject the diff. Nothing is copied automatically, and the app neither embeds the website nor transfers its login session. If clipboard access is unavailable, the preview is selected for manual `Ctrl+C`. Clipboard contents can be accessible to other apps and may remain after the panel is closed.

A small local check warns about a few potential credential patterns in the prepared website prompt and before an API request. It **can miss secrets or flag harmless examples**, does not verify or redact anything, and is not a security scanner. No warning does not mean the content is safe. Always review what you send; the check does not inspect text copied outside Wrytrove's prepared preview or text sent to Ollama.

Arena website login is **not** API authorization. The default model ID `coding-router-preview` comes from [Arena's API documentation](https://platform.arena.ai/docs/opencode), but API availability, compatible keys/models, free-tier restrictions, billing, limits and terms can change. In particular, a free-router key may be limited to other integrations. Check your own account and current terms; no free access or particular model is promised. A synthetic Linux desktop request with an invalid key returned HTTP 401, exercising the consent and error path; a successful authenticated Arena response has not been verified. Arena and its model providers receive the text you send; check their current API-specific privacy, retention and training terms before sending sensitive information. The website and API can have different policies.

In either workflow, review works on **one nonempty selected range** (up to 100,000 UTF-16 code units). Replacement is applied literally—Markdown fences and explanatory prose are not removed—and line breaks are normalized for the editor. The preview may be truncated or unavailable for a large/complex diff; compare the two complete text boxes before accepting. An empty replacement is not accepted; delete text directly in the editor instead. Applying is a single, isolated undo step and does not save. If the target document changes or closes after capture, Wrytrove refuses the change. Review AI output critically; it can be wrong or unsafe.

## Privacy and storage

- Inline Ollama AI starts off on every launch, even if an older version stored an enabled setting. It runs only after explicit consent for the current session; that consent is not persisted. When enabled, at most 3,500 UTF-16 code units before and 1,200 after the cursor are sent to `http://127.0.0.1:11434`; Wrytrove does not add the file path, but the text itself may contain one. AI actions use a separate consent, asked once per session per model on first use; they send at most 12,000 selected characters plus up to 2,000 characters of instruction, and never add a path or surrounding text. Cancelling the consent sends nothing. Requests are cancelled/ignored when edits or cursor changes make them stale. Wrytrove contains no analytics or account system. The separate, optional Arena API is a **cloud endpoint** and sends only your explicit question or instruction and optional captured text, plus a fixed task instruction, after per-request confirmation, as described above.
- A loopback address by itself does **not** guarantee that Ollama or a selected model will never forward data: [Ollama documents cloud models through its local API](https://docs.ollama.com/api/authentication). Choose a genuinely local model, inspect its configuration and [disable cloud features in Ollama](https://docs.ollama.com/cloud) if appropriate. Follow your organization's policy. Model downloads and installing WebView2 can require network access.
- Dictation starts off on every launch and consent is never persisted, matching the AI-suggestions behaviour. Audio is recorded in the app and sent only to one of three pinned loopback addresses on this computer (`127.0.0.1:8080`, `127.0.0.1:5000`, `127.0.0.1:2700`) that you pick in Settings; the desktop capability file and the content security policy both restrict dictation to those addresses. Nothing is uploaded, and no transcript is stored by Wrytrove.
- Session recovery is on by default and stores open document text, unsaved text, file paths, cursor positions and related metadata in the local WebView IndexedDB database. On desktop, **Settings → Encrypt recovery drafts** (when enabled) seals local recovery drafts with AES-256-GCM using a Windows DPAPI-protected key stored in the local app directory and redacts sealed tab text from the unencrypted snapshot; otherwise recovery copies and browser-preview sessions are unencrypted. Settings are stored in local storage without encryption; OS disk encryption and access controls are separate. Turning off **Remember my session** attempts to delete both the stored session and draft journal; deletion is not a secure erase. If it fails, a persistent warning offers **Retry removal**. File-access scopes are separately persisted by Tauri to restore access after restart and can be inspected or revoked under **Settings → Access leases**.
- Recent native paths are off by default. If enabled, up to 20 are saved in local storage, unencrypted. Turn the setting off or choose **Clear recent files** to remove that list; Wrytrove warns if storage failure prevents clearing it. Recent-file storage is independent of recovery snapshots and the Tauri persisted file-access scope.
- If settings cannot be saved, Wrytrove warns that changes—including a recovery opt-out—may revert after restart. If settings cannot be read, recovery is paused and an existing snapshot is left untouched. If a snapshot cannot be read or is incompatible, Wrytrove also pauses recovery rather than replacing it with example files; save new work separately. An explicit confirmation is required before deleting an unreadable snapshot.
- If recovery storage fills up, Wrytrove leaves the last complete snapshot untouched and tries to store tab metadata separately without document text. It warns that this metadata cannot restore unsaved work. On restart, if that metadata is available, recovery is paused because the complete snapshot may be older; save work to files before removing the old copies. If even the metadata cannot be saved, this warning cannot be preserved across a restart.
- When a native tab is active and the window regains focus, Wrytrove checks its authorized file for external changes. Clean tabs offer **Reload from disk**; dirty tabs keep their edits and retain the save-time conflict check. Read failures are reported, and changes between checks are still possible. Browser tabs are not checked on focus.
- Recovery snapshots are normally written after about 1.2 seconds of inactivity and on a normal native-window close. They can fail, be cleared, or miss the latest keystrokes during a crash. Failed snapshot writes trigger a persistent warning and, if recovery is still unavailable on exit, an unsaved-work prompt. **Save and back up important work.**

### Wrytrove rename compatibility

The app was previously named Morrow. Wrytrove reads old local settings (`morrow.settings.v1`), daily goals (`morrow.goal.v1`) and recovery databases (`morrow-local-session-v1`) when no current-brand record exists. New writes use the `wrytrove.*` / `wrytrove-local-session-v1` names. Old records are not deleted merely by reading them, so a failed migration cannot erase the only recovery copy. The desktop bundle identifier is deliberately kept as `app.morrow.editor`, so the WebView data directory (local storage, IndexedDB recovery and persisted folder access) stays where it was. Changing it would silently move that data. The installer's product name and install folder do change to Wrytrove, so check the installed app's file associations after upgrading.

## Where the caret goes

The caret stays in the editor after menu actions, toolbar buttons, dialogs and saves, so typing, pasting and dictating all land where you left off. If a control needs the caret for itself — the find box, a dialog field, a status-bar selector, or the button you just clicked for keyboard use — it keeps it, and closing that control returns the caret to the editor. Nothing in the app requires you to click back into the document before you can type.

## Current limitations and safety notes

- The ordinary editor and browser opening path have a **20 MiB maximum per file**. Desktop opening can switch to [the read-only large-file viewer](#large-text-files-desktop) above the current editable budget. Native reads are bounded before crossing IPC and reject direct symbolic links or reparse points; open the real file instead. ANSI/legacy code pages, UTF-32, exact preservation of mixed line endings, and binary/hex editing are not implemented.
- Native save writes a temporary file in the destination directory and replaces the destination after flushing. A normal save checks the original read's file identity and content hash, then checks identity and hash again before replacement. If identity is unavailable, including for a dirty tab restored from an older session, Wrytrove asks for conflict resolution instead of silently overwriting; save a copy to preserve both versions. Explicit overwrite bypasses these checks. Filesystem identity values can be reused, so they are not a guarantee against every replacement. New destinations use nonempty validated IPC metadata and exclusive no-clobber creation; if a different destination already exists, Wrytrove asks again before overwriting even if the system dialog already confirmed it. It needs write access to the directory; saving through a symbolic link or reparse point is rejected. The read-back metadata comparison above covers only the attributes and permission bits the standard library exposes; ACLs, ownership, timestamps and extended attributes are not compared, and power-loss durability, network shares, file locks, and Windows-specific edge cases still need testing. Races remain between the final check and replacement and in parent paths. Do not assume it is as robust as a mature editor.
- Folder search is intentionally limited, literal or single-file regex, as described above. There is no extension marketplace, macros, debugger, language-server integration, or autonomous agent with direct file editing. MCP tools exist, but Wrytrove never lets a model act on its own: one tool call, one approval, no chaining. The Rust side of MCP (process spawning) has unit tests written but was not compiled or run in the environment where it was added. Local completion, AI actions, **Ask your notes** Q&A, and optional Arena review are not a full Copilot replacement. AI actions and Q&A have only been unit-tested with mocked transports; a real Ollama or Arena model response on Windows is still unverified.
- After a committed native save or folder-note write, Wrytrove re-reads the file it left behind and compares it with the one it replaced: on Windows the read-only, hidden and system attributes plus the read-only flag, and on Unix the permission bits. A dismissible notice appears **only** when that comparison finds a difference, or when the file could not be read back at all. An ordinary save, a first save of a new file, and a save whose report is missing or unrecognized show no notice. This is a comparison of what the editor can see, not a durability guarantee: Windows ACLs, ownership, timestamps and extended attributes are still not verified, because the staged file is created fresh beside the destination and inherits only the parent directory's inheritable entries. Creating an empty note without writing a template does not use this save transaction. Keep backups and verify important metadata separately.
- Native save errors identify the operation that failed, such as creating, writing or flushing the temporary file, checking the destination, or replacing it. If the replacement result or IPC outcome is uncertain, check the destination before retrying; the editor keeps your unsaved text. A reported stage is not proof of crash durability, metadata preservation or rollback. Directory sync is best-effort where available, and Windows directory replacement is not separately flushed.
- Recovery is best-effort and is not an encrypted vault. If the app cannot refresh a clean restored file from disk, it displays the locally stored copy and warns; unsaved drafts retain their original disk hash for the next save check.
- An installed file association and command-line launch handler are configured but require verification on consumer Windows machines. An unsigned 0.4.0 candidate (an older build; see `CHANGELOG.md` for what the current version contains) passed a targeted installed-app smoke test with synthetic data on a GitHub-hosted Windows Server 2025 VM, including new-file save, external-edit conflict, two-root search and creation, a name collision, compact Settings and preparing a selection for Arena. The Windows test did not open or authenticate with Arena or exercise a real model. Consumer Windows 10/11, file associations, scaling and broader native behavior still require validation before release. Earlier Linux Tauri tests exercised local file paths, a stubbed browser launch, Markdown and a mock Ollama endpoint. These are not a full security, accessibility or interoperability assessment.
- With working session recovery enabled, a normal native-window close keeps unsaved tabs in the local recovery snapshot rather than prompting for each one. Closing an individual dirty tab prompts. If recovery is disabled, paused, or a close-time snapshot fails, the app prompts about unsaved tabs. Recovery is not a backup.
- Rust dependencies are audited by `npm run audit:rust`, which resolves the public RustSec advisory database against every crate in `src-tauri/Cargo.lock`. It runs in CI on every pull request, and it fails on any advisory that offers a patched version — those must be upgraded. Five advisories currently match and are all *informational* (upstream crates that are unmaintained, with no patch release); each one is recorded with its reason in `scripts/rust-advisories.json`, and the checker also fails if an entry there stops matching anything, so the list cannot become a permanent excuse. `npm audit` still cannot see `Cargo.lock`, which is why that check exists. This is not a complete security assessment.
- Accessibility, high-contrast themes, localization, security review, signed release infrastructure, benchmark numbers, and updates are still release blockers. No comparative speed or memory advantage is claimed without measurement.

## Autosave

Autosave is off by default and lives in Settings. When it is on, a file that already has a location is
written two seconds after you stop typing. It deliberately does **not** cover four cases, because
each one needs a decision a timer must not make for you:

- **A page that has never been saved.** It has no destination, so autosave says so once instead of
  inventing a filename or opening a file picker.
- **A browser download.** Writing a "copy" on a timer would create files you never asked for.
- **A file with mixed line endings.** Saving normalizes them irreversibly, so it waits for your Save.
- **A file over 512K characters.** A background write on a large buffer is when an editor feels frozen.

It also skips a file that changed on disk outside Wrytrove: that needs the overwrite / save-a-copy
question, and a dialog appearing while you type is worse than a tab that stays unsaved. Autosave is a
convenience on top of `Ctrl+S`, not a replacement for it, and it is not a backup.

## Shortcuts

| Action | Shortcut |
|---|---|
| New / open / save | `Ctrl+N` / `Ctrl+O` / `Ctrl+S` |
| Save as / close tab | `Ctrl+Shift+S` / `Ctrl+W` |
| Find / replace | `Ctrl+F` / `Ctrl+H` |
| Find in folder / quick open | `Ctrl+Shift+F` / `Ctrl+P` |
| Go to line / command palette | `Ctrl+G` / `Ctrl+Shift+P` |
| Next / previous tab | `Ctrl+Tab` / `Ctrl+Shift+Tab` |
| Toggle sidebar / wrap | `Ctrl+B` / `Alt+Z` |
| Settings | `Ctrl+,` |
| Bold / italic / link (Markdown selection) | `Ctrl+B` / `Ctrl+I` / `Ctrl+K` |
| Heading level 1–6 | `Ctrl+Shift+1` … `Ctrl+Shift+6` |
| Quote / bullet list | `Ctrl+Shift+Q` / `Ctrl+Shift+U` |
| Duplicate / delete line | `Ctrl+Shift+D` / `Ctrl+Shift+K` |
| Move line up / down | `Alt+↑` / `Alt+↓` |
| Quick capture / today's note | `Ctrl+Alt+N` / `Ctrl+Alt+D` |
| Notes panel / outline palette | `Ctrl+Alt+B` / `Ctrl+Shift+O` |
| Focus / typewriter / zen | `F8` / `F9` / `F11` |
| Zoom in / out / reset | `Ctrl++` / `Ctrl+-` / `Ctrl+0` |
| Dictate (start / stop) | `Ctrl+Shift+M` |
| Request AI / accept / dismiss | `Ctrl+Shift+Space` / `Tab` / `Esc` |

New, open, save, save as, close tab, find, replace, quick open, go to line, split view, Settings,
command palette and Ask Document all have editable rows in Settings → Custom shortcuts. Inline
formatting chords (`Ctrl+B`, `Ctrl+I`, `Ctrl+K`) and tab cycling stay fixed: their meaning depends on
what is selected, so they are resolved before your bindings are consulted. A chord that this app could
never fire — anything not starting with `Ctrl` — is refused when you type it rather than saved and
silently ignored.

## Development and tests

```sh
npm ci
npm run build
npm test
npx playwright install --only-shell chromium
npm run test:e2e        # starts the preview server automatically
```

Rust backend tests (with the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/) installed):

```sh
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

The tests cover the real generated local/remote Tauri IPC capability boundary (with a Linux mock runtime), bounded Ollama responses, browser-prompt consent/stale-target behavior, settings/AI-consent failures, recovery preservation and removal, partial file-opening failures, selected color-contrast checks, folder-search limits and cancellation, change-review validation/undo, Markdown preview limits and inert rendering, credential-warning heuristics, and an injected Arena transport. Browser tests use mock folder handles and inject storage/picker failures; Arena tests use a fake transport, not a live API key. Native Rust tests exercise bounded listing/reading, exclusive creation, metadata validation and file writes; they do not test all Windows reparse-point races or every filesystem. None substitutes for hands-on Windows/WebView2 testing, a real Arena API request or a complete accessibility/security audit. The Windows workflow is configured to run the browser tests as well as the frontend and Rust tests.

The frontend is TypeScript, CodeMirror 6 and Vite. The Windows shell and native file handling use Tauri 2 / Rust and the system WebView2 runtime; language modes are loaded on demand. See [`PRODUCT-RESEARCH-2026.md`](PRODUCT-RESEARCH-2026.md) for current product research and the proposed roadmap, and [`RESEARCH-AND-ROADMAP.md`](RESEARCH-AND-ROADMAP.md) for the earlier technical plan.

## License

[MIT](../LICENSE) for this project's code. Dependencies and any separately downloaded AI models have their own licenses; review them before redistribution. See [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md) for an initial direct-dependency inventory and the remaining distribution audit. The suggested `qwen2.5-coder:1.5b` model is distributed separately under its own terms.
