import { openUrl } from '@tauri-apps/plugin-opener';
import { desktop, fileName } from './platform';
import { MAX_REVIEW_CHARS, makeReviewTarget, normalizeReplacement, reviewDiff, summarizeReviewDiff, type ReviewTarget } from './change-review';
import { aiAttemptLedger, previewAiPayload } from './ai-provider';
import { ARENA_API_ENDPOINT, ARENA_KEYS_URL, ARENA_PRIVACY_URL, ARENA_WEBSITE, MAX_ARENA_CONTEXT, buildArenaRequest, buildBrowserPrompt, requestArenaBatch, type ArenaMode, type ArenaRequest } from './arena';
import { findPotentialSecrets } from './sensitive-text';
import { sha256, encodeFile, decodeFile } from './encoding';
import { isSafeRelativePath } from './daily';
import { comparablePath } from './access-panel';
import { isAccessRevokedError } from './access-revocation';
import { ExternalChangeError, writeTo, type NativeSaveMetadata, type OpenedFile } from './platform';
import { scanNoteRoots, type NoteScan } from './note-index-scan';
import {
  executeNoteMoveTransaction,
  planNoteMove,
  type NoteFileSnapshot,
  type NoteMovePlan,
  type NoteTransactionFs,
} from './note-transaction';
import {
  DEFAULT_TOOL_POLICY,
  WorkspaceTrustGate,
  type ActiveToolSession,
  type BrokeredProcessHandle,
  type ToolApprovalRequest,
  type ToolResourcePolicy,
  type WorkspaceTrustDescriptor,
  type WorkspaceTrustState,
} from './tool-broker';
import { MAX_WORKSPACE_ROOTS, MAX_SEARCH_RESULTS, createWorkspaceEntry, listWorkspaceDirectory, readWorkspaceFile, pickWorkspace, rankWorkspaceFiles, searchOpenDocuments, searchWorkspace, walkWorkspace, validateNewEntryName, type DirectoryListing, type NewWorkspaceEntryKind, type OpenSearchDocument, type SearchScope, type UnifiedSearchResult, type WorkspaceDirectory, type WorkspaceFile } from './workspace';
import { applyWorkspaceReplacePlan, planWorkspaceReplace, type PlannedFileReplace, type WorkspaceReplacePlan } from './workspace-replace';
import { McpRegistry, sanitizeMcpServers, type McpServerConfig, type McpServerStatus, type McpTransport } from './mcp';
import { createMcpTransportFactory, readMcpDiagnostics, stopAllMcpServers } from './mcp-transport';
import {
  approveHttpHost,
  forgetHttpHost,
  listApprovedHttpHosts,
} from './mcp-http-transport';
import { describeMcpRequestProblem, parseMcpOrigin, sanitizeMcpHttpHosts, MCP_HTTP_MAX_HOSTS } from './mcp-http';

import type { WorkbenchCommand } from './services/types';

type IterableDirectory = FileSystemDirectoryHandle & { values(): AsyncIterableIterator<FileSystemHandle> };
const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const value = document.querySelector<T>(selector);
  if (!value) throw new Error(`Missing element ${selector}`);
  return value;
};
const element = <T extends keyof HTMLElementTagNameMap>(tag: T, className = ''): HTMLElementTagNameMap[T] => {
  const result = document.createElement(tag); result.className = className; return result;
};
interface ConfirmButton { id: string; label: string; style?: 'primary' | 'danger'; }
export interface OpenDocument { id: string; name: string; detail: string; path: string | null; }
export interface WorkbenchHost {
  toast(message: string): void;
  confirm(title: string, message: string, buttons: ConfirmButton[], eyebrow?: string): Promise<string>;
  action(name: string): Promise<void>;
  dispatchCommand?(command: WorkbenchCommand): Promise<void>;
  captureSelection(): ReviewTarget;
  targetIsCurrent(target: ReviewTarget): boolean;
  applyReview(target: ReviewTarget, replacement: string): void;
  focusEditor(): void;
  showAiActions(): void;
  showAskDocument?(): void;
  getCommandShortcut?(action: string): string | undefined;
  dirtyWorkspacePaths?(): string[];
  activeWorkspaceRelative?(): string | null;
  rebuildNoteIndexAfterMove?(): Promise<void>;
  onNoteMoved?(rootName: string, oldPath: string, newPath: string, updatedPaths: readonly string[]): Promise<void>;
  lineCount(): number;
  goToLine(line: number, column?: number): void;
  openWorkspaceFile(entry: WorkspaceFile, line?: number, column?: number): Promise<void>;
  openRecent(path: string): Promise<void>;
  /** Open a note that lives at a folder-relative path, creating it from `template` if missing. */
  openFolderNote(rootName: string | null, relative: string, template: string): Promise<void>;
  /** Append text to a note at a folder-relative path, creating it when absent. */
  appendToFolderNote(rootName: string | null, relative: string, text: string, header?: string): Promise<void>;
  /** Notify the host after a workspace change or successful folder write. */
  onIndexChanged(workspaceChanged?: boolean): void;
  listOpenDocuments(): OpenDocument[];
  openDocumentsForSearch?(): OpenSearchDocument[];
  switchDocumentAndGoTo?(id: string, line: number, column?: number): void;
  openTabStateForFile?(entry: WorkspaceFile): Promise<'dirty' | 'clean' | 'none'> | 'dirty' | 'clean' | 'none';
  applyOpenReplace?(docId: string, expectedRevision: number, nextText: string): Promise<void> | void;
  writeReplacedWorkspaceFile?(entry: WorkspaceFile, bytes: Uint8Array, expectedHash?: string): Promise<void>;
  syncCleanOpenFile?(entry: WorkspaceFile, bytes: Uint8Array, nextText: string, expectedHash?: string): Promise<void> | void;
  recentPaths(): string[];
  switchDocument(id: string): void;
  /** MCP server configuration, owned by settings (`src/mcp.ts` decisions, UI in this class). */
  mcpServers?(): readonly McpServerConfig[];
  saveMcpServers?(servers: readonly McpServerConfig[]): void;
}

type QuickItem =
  | { kind: 'open'; name: string; detail: string; id: string }
  | { kind: 'recent'; name: string; detail: string; path: string }
  | { kind: 'workspace'; name: string; detail: string; file: WorkspaceFile };

export const COMMANDS: { label: string; action: string; shortcut?: string }[] = [
  { label: 'New file', action: 'new', shortcut: 'Ctrl+N' },
  { label: 'Open files', action: 'open', shortcut: 'Ctrl+O' },
  { label: 'Open folder', action: 'open-folder' },
  { label: 'Add folder to workspace', action: 'add-folder' },
  { label: 'Manage workspace trust', action: 'workspace-trust' },
  { label: 'Quick open', action: 'quick-open', shortcut: 'Ctrl+P' },
  { label: 'Find in folder', action: 'find-files', shortcut: 'Ctrl+Shift+F' },
  { label: 'Find across open tabs and folders', action: 'find-all' },
  { label: 'Go to line', action: 'goto-line', shortcut: 'Ctrl+G' },
  { label: 'Find in current file', action: 'find', shortcut: 'Ctrl+F' },
  { label: 'Replace in current file', action: 'replace', shortcut: 'Ctrl+H' },
  { label: 'Quote / unquote line', action: 'quote', shortcut: 'Ctrl+Shift+Q' },
  { label: 'Bullet list', action: 'bullets', shortcut: 'Ctrl+Shift+U' },
  { label: 'Numbered list', action: 'numbers' },
  { label: 'Task list', action: 'tasks' },
  { label: 'Strikethrough', action: 'strike' },
  { label: 'Inline code', action: 'code' },
  { label: 'Fenced code block', action: 'code-block' },
  { label: 'Smart typography in selection', action: 'smart-typography' },
  { label: 'Sort selected lines Z to A', action: 'line-sort-desc' },
  { label: 'Join selected lines', action: 'line-join' },
  { label: 'Trim trailing whitespace', action: 'line-trim-trailing' },
  { label: 'Save file', action: 'save', shortcut: 'Ctrl+S' },
  { label: 'Save as', action: 'save-as', shortcut: 'Ctrl+Shift+S' },
  { label: 'Print or export (HTML / PDF)', action: 'print-export' },
  { label: 'AI actions on selection', action: 'ai-actions' },
  { label: 'Ask this document', action: 'ai-ask', shortcut: 'Ctrl+Shift+A' },
  { label: 'Review pasted change', action: 'review-change' },
  { label: 'Compare tabs or saved version', action: 'compare-files' },
  { label: 'Arena and change review', action: 'arena' },
  { label: 'Close other tabs', action: 'close-other-tabs' },
  { label: 'Close tabs to the right', action: 'close-tabs-right' },
  { label: 'Move tab left', action: 'move-tab-left' },
  { label: 'Move tab right', action: 'move-tab-right' },
  { label: 'Toggle sidebar', action: 'sidebar', shortcut: 'Ctrl+B' },
  { label: 'Toggle split editor', action: 'toggle-split', shortcut: 'Ctrl+\\' },
  { label: 'Toggle word wrap', action: 'wrap', shortcut: 'Alt+Z' },
  { label: 'Toggle Markdown preview', action: 'preview-markdown' },
  { label: 'Toggle focus mode', action: 'focus-mode', shortcut: 'F8' },
  { label: 'Toggle typewriter mode', action: 'typewriter-mode', shortcut: 'F9' },
  { label: 'Toggle zen mode', action: 'zen-mode', shortcut: 'F11' },
  { label: 'Toggle spell-check', action: 'spellcheck' },
  { label: 'Toggle minimap', action: 'minimap' },
  { label: 'Dictate', action: 'dictate', shortcut: 'Ctrl+Shift+M' },
  { label: 'Quick capture', action: 'quick-capture', shortcut: 'Ctrl+Alt+N' },
  { label: "Open today's note", action: 'daily-note', shortcut: 'Ctrl+Alt+D' },
  { label: 'New note from template', action: 'new-template' },
  { label: 'Move or rename note', action: 'move-note' },
  { label: 'Outline of this note', action: 'tab-outline', shortcut: 'Ctrl+Shift+O' },
  { label: 'Toggle notes panel', action: 'notes-panel', shortcut: 'Ctrl+Alt+B' },
  { label: 'Set daily writing goal', action: 'goal' },
  { label: 'Switch theme', action: 'theme' },
  { label: 'Settings', action: 'settings', shortcut: 'Ctrl+,' },
];

interface FolderNoteResult { file: WorkspaceFile; created: boolean; rootName: string; nativeMetadata?: NativeSaveMetadata; }

interface WorkspaceRootState {
  id: number;
  folder: WorkspaceDirectory;
  listings: Map<string, DirectoryListing>;
  expanded: Set<string>;
  rootExpanded: boolean;
}

export class Workbench {
  private roots: WorkspaceRootState[] = [];
  private sessionNativeRoots = new Map<string, { path: string; name: string }>();
  private rootSequence = 0;
  private folderGeneration = 0;
  private createTarget: { root: WorkspaceRootState; parent: WorkspaceDirectory } | null = null;
  private creating = false;
  private searchController: AbortController | null = null;
  private searchScope: SearchScope = 'files';
  private replacePlan: WorkspaceReplacePlan | null = null;
  private replacing = false;
  private quickController: AbortController | null = null;
  private quickItems: QuickItem[] = [];
  private quickGeneration = 0;
  private reviewTarget: ReviewTarget | null = null;
  private reviewTimer = 0;
  private arenaTarget: ReviewTarget | null = null;
  private browserTarget: ReviewTarget | null = null;
  private arenaController: AbortController | null = null;
  private arenaResults: ({ target: ReviewTarget | null; text: string; mode: ArenaMode } | null)[] = [];
  private moveNotes: { root: WorkspaceRootState; relative: string }[] = [];
  private movePlanState: {
    root: WorkspaceRootState;
    plan: NoteMovePlan;
    encodingByPath: Map<string, { encoding: ReturnType<typeof decodeFile>['encoding']; lineEnding: ReturnType<typeof decodeFile>['lineEnding'] }>;
  } | null = null;
  private movingNote = false;
  private readonly trustGate = new WorkspaceTrustGate();
  private mcp: McpRegistry | null = null;
  private mcpRevokedText = '';

  constructor(private readonly host: WorkbenchHost) { this.bind(); }

  /**
   * The MCP registry is created on first use, because its transport factory returns `null` in a
   * browser preview (no native process) and building it eagerly would hide that fact from the UI.
   */
  /**
   * The registry for callers outside this class (the Ask flow), or `null` in a browser preview and
   * whenever no server is connected.
   */
  mcpRegistryForTools(): McpRegistry | null {
    const registry = this.mcpRegistry();
    return registry && registry.statuses().some((status) => status.state === 'ready') ? registry : null;
  }

  /** The workspace id a tool call is charged to: the first trusted root, or `null`. */
  trustedWorkspaceId(): string | null {
    const root = this.roots.find((item) => this.trustGate.getTrust(this.workspaceTrustId(item)) === 'trusted');
    return root ? this.workspaceTrustId(root) : null;
  }

  private mcpRegistry(): McpRegistry | null {
    if (this.mcp) return this.mcp;
    const factory = createMcpTransportFactory();
    if (!factory) return null;
    this.mcp = new McpRegistry({
      trust: this.trustGate,
      broker: this.trustGate.broker,
      createTransport: (server: McpServerConfig): McpTransport => factory(server),
    });
    return this.mcp;
  }

  async action(name: string): Promise<boolean> {
    switch (name) {
      case 'open-folder': await this.openFolder(false); return true;
      case 'add-folder': await this.openFolder(true); return true;
      case 'workspace-trust': this.showWorkspaceTrust(); return true;
      case 'find-files': this.showSearch(); return true;
      case 'find-all': this.showSearch('both'); return true;
      case 'quick-open': this.showQuickOpen(); return true;
      case 'goto-line': this.showGoto(); return true;
      case 'command-palette': this.showCommands(); return true;
      case 'ai-actions': this.host.showAiActions(); return true;
      case 'ai-ask': (this.host.showAskDocument ?? this.host.showAiActions).call(this.host); return true;
      case 'move-note': await this.showMoveNote(); return true;
      case 'review-change': this.openReview(); return true;
      case 'arena': this.showArena(); return true;
      default: return false;
    }
  }

  private show(id: string): void {
    const dialog = $<HTMLDialogElement>(`#${id}`);
    if (!dialog.open) dialog.showModal();
  }
  private error(error: unknown): string { return error instanceof Error ? error.message : String(error); }

  private rootLabel(root: WorkspaceRootState): string {
    const same = this.roots.filter((item) => item.folder.name.toLocaleLowerCase() === root.folder.name.toLocaleLowerCase());
    return same.length > 1 ? `${root.folder.name} (${same.indexOf(root) + 1})` : root.folder.name;
  }

  private async sameFolder(a: WorkspaceDirectory, b: WorkspaceDirectory): Promise<boolean> {
    if (a.kind === 'native' && b.kind === 'native') {
      const key = (path: string): string => {
        const value = path.replace(/[\\/]+$/u, '');
        // Windows paths are case-insensitive in the usual configuration; do not
        // accidentally conflate distinct case-sensitive Unix paths in tests.
        return /^(?:[a-z]:[\\/]|\\\\)/iu.test(path) ? value.replace(/\//gu, '\\').toLowerCase() : value;
      };
      return key(a.path) === key(b.path);
    }
    if (a.kind !== 'browser' || b.kind !== 'browser') return false;
    if (a.handle === b.handle) return true;
    try { return typeof a.handle.isSameEntry === 'function' && await a.handle.isSameEntry(b.handle); }
    catch { return false; }
  }

  private invalidateWorkspaceSearch(message: string): void {
    this.searchController?.abort(); this.searchController = null;
    this.replacePlan = null;
    $('#workspace-search-pane').hidden = false;
    $('#workspace-replace-review').hidden = true;
    $('#workspace-search-run').removeAttribute('disabled'); $('#workspace-search-cancel').hidden = true;
    $('#workspace-search-results').replaceChildren(); $('#workspace-search-issues').hidden = true;
    $('#workspace-search-status').textContent = message;
  }

  private workspaceTrustId(root: WorkspaceRootState): string {
    return root.folder.kind === 'native'
      ? `native:${comparablePath(root.folder.path)}`
      : `browser:${root.id}:${root.folder.name}`;
  }

  /** Current trust state per open workspace root (always `untrusted` by default). */
  listWorkspaceTrust(): WorkspaceTrustDescriptor[] {
    return this.roots.map((root) => {
      const workspaceId = this.workspaceTrustId(root);
      return {
        workspaceId,
        label: this.rootLabel(root),
        trust: this.trustGate.getTrust(workspaceId),
        approvedTools: this.trustGate.broker.listApprovedTools(workspaceId).length,
        activeTools: this.trustGate.broker.getWorkspaceActiveCount(workspaceId),
      };
    });
  }

  getRootTrustState(rootId: number): WorkspaceTrustState {
    const root = this.roots.find((item) => item.id === rootId);
    return root ? this.trustGate.getTrust(this.workspaceTrustId(root)) : 'untrusted';
  }

  /** Gate any external command execution workflow behind explicit root trust and tool approval. */
  canExecuteExternalTool(rootId: number, toolId: string): boolean {
    const root = this.roots.find((item) => item.id === rootId);
    if (!root) return false;
    return this.trustGate.canExecuteTool(this.workspaceTrustId(root), toolId);
  }

  approveExternalTool(rootId: number, req: Omit<ToolApprovalRequest, 'workspaceId'>): void {
    const root = this.roots.find((item) => item.id === rootId);
    if (!root) throw new Error('Workspace root is not open.');
    this.trustGate.broker.approveTool({ ...req, workspaceId: this.workspaceTrustId(root) });
  }

  startBrokeredTool(input: {
    rootId: number;
    toolId: string;
    sourceEnv: Readonly<Record<string, string | undefined>>;
    policy?: Partial<ToolResourcePolicy>;
    spawn: (executablePath: string, env: Record<string, string>, policy: ToolResourcePolicy) => BrokeredProcessHandle;
  }): ActiveToolSession {
    const root = this.roots.find((item) => item.id === input.rootId);
    if (!root) throw new Error('Workspace root is not open.');
    return this.trustGate.broker.startTool({
      workspaceId: this.workspaceTrustId(root),
      toolId: input.toolId,
      sourceEnv: input.sourceEnv,
      policy: input.policy,
      spawn: input.spawn,
    });
  }

  private async openFolder(add: boolean): Promise<void> {
    if (add && this.roots.length >= MAX_WORKSPACE_ROOTS) { this.host.toast(`A workspace can contain up to ${MAX_WORKSPACE_ROOTS} folders.`); return; }
    const choice = await this.host.confirm(add ? 'Add a folder?' : 'Choose a folder?', add
      ? 'Choose another folder to add. Wrytrove can read its files and may write there when you explicitly save or create an item. It does not run folder contents. Open files remain open. Desktop access to selected paths may remain in Wrytrove’s saved file-access scope after removal.'
      : 'Wrytrove can read files inside the folder you select, and may write there when you explicitly save or create an item. Searches stay on this device and do not change files. Opening a folder replaces the current folder view but leaves open files alone. On desktop, selected folder access may remain in Wrytrove’s saved file-access scope after the folder view is closed.', [
      { id: 'cancel', label: 'Cancel' }, { id: 'choose', label: 'Choose folder', style: 'primary' },
    ], 'FOLDER ACCESS');
    if (choice !== 'choose') return;
    try {
      const selected = await pickWorkspace();
      if (!selected) return;
      if (add) {
        for (const existing of this.roots) {
          if (await this.sameFolder(existing.folder, selected)) { this.host.toast('That folder is already in the workspace.'); return; }
        }
      } else this.closeFolder(false);
      this.invalidateWorkspaceSearch('Workspace changed; run the search again.');
      this.quickController?.abort(); this.quickGeneration++;
      const root: WorkspaceRootState = { id: ++this.rootSequence, folder: selected, listings: new Map(), expanded: new Set(), rootExpanded: true };
      this.roots.push(root);
      this.trustGate.registerWorkspace(this.workspaceTrustId(root), this.rootLabel(root));
      this.host.onIndexChanged(true);
      const generation = ++this.folderGeneration;
      this.updateWorkspaceHeading();
      $('#workspace-tree-status').textContent = `Loading ${selected.name}…`;
      try {
        const listing = await listWorkspaceDirectory(selected);
        if (selected.kind === 'native') {
          this.sessionNativeRoots.set(comparablePath(selected.path), { path: selected.path, name: selected.name });
        }
        if (generation !== this.folderGeneration || !this.roots.includes(root)) return;
        root.listings.set('', listing); this.renderTree();
      } catch (readError) {
        if (this.roots.includes(root)) {
          this.roots = this.roots.filter((item) => item !== root);
          this.trustGate.unregisterWorkspace(this.workspaceTrustId(root));
          this.updateWorkspaceHeading();
          this.renderTree();
          this.host.onIndexChanged(true);
        }
        throw readError;
      }
    } catch (error) {
      if (isAccessRevokedError(error)) {
        const message = 'Access to this folder was revoked. Restore it in Settings → Access leases, then choose the folder again.';
        $('#workspace-tree-status').textContent = message;
        this.host.toast(message);
        return;
      }
      $('#workspace-tree-status').textContent = `Could not read folder: ${this.error(error)}`;
      this.host.toast(`Could not open folder: ${this.error(error)}`);
    }
  }

  private updateWorkspaceHeading(): void {
    $('#workspace-section').hidden = this.roots.length === 0;
    if (!this.roots.length) return;
    $('#workspace-name').textContent = this.roots.length === 1 ? this.roots[0].folder.name : `WORKSPACE · ${this.roots.length} FOLDERS`;
    $('#workspace-name').title = this.roots.map((root) => root.folder.kind === 'native' ? root.folder.path : root.folder.name).join('\n');
  }

  private closeFolder(showMessage = true): void {
    this.invalidateWorkspaceSearch(''); this.quickController?.abort(); this.quickGeneration++;
    const hadRoots = this.roots.length > 0;
    this.folderGeneration++; this.roots = [];
    this.trustGate.clear();
    void this.stopMcp('Workspace closed; MCP servers were stopped.');
    if (hadRoots) this.host.onIndexChanged(true);
    this.updateWorkspaceHeading();
    $('#workspace-tree').replaceChildren(); $('#workspace-tree-status').textContent = '';
    if (showMessage) this.host.toast('Workspace closed. Open files remain open. Previously granted desktop access may still be stored.');
  }

  private removeRoot(root: WorkspaceRootState): void {
    if (!this.roots.includes(root)) return;
    this.folderGeneration++; this.roots = this.roots.filter((item) => item !== root);
    this.trustGate.unregisterWorkspace(this.workspaceTrustId(root));
    void this.stopMcp('A folder was removed from the workspace; MCP servers were stopped.');
    this.host.onIndexChanged(true);
    this.invalidateWorkspaceSearch('Workspace changed; run the search again.');
    this.quickController?.abort(); this.quickGeneration++;
    this.updateWorkspaceHeading(); this.renderTree();
    this.host.toast('Folder removed from the workspace, not deleted. Open files remain open; desktop access may still be stored.');
  }

  private async refreshFolder(): Promise<void> {
    if (!this.roots.length) return;
    const generation = ++this.folderGeneration;
    this.host.onIndexChanged();
    this.invalidateWorkspaceSearch('Folder view refreshed; run the search again.');
    this.quickController?.abort(); this.quickGeneration++;
    for (const root of this.roots) { root.listings.clear(); root.expanded.clear(); root.rootExpanded = true; }
    $('#workspace-tree').replaceChildren(); $('#workspace-tree-status').textContent = 'Loading folders…';
    for (const root of this.roots) {
      try {
        const listing = await listWorkspaceDirectory(root.folder);
        if (generation !== this.folderGeneration) return;
        root.listings.set('', listing);
      } catch (error) {
        if (generation !== this.folderGeneration) return;
        this.host.toast(`Could not refresh ${root.folder.name}: ${this.error(error)}`);
      }
    }
    if (generation === this.folderGeneration) this.renderTree();
  }

  private renderTree(): void {
    const tree = $('#workspace-tree'); tree.replaceChildren();
    let skipped = 0, truncated = false, listed = 0;
    const addEntries = (root: WorkspaceRootState, parent: WorkspaceDirectory, depth: number): void => {
      const listing = root.listings.get(parent.relative);
      if (!listing) return;
      skipped += listing.skippedLinks; truncated ||= listing.truncated; listed += listing.entries.length;
      for (const entry of listing.entries) {
        const button = element('button', 'workspace-row'); button.type = 'button';
        button.dataset.rootId = String(root.id); button.dataset.relative = entry.relative;
        button.style.setProperty('--tree-depth', String(Math.min(depth, 20)));
        button.title = `${this.rootLabel(root)}/${entry.relative}`;
        const caret = element('span', 'tree-caret');
        caret.textContent = entry.type === 'directory' ? (root.expanded.has(entry.relative) ? '▾' : '▸') : '·';
        caret.setAttribute('aria-hidden', 'true');
        const label = element('span', 'tree-label'); label.textContent = entry.name;
        button.append(caret, label);
        const detail = this.roots.length > 1 ? `${this.rootLabel(root)}/${entry.relative}` : entry.relative;
        if (entry.type === 'directory') {
          button.setAttribute('aria-expanded', String(root.expanded.has(entry.relative)));
          button.setAttribute('aria-label', `${root.expanded.has(entry.relative) ? 'Collapse' : 'Expand'} folder ${detail}`);
          button.addEventListener('click', () => { void this.toggleDirectory(root, entry); });
        } else {
          button.setAttribute('aria-label', `Open ${detail}`);
          button.addEventListener('click', () => { void this.host.openWorkspaceFile(entry); });
        }
        if (entry.type === 'directory') {
          const line = element('div', 'workspace-directory-line');
          line.append(button, this.createInButton(root, entry, detail)); tree.append(line);
        } else tree.append(button);
        if (entry.type === 'directory' && root.expanded.has(entry.relative)) addEntries(root, entry, depth + 1);
      }
    };
    for (const root of this.roots) {
      const line = element('div', 'workspace-root-line');
      const button = element('button', 'workspace-row workspace-root'); button.type = 'button';
      button.dataset.rootId = String(root.id); button.dataset.relative = '';
      button.setAttribute('aria-expanded', String(root.rootExpanded));
      button.setAttribute('aria-label', `${root.rootExpanded ? 'Collapse' : 'Expand'} project folder ${this.rootLabel(root)}`);
      button.title = root.folder.kind === 'native' ? root.folder.path : root.folder.name;
      const caret = element('span', 'tree-caret'); caret.textContent = root.rootExpanded ? '▾' : '▸'; caret.setAttribute('aria-hidden', 'true');
      const name = element('span', 'tree-label'); name.textContent = this.rootLabel(root);
      button.append(caret, name);
      button.addEventListener('click', () => { root.rootExpanded = !root.rootExpanded; this.renderTree(); this.focusTreeEntry(root, ''); });
      const remove = element('button', 'workspace-root-remove'); remove.type = 'button'; remove.textContent = '×';
      remove.title = `Remove ${this.rootLabel(root)} from workspace (does not delete files)`;
      remove.setAttribute('aria-label', `Remove folder ${this.rootLabel(root)} from workspace`);
      remove.addEventListener('click', () => this.removeRoot(root));
      const trustState = this.trustGate.getTrust(this.workspaceTrustId(root));
      const trustBadge = element('button', `workspace-trust-badge ${trustState}`);
      trustBadge.type = 'button';
      trustBadge.textContent = trustState === 'trusted' ? 'Trusted' : 'Untrusted';
      trustBadge.setAttribute('aria-label', `Workspace trust for ${this.rootLabel(root)}: ${trustState}`);
      trustBadge.title = trustState === 'trusted'
        ? 'Trusted workspace: external tools still require explicit user approval. Click to manage.'
        : 'Untrusted workspace: external command execution is disabled by default. Click to manage.';
      trustBadge.addEventListener('click', () => this.showWorkspaceTrust());
      line.append(button, trustBadge, this.createInButton(root, root.folder, this.rootLabel(root)), remove); tree.append(line);
      if (root.rootExpanded) addEntries(root, root.folder, 1);
    }
    const messages: string[] = [];
    if (this.roots.length && !listed && this.roots.every((root) => root.listings.has(''))) messages.push('No items in the expanded folders.');
    if (skipped) messages.push(`${skipped} link or unsupported item(s) skipped.`);
    if (truncated) messages.push('Large folder listing truncated.');
    $('#workspace-tree-status').textContent = messages.join(' ');
  }

  private async toggleDirectory(root: WorkspaceRootState, directory: WorkspaceDirectory): Promise<void> {
    if (root.expanded.has(directory.relative)) { root.expanded.delete(directory.relative); this.renderTree(); this.focusTreeEntry(root, directory.relative); return; }
    const generation = this.folderGeneration;
    if (!root.listings.has(directory.relative)) {
      $('#workspace-tree-status').textContent = `Loading ${directory.relative}…`;
      try {
        const listing = await listWorkspaceDirectory(directory);
        if (generation !== this.folderGeneration || !this.roots.includes(root)) return;
        root.listings.set(directory.relative, listing);
      } catch (error) { $('#workspace-tree-status').textContent = `Could not read ${directory.relative}: ${this.error(error)}`; return; }
    }
    root.expanded.add(directory.relative); this.renderTree(); this.focusTreeEntry(root, directory.relative);
  }

  private focusTreeEntry(root: WorkspaceRootState, relative: string): void {
    const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('#workspace-tree .workspace-row'));
    rows.find((row) => row.dataset.rootId === String(root.id) && row.dataset.relative === relative)?.focus();
  }

  private createInButton(root: WorkspaceRootState, parent: WorkspaceDirectory, detail: string): HTMLButtonElement {
    const button = element('button', 'workspace-create'); button.type = 'button'; button.textContent = '+';
    button.title = `Create a file or folder in ${detail}`;
    button.setAttribute('aria-label', `Create a file or folder in ${detail}`);
    button.addEventListener('click', () => this.showCreate(root, parent));
    return button;
  }

  private showCreate(root: WorkspaceRootState, parent: WorkspaceDirectory): void {
    if (!this.roots.includes(root)) return;
    this.createTarget = { root, parent };
    $('#workspace-create-location').textContent = `Create inside ${this.rootLabel(root)}${parent.relative ? `/${parent.relative}` : ''}. Existing items are never intentionally overwritten.`;
    $<HTMLInputElement>('#workspace-create-name').value = '';
    $<HTMLSelectElement>('#workspace-create-kind').value = 'file';
    $('#workspace-create-status').textContent = 'Creating a file writes an empty file immediately; save edits separately.';
    this.show('workspace-create-dialog'); $<HTMLInputElement>('#workspace-create-name').focus();
  }

  private async submitCreate(): Promise<void> {
    const target = this.createTarget;
    if (this.creating || !target || !this.roots.includes(target.root)) return;
    const name = $<HTMLInputElement>('#workspace-create-name').value;
    const kind = $<HTMLSelectElement>('#workspace-create-kind').value as NewWorkspaceEntryKind;
    this.creating = true; $<HTMLButtonElement>('#workspace-create-submit').disabled = true; $<HTMLButtonElement>('#workspace-create-cancel').disabled = true;
    $('#workspace-create-status').textContent = 'Creating…';
    try {
      const entry = await createWorkspaceEntry(target.root.folder, target.parent, name, kind);
      if (!this.roots.includes(target.root)) { this.host.toast(`Created ${entry.name}; refresh the folder view to see it.`); return; }
      let refreshed = false;
      try {
        const listing = await listWorkspaceDirectory(target.parent);
        if (this.roots.includes(target.root)) {
          target.root.listings.set(target.parent.relative, listing);
          target.root.rootExpanded = true;
          if (target.parent.relative) target.root.expanded.add(target.parent.relative);
          this.renderTree(); refreshed = true;
        }
      } catch { /* The item already exists; do not imply that creation failed. */ }
      $<HTMLDialogElement>('#workspace-create-dialog').close();
      this.host.onIndexChanged();
      this.host.toast(refreshed ? `Created ${entry.name}.` : `Created ${entry.name}, but the folder view could not refresh.`);
      if (entry.type === 'file') await this.host.openWorkspaceFile(entry);
    } catch (error) { $('#workspace-create-status').textContent = this.error(error); }
    finally { this.creating = false; $<HTMLButtonElement>('#workspace-create-submit').disabled = false; $<HTMLButtonElement>('#workspace-create-cancel').disabled = false; }
  }

  private setSearchScope(scope: SearchScope): void {
    this.searchScope = scope;
    for (const candidate of ['files', 'open', 'both'] as const) {
      $(`#workspace-scope-${candidate}`).setAttribute('aria-pressed', String(candidate === scope));
    }
    const runBtn = $('#workspace-search-run');
    runBtn.textContent = scope === 'open' ? 'Search open tabs' : scope === 'both' ? 'Search all' : 'Search folder';
    if (scope === 'open') {
      $('#workspace-search-status').textContent = 'Search all open editor tabs, including unsaved changes.';
    } else if (scope === 'both') {
      $('#workspace-search-status').textContent = this.roots.length
        ? `Search open tabs and saved files across ${this.roots.length} selected folder(s).`
        : 'No folder open; search will scan open tabs until you open a folder.';
    } else {
      $('#workspace-search-status').textContent = this.roots.length === 1
        ? `Search saved files in ${this.roots[0].folder.name}.`
        : this.roots.length > 1
          ? `Search saved files in ${this.roots.length} selected folders.`
          : 'Open a folder first, or switch scope to Open tabs.';
    }
  }

  private showSearch(preferredScope?: SearchScope): void {
    const scope: SearchScope = preferredScope
      ? (preferredScope === 'both' && !this.roots.length ? 'open' : preferredScope)
      : (this.roots.length ? 'files' : 'open');
    $('#workspace-search-pane').hidden = false;
    $('#workspace-replace-review').hidden = true;
    this.replacePlan = null;
    this.setSearchScope(scope);
    this.show('workspace-search-dialog');
    $<HTMLInputElement>('#workspace-query').focus();
  }

  private showSearchIssueList(issues: readonly string[]): void {
    const details = $<HTMLDetailsElement>('#workspace-search-issues');
    const list = $('#workspace-search-issues-list'); list.replaceChildren();
    details.hidden = issues.length === 0;
    for (const issue of issues) { const item = element('li'); item.textContent = issue; list.append(item); }
  }

  private addUnifiedSearchResult(result: UnifiedSearchResult): void {
    const button = element('button', 'result-row'); button.type = 'button';
    const header = element('div', 'result-row-head');
    const heading = element('strong');
    let locationText = `${result.label}:${result.line}:${result.column}`;
    if (result.source === 'file' && result.root && result.file) {
      const root = this.roots.find((item) => item.folder === result.root);
      const prefix = root && this.roots.length > 1 ? `${this.rootLabel(root)}/` : '';
      locationText = `${prefix}${result.file.relative}:${result.line}:${result.column}`;
    }
    heading.textContent = locationText;
    const badge = element('span', 'result-badge');
    badge.textContent = result.source === 'open'
      ? (result.dirty ? 'Unsaved tab' : 'Open tab')
      : (result.staleDisk ? 'Saved file · tab edited' : 'Saved file');
    header.append(heading, badge);
    const preview = element('small'); preview.textContent = result.preview;
    button.append(header, preview);
    button.addEventListener('click', () => {
      this.searchController?.abort();
      $<HTMLDialogElement>('#workspace-search-dialog').close();
      if (result.source === 'open' && result.docId) {
        if (this.host.switchDocumentAndGoTo) this.host.switchDocumentAndGoTo(result.docId, result.line, result.column);
        else { this.host.switchDocument(result.docId); this.host.goToLine(result.line, result.column); }
      } else if (result.file) {
        void this.host.openWorkspaceFile(result.file, result.line, result.column);
      }
    });
    $('#workspace-search-results').append(button);
  }

  private async runSearch(): Promise<void> {
    const folders = this.roots.map((root) => root.folder);
    const scope = this.searchScope;
    if (scope === 'files' && !folders.length) {
      $('#workspace-search-status').textContent = 'Open a folder first, or switch scope to Open tabs.';
      return;
    }
    this.searchController?.abort();
    const controller = new AbortController(); this.searchController = controller;
    const generation = this.folderGeneration;
    const query = $<HTMLInputElement>('#workspace-query').value;
    const extensions = $<HTMLInputElement>('#workspace-filter').value;
    const caseSensitive = $<HTMLInputElement>('#workspace-case').checked;
    const regex = $<HTMLInputElement>('#workspace-regex').checked;
    $('#workspace-search-pane').hidden = false;
    $('#workspace-replace-review').hidden = true;
    $('#workspace-search-results').replaceChildren(); $('#workspace-search-issues').hidden = true;
    $('#workspace-search-run').setAttribute('disabled', ''); $('#workspace-search-cancel').hidden = false;
    $('#workspace-search-status').textContent = scope === 'open' ? 'Searching open tabs…' : 'Searching locally…';
    try {
      let totalMatches = 0;
      let totalFiles = 0;
      let totalSkipped = 0;
      let truncated = false;
      const issues: string[] = [];

      if (scope === 'open' || scope === 'both') {
        const docs = this.host.openDocumentsForSearch?.() ?? [];
        const openSummary = searchOpenDocuments(docs, {
          query,
          extensions,
          caseSensitive,
          regex,
          signal: controller.signal,
          limit: MAX_SEARCH_RESULTS,
          onResult: (item) => {
            if (!controller.signal.aborted) this.addUnifiedSearchResult(item);
          },
        });
        totalMatches += openSummary.matches;
        totalFiles += openSummary.files;
        totalSkipped += openSummary.skipped;
        if (openSummary.truncated) truncated = true;
        issues.push(...openSummary.issues);
      }

      if (!controller.signal.aborted && !truncated && (scope === 'files' || scope === 'both') && folders.length > 0) {
        const result = await searchWorkspace(folders, {
          query,
          extensions,
          caseSensitive,
          regex,
          signal: controller.signal,
          onResult: (item) => {
            if (generation !== this.folderGeneration || controller.signal.aborted) return;
            if (totalMatches >= MAX_SEARCH_RESULTS) { truncated = true; controller.abort(); return; }
            totalMatches++;
            const state = this.host.openTabStateForFile?.(item.file);
            const staleDisk = state === 'dirty';
            this.addUnifiedSearchResult({
              source: 'file',
              root: item.root,
              file: item.file,
              label: item.file.relative,
              staleDisk,
              line: item.line,
              column: item.column,
              preview: item.preview,
            });
          },
          onProgress: (progress) => {
            if (this.searchController === controller && !controller.signal.aborted) {
              $('#workspace-search-status').textContent = `Searching… ${totalFiles + progress.files} item(s) considered, ${totalSkipped + progress.skipped} skipped.`;
            }
          },
        });
        totalFiles += result.files;
        totalSkipped += result.skipped;
        if (result.truncated) truncated = true;
        issues.push(...result.issues);
      }
      if (this.searchController !== controller) return;
      const cancelled = controller.signal.aborted && !truncated;
      const state = cancelled ? 'Cancelled' : truncated ? 'Stopped at a safety limit' : 'Finished';
      const scopeLabel = scope === 'open' ? 'Open tabs only.' : scope === 'both' ? 'Covers open tabs and saved files.' : 'Search covers saved files only.';
      $('#workspace-search-status').textContent = `${state}: ${totalMatches} matching line(s), ${totalFiles} file(s) considered, ${totalSkipped} item(s) skipped. ${scopeLabel}`;
      this.showSearchIssueList(issues);
    } catch (error) {
      if (this.searchController === controller) $('#workspace-search-status').textContent = this.error(error);
    } finally {
      if (this.searchController === controller) {
        this.searchController = null;
        $('#workspace-search-run').removeAttribute('disabled'); $('#workspace-search-cancel').hidden = true;
      }
    }
  }

  private renderReplaceDiff(container: HTMLElement, item: PlannedFileReplace): void {
    if (!item.diff) {
      container.textContent = 'Diff preview is unavailable for this file size/complexity. Replacement applies to matched lines only.';
      return;
    }
    let lines = 0;
    for (const change of item.diff) {
      const chunks = change.value.split(/(?<=\n)/u);
      for (const line of chunks) {
        if (!line) continue;
        if (lines++ >= 120) break;
        const span = element('span', change.added ? 'diff-added' : change.removed ? 'diff-removed' : 'diff-same');
        span.textContent = `${change.added ? '+' : change.removed ? '−' : ' '} ${line.replace(/\n$/u, '')}`;
        container.append(span);
      }
      if (lines >= 120) break;
    }
    if (lines >= 120) {
      const note = element('span', 'diff-same');
      note.textContent = '… diff preview truncated at 120 lines';
      container.append(note);
    }
  }

  private async previewWorkspaceReplace(): Promise<void> {
    if (this.replacing) return;
    const folders = this.roots.map((root) => root.folder);
    const scope = this.searchScope;
    if (scope === 'files' && !folders.length) {
      $('#workspace-search-status').textContent = 'Open a folder first, or switch scope to Open tabs.';
      return;
    }
    this.searchController?.abort();
    const controller = new AbortController();
    this.searchController = controller;
    $('#workspace-search-run').setAttribute('disabled', '');
    $('#workspace-search-cancel').hidden = false;
    $('#workspace-search-status').textContent = 'Building per-file replacement preview (nothing modified)…';
    try {
      const plan = await planWorkspaceReplace({
        query: $<HTMLInputElement>('#workspace-query').value,
        replacement: $<HTMLInputElement>('#workspace-replace').value,
        extensions: $<HTMLInputElement>('#workspace-filter').value,
        caseSensitive: $<HTMLInputElement>('#workspace-case').checked,
        regex: $<HTMLInputElement>('#workspace-regex').checked,
        scope,
        roots: folders,
        openDocs: this.host.openDocumentsForSearch?.() ?? [],
        openTabStateForFile: (entry) => this.host.openTabStateForFile?.(entry) ?? 'none',
        signal: controller.signal,
        onProgress: ({ considered, matchedFiles }) => {
          if (this.searchController === controller && !controller.signal.aborted) {
            $('#workspace-search-status').textContent = `Scanning ${considered} file(s)… ${matchedFiles} file(s) with changes so far.`;
          }
        },
      });
      if (this.searchController !== controller) return;
      if (plan.cancelled) {
        $('#workspace-search-status').textContent = 'Replacement preview cancelled. Nothing was modified.';
        return;
      }
      if (!plan.items.length) {
        $('#workspace-search-status').textContent = `No matches to replace across ${plan.filesConsidered} file(s).`;
        this.showSearchIssueList(plan.skippedIssues);
        return;
      }
      this.replacePlan = plan;
      this.renderReplaceReview(plan);
    } catch (error) {
      if (this.searchController === controller) $('#workspace-search-status').textContent = this.error(error);
    } finally {
      if (this.searchController === controller) {
        this.searchController = null;
        $('#workspace-search-run').removeAttribute('disabled');
        $('#workspace-search-cancel').hidden = true;
      }
    }
  }

  private renderReplaceReview(plan: WorkspaceReplacePlan): void {
    $('#workspace-search-pane').hidden = true;
    $('#workspace-replace-review').hidden = false;
    const list = $('#workspace-replace-list');
    list.replaceChildren();
    const openCount = plan.items.filter((item) => item.kind === 'open').length;
    const diskCount = plan.items.filter((item) => item.kind === 'file').length;
    $('#workspace-replace-summary').textContent = `Previewing ${plan.totalReplacements} replacement(s) across ${plan.items.length} file(s) (${openCount} open tab, ${diskCount} saved file)${plan.truncated ? ' (safety limit reached)' : ''}. Nothing has been changed yet.`;
    for (const item of plan.items) {
      const card = element('article', 'replace-card');
      const header = element('div', 'replace-card-header');
      const label = element('label');
      const checkbox = element('input') as HTMLInputElement;
      checkbox.type = 'checkbox';
      checkbox.checked = true;
      checkbox.dataset.replaceKey = item.key;
      const nameSpan = element('span');
      nameSpan.textContent = item.label;
      label.append(checkbox, nameSpan);
      const meta = element('span', 'replace-card-meta');
      const kindLabel = item.kind === 'open' ? 'Open tab (undoable)' : 'Saved file (writes atomically)';
      const deltaLabel = item.diffSummary.addedLines !== null
        ? `+${item.diffSummary.addedLines}/−${item.diffSummary.removedLines}`
        : 'diff unavailable';
      meta.textContent = `${kindLabel} · ${item.replacements} match(es) · ${deltaLabel}`;
      header.append(label, meta);
      const diffBox = element('pre', 'review-diff');
      this.renderReplaceDiff(diffBox, item);
      card.append(header, diffBox);
      list.append(card);
    }
    const skippedDetails = $<HTMLDetailsElement>('#workspace-replace-skipped');
    const skippedList = $('#workspace-replace-skipped-list');
    skippedList.replaceChildren();
    skippedDetails.hidden = plan.skippedIssues.length === 0;
    for (const note of plan.skippedIssues) {
      const li = element('li'); li.textContent = note; skippedList.append(li);
    }
    this.updateReplaceApplyState();
  }

  private updateReplaceApplyState(): void {
    const count = document.querySelectorAll<HTMLInputElement>('#workspace-replace-list input[type="checkbox"]:checked').length;
    const applyBtn = $<HTMLButtonElement>('#workspace-replace-apply');
    applyBtn.disabled = count === 0 || this.replacing;
    applyBtn.textContent = count > 0 ? `Apply to ${count} file(s)` : 'Select files to apply';
  }

  private async applyWorkspaceReplace(): Promise<void> {
    const plan = this.replacePlan;
    if (!plan || this.replacing) return;
    const checked = new Set(
      Array.from(document.querySelectorAll<HTMLInputElement>('#workspace-replace-list input[type="checkbox"]:checked'))
        .map((box) => box.dataset.replaceKey || '')
        .filter(Boolean),
    );
    if (!checked.size) return;
    this.replacing = true;
    $<HTMLButtonElement>('#workspace-replace-apply').disabled = true;
    $<HTMLButtonElement>('#workspace-replace-back').disabled = true;
    $('#workspace-replace-summary').textContent = 'Applying checked replacements…';
    try {
      const outcome = await applyWorkspaceReplacePlan(plan, checked, {
        applyOpenReplace: (docId, expectedRevision, nextText) => this.host.applyOpenReplace?.(docId, expectedRevision, nextText),
        writeDiskReplace: async (item, bytes) => {
          if (!item.file || !this.host.writeReplacedWorkspaceFile) throw new Error('Disk write handler unavailable.');
          await this.host.writeReplacedWorkspaceFile(item.file, bytes, item.expectedHash);
        },
        syncCleanOpenFile: async (item, bytes, nextText) => {
          if (item.file && this.host.syncCleanOpenFile) await this.host.syncCleanOpenFile(item.file, bytes, nextText, item.expectedHash);
        },
      });
      if (outcome.wroteDiskFiles) this.host.onIndexChanged();
      this.replacePlan = null;
      $('#workspace-replace-review').hidden = true;
      $('#workspace-search-pane').hidden = false;
      $('#workspace-search-results').replaceChildren();
      this.showSearchIssueList(outcome.failed);
      const summary = `Applied ${outcome.appliedReplacements} replacement(s) across ${outcome.appliedFiles} file(s)${outcome.failed.length ? `; ${outcome.failed.length} failed` : ''}.`;
      $('#workspace-search-status').textContent = summary;
      this.host.toast(summary);
    } catch (error) {
      $('#workspace-replace-summary').textContent = this.error(error);
    } finally {
      this.replacing = false;
      $<HTMLButtonElement>('#workspace-replace-apply').disabled = false;
      $<HTMLButtonElement>('#workspace-replace-back').disabled = false;
    }
  }

  private showQuickOpen(): void {
    this.quickController?.abort();
    const controller = new AbortController(); this.quickController = controller;
    const generation = ++this.quickGeneration;
    this.quickItems = this.host.listOpenDocuments().map((doc) => ({ kind: 'open', name: doc.name, detail: doc.detail, id: doc.id }));
    const knownPaths = new Set(this.host.listOpenDocuments().map((doc) => doc.path?.toLowerCase()).filter(Boolean));
    for (const path of this.host.recentPaths()) {
      if (knownPaths.has(path.toLowerCase())) continue;
      this.quickItems.push({ kind: 'recent', name: fileName(path), detail: path, path });
      knownPaths.add(path.toLowerCase());
    }
    $<HTMLInputElement>('#quick-input').value = '';
    this.show('quick-dialog'); this.renderQuick();
    $<HTMLInputElement>('#quick-input').focus();
    if (!this.roots.length) { $('#quick-status').textContent = 'Open files and opted-in recent files.'; return; }
    const folders = this.roots.map((root) => root.folder);
    $('#quick-status').textContent = 'Indexing filenames in the selected folders…';
    void walkWorkspace(folders, async (file, _progress, sourceRoot) => {
      if (file.kind === 'native' && knownPaths.has(file.path.toLowerCase())) return;
      if (file.kind === 'native') knownPaths.add(file.path.toLowerCase());
      const root = this.roots.find((item) => item.folder === sourceRoot);
      const detail = root && this.roots.length > 1 ? `${this.rootLabel(root)}/${file.relative}` : file.relative;
      this.quickItems.push({ kind: 'workspace', name: file.name, detail, file });
      if (this.quickItems.length % 50 === 0 && generation === this.quickGeneration) this.renderQuick();
    }, { signal: controller.signal }).then((progress) => {
      if (generation !== this.quickGeneration || controller.signal.aborted) return;
      this.renderQuick();
      $('#quick-status').textContent = `${progress.files} folder file(s) indexed${progress.truncated ? ' (safety limit reached)' : ''}. ${progress.skipped} item(s) skipped.`;
    }).catch(() => { if (generation === this.quickGeneration) $('#quick-status').textContent = 'Could not finish indexing this folder.'; });
  }

  private renderQuick(): void {
    const query = $<HTMLInputElement>('#quick-input').value.trim();
    const list = $('#quick-results'); list.replaceChildren();
    const needle = query.toLowerCase();
    const folderItems = this.quickItems.filter((item): item is Extract<QuickItem, { kind: 'workspace' }> => item.kind === 'workspace');
    const ranked = rankWorkspaceFiles(folderItems.map((item) => ({ name: item.name, relative: item.detail, item })), query, Number.POSITIVE_INFINITY).map(({ item }) => item);
    // Keep the combined list order: each folder match takes the slot of the folder item it replaces.
    const matching: QuickItem[] = [];
    let nextRanked = 0;
    for (const item of this.quickItems) {
      if (item.kind === 'workspace') { if (nextRanked < ranked.length) matching.push(ranked[nextRanked++]); }
      else if (`${item.name} ${item.detail}`.toLowerCase().includes(needle)) matching.push(item);
    }
    const items = matching.slice(0, 100);
    for (const item of items) {
      const button = element('button', 'picker-row'); button.type = 'button';
      const name = element('strong'); name.textContent = item.name;
      const detail = element('small'); detail.textContent = `${item.kind === 'open' ? 'Open tab' : item.kind === 'recent' ? 'Recent' : 'Folder'} · ${item.detail}`;
      button.append(name, detail);
      button.addEventListener('click', () => {
        this.quickController?.abort(); $<HTMLDialogElement>('#quick-dialog').close();
        if (item.kind === 'open') this.host.switchDocument(item.id);
        else if (item.kind === 'recent') void this.host.openRecent(item.path);
        else void this.host.openWorkspaceFile(item.file);
      });
      list.append(button);
    }
    if (!items.length) { const empty = element('p', 'dialog-status'); empty.textContent = 'No matching files.'; list.append(empty); }
    else if (matching.length > items.length) { const note = element('p', 'dialog-status'); note.textContent = `Showing the first ${items.length} matches. Refine your search to see others.`; list.append(note); }
  }

  private showGoto(): void {
    const input = $<HTMLInputElement>('#goto-input');
    input.value = ''; input.max = String(this.host.lineCount());
    $('#goto-status').textContent = `Enter a line from 1 to ${this.host.lineCount()}.`;
    this.show('goto-dialog'); input.focus();
  }
  private submitGoto(): void {
    const line = Number($<HTMLInputElement>('#goto-input').value);
    if (!Number.isInteger(line) || line < 1 || line > this.host.lineCount()) { $('#goto-status').textContent = `Enter a line from 1 to ${this.host.lineCount()}.`; return; }
    $<HTMLDialogElement>('#goto-dialog').close(); this.host.goToLine(line);
  }

  private showCommands(): void {
    $<HTMLInputElement>('#command-input').value = '';
    this.show('command-dialog'); this.renderCommands(); $<HTMLInputElement>('#command-input').focus();
  }
  private renderCommands(): void {
    const query = $<HTMLInputElement>('#command-input').value.trim().toLowerCase();
    const list = $('#command-results'); list.replaceChildren();
    for (const command of COMMANDS.filter((item) => item.label.toLowerCase().includes(query))) {
      const button = element('button', 'picker-row'); button.type = 'button';
      const name = element('strong'); name.textContent = command.label; button.append(name);
      const shortcut = this.host.getCommandShortcut?.(command.action) ?? command.shortcut;
      if (shortcut) { const detail = element('small'); detail.textContent = shortcut; button.append(detail); }
      button.addEventListener('click', () => { $<HTMLDialogElement>('#command-dialog').close(); void this.host.action(command.action); });
      list.append(button);
    }
  }

  /** Open the existing review dialog for an explicit, user-requested AI result. */
  previewChange(target: ReviewTarget, replacement: string): void { this.openReview(target, replacement); }

  private openReview(target?: ReviewTarget, initial = ''): void {
    try {
      const selected = target ?? this.host.captureSelection();
      // Check structure even for an API result, then keep its captured revision and range.
      this.reviewTarget = makeReviewTarget(selected.docId, selected.revision, selected.name, selected.from, selected.to, selected.original);
      $('#review-target').textContent = `Target: ${selected.name} · selected characters ${selected.from + 1}–${selected.to}. Changes are not saved automatically.`;
      $<HTMLTextAreaElement>('#review-before').value = selected.original;
      $<HTMLTextAreaElement>('#review-after').value = initial;
      this.show('review-dialog'); this.renderReview();
      $<HTMLTextAreaElement>('#review-after').focus();
    } catch (error) { this.host.toast(this.error(error)); }
  }

  private renderReview(): void {
    const diff = $('#review-diff'); diff.replaceChildren();
    $('#review-summary').textContent = 'Line counts unavailable';
    const button = $<HTMLButtonElement>('#review-apply');
    const target = this.reviewTarget;
    if (!target) { button.disabled = true; return; }
    let replacement: string;
    try { replacement = normalizeReplacement($<HTMLTextAreaElement>('#review-after').value, target.original); }
    catch (error) { button.disabled = true; $('#review-status').textContent = this.error(error); return; }
    if (!this.host.targetIsCurrent(target)) { button.disabled = true; $('#review-status').textContent = 'The target document changed or was closed. Reject this preview and select the text again.'; return; }
    const changes = reviewDiff(target.original, replacement);
    const summary = summarizeReviewDiff(changes);
    if (summary.addedLines !== null) $('#review-summary').textContent = `+${summary.addedLines} added / −${summary.removedLines} removed · ${summary.unchangedLines} unchanged`;
    if (!changes) {
      diff.textContent = 'Diff is too large or complex to display. Compare the complete selected text and replacement above.';
    } else {
      let lines = 0;
      for (const change of changes) {
        const chunks = change.value.split(/(?<=\n)/u);
        for (const line of chunks) {
          if (!line) continue;
          if (lines++ >= 500) break;
          const span = element('span', change.added ? 'diff-added' : change.removed ? 'diff-removed' : 'diff-same');
          span.textContent = `${change.added ? '+' : change.removed ? '−' : ' '} ${line.replace(/\n$/u, '')}`;
          diff.append(span);
        }
        if (lines >= 500) break;
      }
      if (lines >= 500) { const message = element('span'); message.textContent = '… diff preview truncated; inspect both full text boxes above.'; diff.append(message); }
    }
    const fenced = /^\s*```/u.test(replacement);
    $('#review-status').textContent = fenced ? 'This replacement contains a Markdown fence. It will be applied literally.' : 'The replacement is applied literally; line breaks follow the document settings when saved.';
    button.disabled = false;
  }

  private applyReview(): void {
    if (!this.reviewTarget) return;
    try {
      const replacement = normalizeReplacement($<HTMLTextAreaElement>('#review-after').value, this.reviewTarget.original);
      if (!this.host.targetIsCurrent(this.reviewTarget)) throw new Error('The target document changed or was closed. Select it again before applying.');
      this.host.applyReview(this.reviewTarget, replacement);
      $<HTMLDialogElement>('#review-dialog').close();
      this.host.focusEditor();
      this.host.toast('Change applied to the editor. Review it and save when ready.');
    } catch (error) { $('#review-status').textContent = this.error(error); $<HTMLButtonElement>('#review-apply').disabled = true; }
  }

  private showArena(): void {
    this.arenaTarget = null; this.browserTarget = null;
    this.setArenaPanel('browser');
    $<HTMLTextAreaElement>('#arena-selection').value = '';
    this.clearArenaResults(); this.updateSensitiveWarning(); this.updateArenaControls();
    $('#arena-status').textContent = desktop ? 'Nothing is sent until you confirm each request.' : 'Arena API requests require the desktop app. Browser use and pasted-change review remain available.';
    this.show('arena-dialog');
  }
  private async external(url: string): Promise<void> {
    try {
      if (desktop) await openUrl(url);
      else if (!window.open(url, '_blank', 'noopener,noreferrer')) this.host.toast(`Open this address in your browser: ${url}`);
    } catch { this.host.toast(`Could not open a browser. Open this address manually: ${url}`); }
  }
  private setArenaPanel(panel: 'browser' | 'api'): void {
    $('#arena-browser-section').hidden = panel !== 'browser';
    $('#arena-api-section').hidden = panel !== 'api';
    $('#arena-browser-tab').setAttribute('aria-pressed', String(panel === 'browser'));
    $('#arena-api-tab').setAttribute('aria-pressed', String(panel === 'api'));
  }
  private updateBrowserWarning(): void {
    const findings = findPotentialSecrets($<HTMLTextAreaElement>('#arena-browser-preview').value);
    const warning = $('#arena-browser-warning');
    warning.hidden = findings.length === 0;
    warning.textContent = findings.length ? `Possible sensitive content: ${findings.join(', ')}. This check can miss secrets or flag harmless text. Review before copying.` : '';
  }
  private captureBrowserSelection(): void {
    try {
      const target = this.host.captureSelection();
      const prompt = buildBrowserPrompt($<HTMLTextAreaElement>('#arena-browser-instruction').value, target.original);
      this.browserTarget = target;
      $<HTMLTextAreaElement>('#arena-browser-preview').value = prompt;
      $('#arena-browser-status').textContent = `${target.original.length.toLocaleString()} selected characters prepared. Nothing has been copied or sent.`;
    } catch (error) {
      this.browserTarget = null;
      $<HTMLTextAreaElement>('#arena-browser-preview').value = '';
      $('#arena-browser-status').textContent = this.error(error);
    }
    this.updateBrowserWarning();
  }
  private async copyBrowserPrompt(): Promise<void> {
    const preview = $<HTMLTextAreaElement>('#arena-browser-preview');
    if (!preview.value.trim()) { $('#arena-browser-status').textContent = 'Capture a selection or enter a prompt first.'; return; }
    if (this.browserTarget && !this.host.targetIsCurrent(this.browserTarget)) {
      $('#arena-browser-status').textContent = 'The captured document changed or was closed. Capture the selection again.'; return;
    }
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(preview.value);
      $('#arena-browser-status').textContent = 'Copied. Paste it into Arena in your browser; other apps may access the clipboard.';
    } catch {
      preview.focus(); preview.select();
      $('#arena-browser-status').textContent = 'Clipboard unavailable. Press Ctrl+C to copy the selected preview manually.';
    }
  }
  private reviewBrowserPaste(): void {
    const target = this.browserTarget ?? undefined;
    if (target && !this.host.targetIsCurrent(target)) {
      $('#arena-browser-status').textContent = 'The captured document changed or was closed. Capture the selection again before reviewing.'; return;
    }
    $<HTMLDialogElement>('#arena-dialog').close();
    this.openReview(target);
  }
  private captureArena(): void {
    try {
      const target = this.host.captureSelection();
      if (target.original.length > MAX_ARENA_CONTEXT) throw new Error(`Select at most ${MAX_ARENA_CONTEXT.toLocaleString()} characters for Arena.`);
      this.arenaTarget = target;
      $<HTMLTextAreaElement>('#arena-selection').value = target.original;
      $('#arena-status').textContent = `${target.original.length.toLocaleString()} selected characters ready to review. Nothing has been sent.`;
    } catch (error) { this.arenaTarget = null; $<HTMLTextAreaElement>('#arena-selection').value = ''; $('#arena-status').textContent = this.error(error); }
    this.clearArenaResults(); this.updateSensitiveWarning();
  }
  private updateSensitiveWarning(): string[] {
    const findings = findPotentialSecrets(this.arenaTarget?.original || '', $<HTMLTextAreaElement>('#arena-instruction').value);
    const warning = $('#arena-sensitive-warning');
    warning.hidden = findings.length === 0;
    warning.textContent = findings.length ? `Possible sensitive content: ${findings.join(', ')}. This check can miss secrets or flag harmless text. Remove sensitive content before sending, or cancel.` : '';
    return findings;
  }
  private clearArenaResults(): void {
    this.arenaResults = []; $('#arena-results').hidden = true;
    for (const number of [1, 2]) {
      $<HTMLTextAreaElement>(`#arena-response-${number}`).value = '';
      $(`#arena-review-${number}`).hidden = true;
    }
    $('#arena-result-card-2').hidden = true;
  }
  private updateArenaControls(): void {
    const compare = $<HTMLInputElement>('#arena-compare').checked;
    $('#arena-model-second-field').hidden = !compare;
    $('#arena-send').textContent = compare ? 'Compare two models' : 'Send to Arena';
  }
  private setArenaBusy(busy: boolean): void {
    for (const selector of ['#arena-key', '#arena-mode', '#arena-model', '#arena-model-second', '#arena-compare', '#arena-instruction', '#arena-capture', '#arena-send', '#arena-browser-tab', '#arena-api-tab'] as const) {
      $<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(selector).disabled = busy;
    }
    $('#arena-cancel').hidden = !busy;
  }
  private async sendArena(): Promise<void> {
    if (this.arenaController) return;
    if (!desktop) { $('#arena-status').textContent = 'Arena API requests require the desktop app.'; return; }
    const target = this.arenaTarget;
    const mode = $<HTMLSelectElement>('#arena-mode').value as ArenaMode;
    if (target && !this.host.targetIsCurrent(target)) { $('#arena-status').textContent = 'The captured selection changed. Capture it again before sending.'; return; }
    if (mode === 'edit' && !target) { $('#arena-status').textContent = 'Capture a current selection before requesting an edit.'; return; }
    const request: ArenaRequest = {
      key: $<HTMLInputElement>('#arena-key').value,
      model: $<HTMLInputElement>('#arena-model').value,
      instruction: $<HTMLTextAreaElement>('#arena-instruction').value,
      selection: target?.original || '', mode,
    };
    const compare = $<HTMLInputElement>('#arena-compare').checked;
    const requests = compare ? [request, { ...request, model: $<HTMLInputElement>('#arena-model-second').value }] : [request];
    let previews: ReturnType<typeof previewAiPayload>[];
    try {
      previews = requests.map((item) => previewAiPayload({ provider: 'arena', capability: mode === 'edit' ? 'arena-edit' : 'arena-ask', body: buildArenaRequest(item), sourceRevision: target?.revision ?? null, sourceCodeUnits: item.selection.length, instructionCodeUnits: item.instruction.trim().length }));
      if (requests.length === 2 && requests[0].model.trim() === requests[1].model.trim()) throw new Error('Choose two different model IDs to compare.');
    } catch (error) { $('#arena-status').textContent = this.error(error); return; }
    const findings = this.updateSensitiveWarning();
    const safetyNotice = findings.length ? ` Possible sensitive content detected: ${findings.join(', ')}. The check can be mistaken or incomplete; review the exact text before sending.` : ' The automatic credential check is incomplete; review the exact text for sensitive data before sending.';
    const modelNames = previews.map((item) => `“${item.model}” (${item.bodyBytes.toLocaleString()} UTF-8 JSON bytes)`).join(' and ');
    const choice = await this.host.confirm(compare ? 'Send two requests to Arena?' : 'Send request to Arena?',
      `Send your ${mode === 'edit' ? 'edit instruction' : 'question'} and ${request.selection.length.toLocaleString()} captured characters to ${ARENA_API_ENDPOINT} using ${modelNames}. ${compare ? 'This makes two separate requests, and both may incur charges. ' : ''}This is a cloud service; API charges, provider sharing and retention depend on your Arena account and terms. Wrytrove does not add file paths or other files, but your text may contain them.${safetyNotice}`,
      [{ id: 'cancel', label: 'Cancel' }, { id: 'send', label: compare ? 'Send both requests' : 'Send to Arena', style: 'primary' }], 'EXPLICIT CLOUD CONSENT');
    if (choice !== 'send' || this.arenaTarget !== target || !$<HTMLDialogElement>('#arena-dialog').open || (target && !this.host.targetIsCurrent(target))) return;
    // If anything changed while consent was open, require a fresh review.
    if ($<HTMLInputElement>('#arena-key').value !== request.key || $<HTMLInputElement>('#arena-model').value !== request.model
      || $<HTMLTextAreaElement>('#arena-instruction').value !== request.instruction || $<HTMLSelectElement>('#arena-mode').value !== mode
      || $<HTMLInputElement>('#arena-compare').checked !== compare
      || (compare && $<HTMLInputElement>('#arena-model-second').value !== requests[1].model)) {
      $('#arena-status').textContent = 'The request changed. Review it and send again.'; return;
    }
    const controller = new AbortController(); this.arenaController = controller;
    let timedOut = false;
    const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, 60_000);
    this.clearArenaResults(); this.setArenaBusy(true);
    $('#arena-status').textContent = compare ? 'Waiting for two Arena responses…' : 'Waiting for Arena…';
    try {
      for (const preview of previews) aiAttemptLedger.record(preview);
      const responses = await requestArenaBatch(requests, controller.signal);
      if (this.arenaController !== controller) return;
      if (controller.signal.aborted) { $('#arena-status').textContent = timedOut ? 'Arena request timed out.' : 'Arena request cancelled.'; return; }
      $('#arena-results').hidden = false; $('#arena-result-card-2').hidden = requests.length < 2;
      let successful = 0;
      responses.forEach((result, index) => {
        const number = index + 1;
        $(`#arena-result-model-${number}`).textContent = requests[index].model.trim();
        const response = $<HTMLTextAreaElement>(`#arena-response-${number}`);
        if (result.status === 'fulfilled') {
          successful++;
          // Textarea value is inert text, not HTML or an executable command.
          response.value = result.value;
          this.arenaResults[index] = { target, text: result.value, mode };
          $(`#arena-review-${number}`).hidden = mode !== 'edit' || !target;
        } else {
          this.arenaResults[index] = null;
          response.value = result.reason instanceof Error ? result.reason.message : 'This Arena request failed.';
          $(`#arena-review-${number}`).hidden = true;
        }
      });
      $('#arena-status').textContent = `${successful} of ${requests.length} response(s) received. AI can be wrong; inspect results before using them.`;
    } catch (error) {
      if (this.arenaController === controller) $('#arena-status').textContent = timedOut ? 'Arena request timed out.' : this.error(error);
    } finally {
      window.clearTimeout(timer);
      if (this.arenaController === controller) { this.arenaController = null; this.setArenaBusy(false); }
    }
  }
  private reviewArenaResult(index: number): void {
    const result = this.arenaResults[index];
    if (!result || result.mode !== 'edit' || !result.target) return;
    if (!this.host.targetIsCurrent(result.target)) { $('#arena-status').textContent = 'The target changed or closed. Capture it again before requesting a new edit.'; return; }
    $<HTMLDialogElement>('#arena-dialog').close();
    this.openReview(result.target, result.text);
  }

  /* -------------------------------------------------------------------------------------- *
   * Folder notes: resolve a folder-relative path, read it, write it, and create it on demand.
   * Everything goes through the existing bounded workspace read/create paths, so the native
   * side keeps re-validating every component.
   * -------------------------------------------------------------------------------------- */

  /** Folder names of the open workspace roots, for user-facing messages. */
  workspaceNames(): string[] {
    return this.roots.map((root) => root.folder.name);
  }

  /** Native folders in the open workspace, for the Access leases panel. */
  nativeFolders(): { path: string; name: string }[] {
    return this.roots.flatMap((root) => root.folder.kind === 'native' ? [{ path: root.folder.path, name: root.folder.name }] : []);
  }

  /** All native folders opened during this session (both active and closed), held in memory only. */
  knownNativeFolders(): { path: string; name: string }[] {
    const merged = new Map(this.sessionNativeRoots);
    for (const folder of this.nativeFolders()) merged.set(comparablePath(folder.path), folder);
    return [...merged.values()];
  }

  /** A snapshot for resolving a saved file against the currently open roots. */
  indexRoots(): WorkspaceDirectory[] { return this.roots.map((root) => root.folder); }

  private chooseRoot(rootName: string | null): WorkspaceRootState | null {
    if (!this.roots.length) return null;
    if (!rootName) return this.roots[0];
    return this.roots.find((root) => root.folder.name === rootName) ?? this.roots[0];
  }

  /** Resolve one child directory of a root by name, creating it when `create` is true. */
  private async resolveFolder(root: WorkspaceRootState, segments: string[], create: boolean): Promise<WorkspaceDirectory> {
    let directory = root.folder;
    for (const segment of segments) {
      if (!segment) continue;
      if (directory.kind === 'browser') {
        const handle = await directory.handle.getDirectoryHandle(segment, { create }) as unknown as IterableDirectory;
        directory = { kind: 'browser', type: 'directory', name: segment, rootName: root.folder.name, handle, relative: directory.relative ? `${directory.relative}/${segment}` : segment };
      } else {
        // Native folders come back from the Rust side; create on demand only for new notes.
        if (create) directory = await createWorkspaceEntry(root.folder, directory, segment, 'directory') as WorkspaceDirectory;
        else {
          const listing = await listWorkspaceDirectory(directory);
          const found = listing.entries.find((entry) => entry.type === 'directory' && entry.name === segment);
          if (!found) throw new Error(`The folder “${segment}” does not exist.`);
          directory = found as WorkspaceDirectory;
        }
      }
    }
    return directory;
  }

  private isMissingFolderError(error: unknown): boolean {
    return (error instanceof DOMException && error.name === 'NotFoundError')
      || (error instanceof Error && /does not exist\.$/u.test(error.message));
  }

  /** Absolute path of a root-relative path for a native root, or `null` for a browser root. */
  private absoluteWorkspacePath(root: WorkspaceRootState, relative: string): string | null {
    if (root.folder.kind !== 'native') return null;
    const base = root.folder.path.replace(/[\\/]+$/u, '');
    // Keep the root's own separator style: Windows paths use `\\`, POSIX paths use `/`, and a
    // hard-coded separator would make the comparison fail on one of them.
    const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
    return `${base}${separator}${relative.split('/').join(separator)}`;
  }

  private async findFile(root: WorkspaceRootState, relative: string): Promise<WorkspaceFile | null> {
    const segments = relative.split('/').filter(Boolean);
    const name = segments.pop();
    if (!name) return null;
    let parent: WorkspaceDirectory;
    try { parent = await this.resolveFolder(root, segments, false); }
    catch (error) {
      // Missing daily/capture folders are created by ensureFolderNote; permission,
      // link and I/O failures must still abort instead of being mistaken for absence.
      if (this.isMissingFolderError(error)) return null;
      throw error;
    }
    const listing = await listWorkspaceDirectory(parent);
    const found = listing.entries.find((entry) => entry.type === 'file' && entry.name === name);
    return (found as WorkspaceFile | undefined) ?? null;
  }

  /**
   * Read a folder-relative note, creating it (with `template`) when it is absent. Returns the
   * file that now exists; the caller opens it through the normal tab path.
   */
  async ensureFolderNote(rootName: string | null, relative: string, template: string): Promise<FolderNoteResult> {
    if (!this.roots.length) throw new Error('Open a folder first — daily notes and captures live inside one.');
    if (!isSafeRelativePath(relative)) throw new Error('The note path must stay inside the selected workspace folder.');
    const root = this.chooseRoot(rootName);
    if (!root) throw new Error('Open a folder first.');
    return this.ensureFolderNoteInRoot(root, relative, template);
  }

  private async ensureFolderNoteInRoot(root: WorkspaceRootState, relative: string, template: string): Promise<FolderNoteResult> {
    if (!(await this.sameFolder(root.folder, root.folder))) throw new Error('The open folder changed.');
    const segments = relative.split('/').filter(Boolean);
    const name = segments.pop();
    if (!name) throw new Error('Name the note first.');
    const existing = await this.findFile(root, relative);
    if (existing) return { file: existing, created: false, rootName: root.folder.name };
    const parent = await this.resolveFolder(root, segments, true);
    const entry = await createWorkspaceEntry(root.folder, parent, name, 'file') as WorkspaceFile;
    let nativeMetadata: NativeSaveMetadata | undefined;
    if (template) {
      // Creation is exclusive, so the empty-file hash is the version we are allowed to replace.
      // Passing `absent` here would reject the file we just created on native platforms.
      nativeMetadata = await this.writeWorkspaceText(entry, template, await sha256(new Uint8Array()));
    }
    await this.refreshRoot(root);
    return { file: entry, created: true, rootName: root.folder.name, nativeMetadata };
  }

  private async writeWorkspaceText(entry: WorkspaceFile, text: string, expectedHash: string | null, opened?: OpenedFile): Promise<NativeSaveMetadata | undefined> {
    const source = opened ?? await readWorkspaceFile(entry);
    const current = await sha256(source.bytes);
    if (expectedHash !== null && expectedHash !== current) throw new ExternalChangeError();
    const bytes = encodeFile(text, 'UTF-8', 'LF');
    // Always pass the version that was actually read. Native safe_write verifies it
    // again immediately before replacement; browser writes perform the same check.
    return (await writeTo(source.ref, bytes, entry.name, current)).nativeMetadata;
  }

  /** Append `text` to a folder-relative note, creating it when it does not exist yet. */
  async appendToNote(rootName: string | null, relative: string, text: string, header = ''): Promise<FolderNoteResult> {
    if (!this.roots.length) throw new Error('Open a folder first.');
    if (!isSafeRelativePath(relative)) throw new Error('The note path must stay inside the selected workspace folder.');
    const root = this.chooseRoot(rootName);
    if (!root) throw new Error('Open a folder first.');
    let existing = await this.findFile(root, relative);
    if (!existing) {
      const body = header ? `${header}\n${text}` : text;
      const result = await this.ensureFolderNoteInRoot(root, relative, body.endsWith('\n') ? body : `${body}\n`);
      if (result.created) return result;
      // Another writer created the note between the lookups. The helper has not
      // written the template, so append to the newly found file instead.
      existing = result.file;
    }
    const opened = await readWorkspaceFile(existing);
    const decoded = decodeFile(opened.bytes);
    const separator = decoded.text.length && !decoded.text.endsWith('\n') ? '\n' : '';
    const prefix = decoded.text.length ? `${separator}\n` : '';
    const next = `${decoded.text}${prefix}${header ? `${header}\n` : ''}${text}${text.endsWith('\n') ? '' : '\n'}`;
    const nativeMetadata = await this.writeWorkspaceText(existing, next, await sha256(opened.bytes), opened);
    await this.refreshRoot(root);
    return { file: existing, created: false, rootName: root.folder.name, nativeMetadata };
  }

  /** Every note in every open folder, with explicit bounded-scan diagnostics. */
  async indexableFiles(signal?: AbortSignal): Promise<NoteScan> {
    return scanNoteRoots(this.roots.map((root) => root.folder), signal);
  }

  /** Locate a file inside a named workspace root (used after note move/rename). */
  async findWorkspaceEntry(rootName: string, relative: string): Promise<WorkspaceFile | null> {
    const root = this.roots.find((item) => item.folder.name === rootName);
    if (!root) return null;
    return this.findFile(root, relative);
  }

  private showWorkspaceTrust(): void {
    this.renderWorkspaceTrust();
    this.show('workspace-trust-dialog');
  }

  private renderWorkspaceTrust(): void {
    const list = $('#workspace-trust-list');
    const status = $('#workspace-trust-status');
    list.replaceChildren();
    if (!this.roots.length) {
      status.textContent = 'No workspace folder is currently open. Any newly opened folder begins untrusted.';
      return;
    }
    const envSummary = DEFAULT_TOOL_POLICY.allowedEnvKeys.join(', ');
    status.textContent = `Sandbox defaults: allowed env [${envSummary}], network ${DEFAULT_TOOL_POLICY.allowNetwork ? 'enabled' : 'disabled'}.`;
    for (const root of this.roots) {
      const workspaceId = this.workspaceTrustId(root);
      const trust = this.trustGate.getTrust(workspaceId);
      const approved = this.trustGate.broker.listApprovedTools(workspaceId).length;
      const active = this.trustGate.broker.getWorkspaceActiveCount(workspaceId);
      const labelText = this.rootLabel(root);

      const li = document.createElement('li');
      const copy = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = `${labelText} · ${trust === 'trusted' ? 'Trusted' : 'Untrusted'}`;
      const detail = document.createElement('small');
      detail.textContent = trust === 'trusted'
        ? `External tools allowed only after explicit approval (${approved} approved, ${active} active).`
        : 'External command execution disabled by default.';
      copy.append(strong, detail);

      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = trust === 'trusted' ? 'Mark untrusted & revoke' : 'Trust folder…';
      button.setAttribute('aria-label', `${trust === 'trusted' ? 'Mark untrusted and revoke' : 'Trust folder'} ${labelText}`);
      button.addEventListener('click', () => { void this.toggleRootTrust(root); });
      li.append(copy, button);
      list.append(li);
    }
  }

  private async toggleRootTrust(root: WorkspaceRootState): Promise<void> {
    if (!this.roots.includes(root)) return;
    const workspaceId = this.workspaceTrustId(root);
    const labelText = this.rootLabel(root);
    const current = this.trustGate.getTrust(workspaceId);
    if (current === 'untrusted') {
      const choice = await this.host.confirm(
        `Trust folder “${labelText}”?`,
        'Marking this workspace trusted permits explicitly user-approved external tools to run with a filtered environment (PATH, LANG, LC_ALL) and network disabled. Project configuration files can never approve commands automatically.',
        [
          { id: 'cancel', label: 'Keep untrusted' },
          { id: 'trust', label: 'Trust folder', style: 'primary' },
        ],
        'WORKSPACE TRUST',
      );
      if (choice !== 'trust' || !this.roots.includes(root)) return;
      this.trustGate.setTrust(workspaceId, 'trusted');
      this.host.toast(`Trusted “${labelText}”. External commands still require explicit tool approval.`);
    } else {
      const stopped = this.trustGate.broker.revokeWorkspace(workspaceId);
      this.trustGate.setTrust(workspaceId, 'untrusted');
      this.mcpRevokedText = this.mcp ? 'Workspace marked untrusted; every MCP server was stopped and every tool approval was forgotten.' : '';
      void this.stopMcp(this.mcpRevokedText);
      this.host.toast(`Marked “${labelText}” untrusted${stopped ? ` and stopped ${stopped} active tool(s)` : ''}.`);
    }
    this.renderTree();
    this.renderWorkspaceTrust();
    const firstAction = document.querySelector<HTMLButtonElement>('#workspace-trust-list button');
    firstAction?.focus();
  }

  /**
   * Reviewable note move/rename transaction (`src/note-transaction.ts`):
   * scans the selected root, plans link repairs, surfaces ambiguous stem matches for
   * explicit manual confirmation, and only rebuilds the note index after commit succeeds.
   */
  private async showMoveNote(): Promise<void> {
    if (!this.roots.length) {
      this.host.toast('Open a folder first — note move and wikilink repair operate on workspace notes.');
      return;
    }
    this.movePlanState = null;
    this.moveNotes = [];
    const sourceSelect = $<HTMLSelectElement>('#move-note-source');
    const destInput = $<HTMLInputElement>('#move-note-dest');
    const commitBtn = $<HTMLButtonElement>('#move-note-commit');
    sourceSelect.replaceChildren();
    $('#move-note-plan').hidden = true;
    $('#move-note-edits').replaceChildren();
    $('#move-note-skipped').hidden = true;
    commitBtn.disabled = true;
    $('#move-note-status').textContent = 'Loading Markdown notes in your open workspace…';
    this.show('move-note-dialog');

    try {
      for (const root of this.roots) {
        const scan = await scanNoteRoots([root.folder]);
        for (const item of scan.files) {
          this.moveNotes.push({ root, relative: item.relative });
        }
      }
      if (!this.moveNotes.length) {
        $('#move-note-status').textContent = 'No Markdown notes found in the open workspace folder.';
        return;
      }
      this.moveNotes.forEach((entry, index) => {
        const opt = document.createElement('option');
        opt.value = String(index);
        opt.textContent = this.roots.length > 1
          ? `${this.rootLabel(entry.root)}/${entry.relative}`
          : entry.relative;
        sourceSelect.append(opt);
      });
      const activeRel = this.host.activeWorkspaceRelative?.() ?? null;
      const activeIdx = activeRel ? this.moveNotes.findIndex((entry) => entry.relative === activeRel) : -1;
      const defaultIdx = activeIdx >= 0 ? activeIdx : 0;
      sourceSelect.value = String(defaultIdx);
      destInput.value = this.moveNotes[defaultIdx].relative;
      $('#move-note-status').textContent = 'Choose a new path or filename, then click Preview plan.';
      destInput.focus();
      destInput.select();
    } catch (error) {
      $('#move-note-status').textContent = `Could not list workspace notes: ${this.error(error)}`;
    }
  }

  private invalidateMovePlan(message = 'Inputs changed. Click Preview plan to review affected links.'): void {
    this.movePlanState = null;
    $('#move-note-plan').hidden = true;
    $('#move-note-edits').replaceChildren();
    $<HTMLButtonElement>('#move-note-commit').disabled = true;
    $('#move-note-status').textContent = message;
  }

  private async previewMoveNote(): Promise<void> {
    if (this.movingNote) return;
    const idx = Number($<HTMLSelectElement>('#move-note-source').value);
    const selected = this.moveNotes[idx];
    if (!selected) {
      $('#move-note-status').textContent = 'Select a source note first.';
      return;
    }
    const oldPath = selected.relative;
    const newPath = $<HTMLInputElement>('#move-note-dest').value.trim().replace(/\\/gu, '/');
    if (!newPath || !isSafeRelativePath(newPath)) {
      $('#move-note-status').textContent = 'Enter a safe relative path inside the workspace folder.';
      return;
    }
    for (const part of newPath.split('/')) {
      try { validateNewEntryName(part); }
      catch (err) {
        $('#move-note-status').textContent = this.error(err);
        return;
      }
    }
    if (oldPath === newPath) {
      $('#move-note-status').textContent = 'Destination path must differ from the source note path.';
      return;
    }

    $('#move-note-status').textContent = 'Scanning workspace notes and verifying hashes…';
    $<HTMLButtonElement>('#move-note-commit').disabled = true;
    try {
      const scan = await scanNoteRoots([selected.root.folder]);
      const snapshots: NoteFileSnapshot[] = [];
      const encodingByPath = new Map<string, { encoding: ReturnType<typeof decodeFile>['encoding']; lineEnding: ReturnType<typeof decodeFile>['lineEnding'] }>();
      for (const item of scan.files) {
        const entry = await this.findFile(selected.root, item.relative);
        if (!entry) {
          snapshots.push({ path: item.relative, content: '', sha256: '', readable: false, skipReason: 'not accessible' });
          continue;
        }
        const opened = await readWorkspaceFile(entry);
        const decoded = decodeFile(opened.bytes);
        const digest = await sha256(opened.bytes);
        encodingByPath.set(item.relative, { encoding: decoded.encoding, lineEnding: decoded.lineEnding });
        snapshots.push({
          path: item.relative,
          content: decoded.text,
          sha256: digest,
          readable: true,
        });
      }
      for (const issue of scan.issues) {
        const colon = issue.indexOf(':');
        if (colon > 0) {
          snapshots.push({
            path: issue.slice(0, colon).trim(),
            content: '',
            sha256: '',
            readable: false,
            skipReason: issue.slice(colon + 1).trim() || 'skipped',
          });
        }
      }
      const plan = planNoteMove({ oldPath, newPath, files: snapshots });
      // Compare absolute paths, not folder-relative ones. The host reports real file paths while the
      // plan speaks in root-relative paths, so comparing them directly never matched and an unsaved
      // edit could be overwritten by a move that thought the file was clean.
      const dirtyPaths = new Set((this.host.dirtyWorkspacePaths?.() ?? []).map((p) => comparablePath(p)));
      const involved = [plan.oldPath, plan.newPath, ...new Set(plan.affectedLinks.map((e) => e.sourcePath))]
        .map((relative) => this.absoluteWorkspacePath(selected.root, relative))
        .filter((path): path is string => !!path);
      // Browser roots have no absolute path; their dirty state is already handled per-file below,
      // so an empty list simply means "nothing to compare" rather than "everything is clean".
      const dirtyHit = involved.find((p) => dirtyPaths.has(comparablePath(p)));
      if (dirtyHit) {
        this.invalidateMovePlan(`Save or discard unsaved edits in “${dirtyHit}” before moving notes.`);
        return;
      }

      this.movePlanState = { root: selected.root, plan, encodingByPath };
      this.renderMovePlan(plan);
    } catch (error) {
      this.invalidateMovePlan(`Could not plan move: ${this.error(error)}`);
    }
  }

  private renderMovePlan(plan: NoteMovePlan): void {
    const planBox = $('#move-note-plan');
    const summary = $('#move-note-summary');
    const list = $('#move-note-edits');
    const skipped = $('#move-note-skipped');
    list.replaceChildren();

    const cleanCount = plan.affectedLinks.length - plan.ambiguousLinks.length;
    summary.textContent = `${plan.oldPath} → ${plan.newPath} · ${cleanCount} exact link(s), ${plan.ambiguousLinks.length} ambiguous link(s)`;

    if (!plan.affectedLinks.length) {
      const none = element('li', 'notes-hint');
      none.textContent = 'No incoming [[wiki links]] point to this note.';
      list.append(none);
    } else {
      for (const edit of plan.affectedLinks) {
        const item = element('li');
        const label = element('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = edit.accepted;
        checkbox.addEventListener('change', () => { edit.accepted = checkbox.checked; });
        const text = element('span');
        text.textContent = `${edit.sourcePath}:${edit.line}  ${edit.originalLink} → ${edit.proposedLink}`;
        label.append(checkbox, text);
        if (edit.ambiguous) {
          const badge = element('span', 'move-ambiguous-badge');
          badge.textContent = 'AMBIGUOUS — review manually';
          label.append(badge);
        }
        item.append(label);
        list.append(item);
      }
    }

    if (plan.skippedFiles.length) {
      skipped.hidden = false;
      skipped.textContent = `Skipped (${plan.skippedFiles.length}): ${plan.skippedFiles.slice(0, 4).map((s) => `${s.path} (${s.reason})`).join('; ')}`;
    } else {
      skipped.hidden = true;
      skipped.textContent = '';
    }

    planBox.hidden = false;
    $<HTMLButtonElement>('#move-note-commit').disabled = false;
    $('#move-note-status').textContent = plan.ambiguousLinks.length
      ? 'Review the plan. Ambiguous stem matches are unchecked by default — check only the ones you want repaired.'
      : 'Plan ready. Click Move and repair links to apply.';
  }

  /** Build a `NoteTransactionFs` adapter over a workspace root using verified read/write paths. */
  createWorkspaceNoteTransactionFs(
    root: WorkspaceRootState,
    encodingByPath: ReadonlyMap<string, { encoding: ReturnType<typeof decodeFile>['encoding']; lineEnding: ReturnType<typeof decodeFile>['lineEnding'] }> = new Map(),
  ): NoteTransactionFs {
    type RemovableDirectory = IterableDirectory & { removeEntry?: (name: string) => Promise<void> };
    return {
      readHash: async (relative) => {
        const entry = await this.findFile(root, relative);
        if (!entry) return null;
        const opened = await readWorkspaceFile(entry);
        return sha256(opened.bytes);
      },
      readContent: async (relative) => {
        const entry = await this.findFile(root, relative);
        if (!entry) return null;
        const opened = await readWorkspaceFile(entry);
        return decodeFile(opened.bytes).text;
      },
      stageWrite: async (relative, content, expectedHash) => {
        if (!isSafeRelativePath(relative)) throw new Error(`Invalid path: ${relative}`);
        const segments = relative.split('/').filter(Boolean);
        const name = segments.pop();
        if (!name) throw new Error(`Invalid note path: ${relative}`);
        const format = encodingByPath.get(relative) ?? encodingByPath.get(this.movePlanState?.plan.oldPath ?? '') ?? { encoding: 'UTF-8' as const, lineEnding: 'LF' as const };
        const bytes = encodeFile(content, format.encoding, format.lineEnding);
        if (expectedHash === null) {
          const existing = await this.findFile(root, relative);
          if (existing) throw new Error(`Destination already exists: ${relative}`);
          const parent = await this.resolveFolder(root, segments, true);
          const created = await createWorkspaceEntry(root.folder, parent, name, 'file') as WorkspaceFile;
          const emptyHash = await sha256(new Uint8Array());
          const openedEmpty = await readWorkspaceFile(created);
          await writeTo(openedEmpty.ref, bytes, created.name, emptyHash);
          return;
        }
        const entry = await this.findFile(root, relative);
        if (!entry) throw new Error(`Missing target note: ${relative}`);
        const opened = await readWorkspaceFile(entry);
        const currentHash = await sha256(opened.bytes);
        if (currentHash !== expectedHash) throw new ExternalChangeError();
        await writeTo(opened.ref, bytes, entry.name, currentHash);
      },
      removeFile: async (relative, expectedHash) => {
        const entry = await this.findFile(root, relative);
        if (!entry) throw new Error(`Source note missing before removal: ${relative}`);
        const opened = await readWorkspaceFile(entry);
        const currentHash = await sha256(opened.bytes);
        if (currentHash !== expectedHash) throw new ExternalChangeError();
        if (entry.kind === 'browser') {
          const segments = relative.split('/').filter(Boolean);
          const name = segments.pop();
          const parent = await this.resolveFolder(root, segments, false);
          if (name && parent.kind === 'browser' && typeof (parent.handle as RemovableDirectory).removeEntry === 'function') {
            await (parent.handle as RemovableDirectory).removeEntry!(name);
            return;
          }
        }
        throw new Error('Could not remove the original file automatically; delete it manually after verifying the moved file.');
      },
      rebuildIndex: async () => {
        await this.refreshRoot(root);
        await this.host.rebuildNoteIndexAfterMove?.();
      },
    };
  }

  private async commitMoveNote(): Promise<void> {
    if (this.movingNote || !this.movePlanState) return;
    const { root, plan, encodingByPath } = this.movePlanState;
    const dirtyPaths = new Set((this.host.dirtyWorkspacePaths?.() ?? []).map((p) => comparablePath(p)));
    const touched = [plan.oldPath, plan.newPath, ...new Set(plan.affectedLinks.filter((e) => e.accepted).map((e) => e.sourcePath))]
      .map((relative) => this.absoluteWorkspacePath(root, relative))
      .filter((path): path is string => !!path);
    const dirtyHit = touched.find((p) => dirtyPaths.has(comparablePath(p)));
    if (dirtyHit) {
      $('#move-note-status').textContent = `Save or discard unsaved edits in “${dirtyHit}” before committing.`;
      return;
    }

    this.movingNote = true;
    $<HTMLButtonElement>('#move-note-commit').disabled = true;
    $<HTMLButtonElement>('#move-note-preview').disabled = true;
    $('#move-note-status').textContent = 'Executing note move and link updates…';
    try {
      const fs = this.createWorkspaceNoteTransactionFs(root, encodingByPath);
      const result = await executeNoteMoveTransaction(plan, fs);
      if (result.status === 'aborted') {
        $('#move-note-status').textContent = `Move aborted without changing files: ${result.reason ?? 'conflict detected'}`;
        return;
      }
      if (result.status === 'partial') {
        await this.refreshRoot(root);
        $('#move-note-status').textContent = `Copied to ${plan.newPath}, but ${result.reason ?? 'move was partial.'} Original kept at ${result.manualCopyPath ?? plan.oldPath}.`;
        this.host.toast(`Moved content to ${plan.newPath}; remove ${result.manualCopyPath ?? plan.oldPath} manually.`);
        return;
      }
      await this.host.onNoteMoved?.(root.folder.name, plan.oldPath, plan.newPath, result.updatedFiles);
      const updatedLinks = Math.max(0, result.updatedFiles.length - 1);
      this.host.toast(`Moved ${plan.oldPath} → ${plan.newPath} · updated ${updatedLinks} linked file(s)${result.skippedAmbiguousCount ? ` · skipped ${result.skippedAmbiguousCount} ambiguous link(s)` : ''}.`);
      $<HTMLDialogElement>('#move-note-dialog').close();
    } catch (error) {
      $('#move-note-status').textContent = `Move failed: ${this.error(error)}`;
    } finally {
      this.movingNote = false;
      $<HTMLButtonElement>('#move-note-preview').disabled = false;
    }
  }

  /* ------------------------------------------------------------------------------------------ *
   * MCP servers: configuration, connection and per-tool approval.
   * ------------------------------------------------------------------------------------------ */

  /**
   * Render the MCP section.
   *
   * The panel is deliberately loud about the two things that make MCP different from every other
   * setting: a server is a program, and a tool call leaves the editor. So it shows the exact
   * executable path or URL, the trust state of every folder, and a checkbox per tool that starts
   * unchecked and is never remembered.
   */
  renderMcpPanel(message = this.mcpRevokedText): void {
    const list = $('#mcp-server-list');
    const status = $('#mcp-status');
    const servers = this.host.mcpServers?.() ?? [];
    list.replaceChildren();
    const registry = this.mcpRegistry();
    if (!registry) {
      status.textContent = 'MCP servers run only in the Windows desktop app. Everything else in this panel needs the desktop build.';
      return;
    }
    const roots = this.roots.map((root) => ({ id: this.workspaceTrustId(root), label: this.rootLabel(root), trust: this.trustGate.getTrust(this.workspaceTrustId(root)) }));
    const trustedRoot = roots.find((root) => root.trust === 'trusted');
    if (message) status.textContent = message;

    void this.renderApprovedHosts();

    if (!servers.length) {
      const empty = element('li');
      empty.textContent = 'No servers configured. Add one to give the assistant tools such as “search my notes”.';
      list.append(empty);
    }

    for (const server of servers) {
      const item = element('li');
      const head = element('div', 'mcp-server-head');
      const name = element('strong');
      name.textContent = server.label;
      const kind = element('span', 'mcp-state');
      kind.textContent = server.kind === 'stdio' ? 'stdio · a program on this computer' : 'HTTP · a URL';
      const state = element('span', 'mcp-state');
      const current = registry.statuses().find((entry) => entry.serverId === server.id);
      state.textContent = current ? current.state : server.enabled ? 'not connected' : 'disabled';
      if (current?.state === 'ready') state.classList.add('ready');
      if (current?.state === 'failed') state.classList.add('failed');
      head.append(name, kind, state);

      const target = element('small');
      target.textContent = server.target;
      target.setAttribute('dir', 'ltr');

      const warnings: HTMLElement[] = [];
      if (server.kind === 'stdio' && !trustedRoot) {
        const warning = element('p', 'mcp-warning');
        warning.textContent = roots.length
          ? 'Every folder in this workspace is untrusted. Mark one trusted before connecting: a stdio server is a program.'
          : 'Open and trust a folder before connecting a server. Nothing here runs without a trusted workspace.';
        warnings.push(warning);
      }

      const actions = element('div', 'mcp-form-actions');
      const connect = document.createElement('button');
      connect.type = 'button';
      connect.className = 'text-button';
      connect.textContent = current?.state === 'ready' ? 'Disconnect' : 'Connect';
      connect.addEventListener('click', () => {
        void (current?.state === 'ready' ? this.disconnectMcp(server.id) : this.connectMcp(server, trustedRoot?.id));
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'text-button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', () => { void this.removeMcp(server); });
      actions.append(connect, remove);

      item.append(head, target, ...warnings);

      if (current?.state === 'ready') {
        const tools = registry.tools(server.id);
        const toolList = element('div');
        toolList.style.display = 'grid';
        toolList.style.gap = '4px';
        if (!tools.length) {
          const none = element('small');
          none.textContent = 'This server lists no tools.';
          toolList.append(none);
        }
        for (const tool of tools) {
          const row = element('label', 'mcp-tool');
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.checked = registry.consent.has(server.id, tool.name);
          box.setAttribute('aria-label', `Allow ${tool.name} on ${server.label}`);
          box.addEventListener('change', () => {
            if (box.checked) {
              registry.consent.grant(server.id, tool.name);
              status.textContent = `Approved “${tool.name}” for this session. Approval is forgotten when the app closes or the workspace is untrusted.`;
            } else {
              registry.consent.revoke(server.id, tool.name);
              status.textContent = `Revoked “${tool.name}”.`;
            }
          });
          const copy = element('span');
          const strong = document.createElement('strong');
          strong.textContent = tool.name;
          const detail = document.createElement('small');
          const flags = [tool.destructive ? 'can change things outside Wrytrove' : 'read-only per the server', tool.openWorld ? 'may reach the network' : 'local per the server'];
          detail.textContent = `${tool.description || 'No description given.'} · ${flags.join(' · ')}`;
          copy.append(strong, detail);
          row.append(box, copy);
          toolList.append(row);
        }
        item.append(toolList);
      }

      if (current?.error) {
        const error = element('p', 'mcp-warning');
        error.textContent = current.error;
        item.append(error);
      }
      item.append(actions);
      list.append(item);
    }
  }

  /**
   * The approved-origin list.
   *
   * This list is the consent record for HTTP MCP traffic, so it is rendered from the native side
   * rather than from settings storage: the file the Rust command reads is the same file the app acts
   * on, and a list that only lived in `localStorage` could disagree with it.
   */
  private async renderApprovedHosts(): Promise<void> {
    const list = $('#mcp-host-list');
    if (!list) return;
    // The browser preview has no native command; say so instead of showing an empty list that looks
    // like "nothing approved" when the truth is "this build cannot approve anything".
    if (!this.mcpRegistry()) {
      list.replaceChildren();
      return;
    }
    let stored: string[];
    try {
      stored = await listApprovedHttpHosts();
    } catch (error) {
      list.replaceChildren();
      const failed = element('li');
      failed.textContent = `Could not read the approved addresses: ${this.error(error)}`;
      list.append(failed);
      return;
    }
    const { hosts, rejected } = sanitizeMcpHttpHosts(stored);
    list.replaceChildren();
    if (!hosts.length) {
      const empty = element('li');
      empty.textContent = 'No web addresses approved. HTTP MCP servers cannot be contacted until one is added.';
      list.append(empty);
    }
    for (const host of hosts) {
      const item = element('li');
      const head = element('div', 'mcp-server-head');
      const name = document.createElement('strong');
      name.textContent = host.label;
      name.setAttribute('dir', 'ltr');
      const reach = element('span', 'mcp-state');
      // What the address actually reaches, not a warning decoration: these are the requests that can
      // touch an unauthenticated service on this machine or its network.
      reach.textContent = host.local ? 'this computer or local network' : 'the internet';
      head.append(name, reach);
      const address = element('small');
      address.textContent = host.origin;
      address.setAttribute('dir', 'ltr');
      const actions = element('div', 'mcp-form-actions');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'text-button';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove approved address ${host.origin}`);
      remove.addEventListener('click', () => { void this.removeApprovedHost(host.origin); });
      actions.append(remove);
      item.append(head, address, actions);
      list.append(item);
    }
    if (rejected.length) {
      // A stored entry that no longer parses is reported rather than silently dropped: it was an
      // approval once, and disappearing without a word is how people stop trusting the list.
      const notice = element('li');
      notice.textContent = `${rejected.length} stored address(es) could not be read and are not in effect.`;
      list.append(notice);
    }
    $('#mcp-hosts-intro')?.setAttribute('data-count', `${hosts.length}/${MCP_HTTP_MAX_HOSTS}`);
  }

  private openApprovedHostForm(): void {
    if (!this.mcpRegistry()) {
      $('#mcp-status').textContent = 'Approved addresses are managed in the Windows desktop app.';
      return;
    }
    $<HTMLInputElement>('#mcp-host-target').value = '';
    $('#mcp-host-status').textContent = '';
    $('#mcp-host-form').hidden = false;
    $<HTMLInputElement>('#mcp-host-target').focus();
  }

  private async saveApprovedHost(): Promise<void> {
    const field = $<HTMLInputElement>('#mcp-host-target');
    const status = $('#mcp-host-status');
    const parsed = parseMcpOrigin(field.value);
    if (!parsed.ok) {
      status.textContent = describeMcpRequestProblem(parsed.problem);
      status.classList.add('error');
      return;
    }
    status.classList.remove('error');
    // Show the normalised origin so the user confirms the address that will actually be allowed,
    // not the string they typed (which may have had a path or a different spelling).
    status.textContent = `Approving ${parsed.facts.origin}${parsed.facts.local ? ' — this reaches this computer or its local network.' : ' — this reaches the internet.'}`;
    try {
      await approveHttpHost(parsed.facts.origin);
      $('#mcp-host-form').hidden = true;
      await this.renderApprovedHosts();
      $('#mcp-status').textContent = `Approved ${parsed.facts.origin}.`;
    } catch (error) {
      status.textContent = this.error(error);
      status.classList.add('error');
    }
  }

  private async removeApprovedHost(origin: string): Promise<void> {
    try {
      await forgetHttpHost(origin);
      await this.renderApprovedHosts();
      $('#mcp-status').textContent = `Removed ${origin}. New requests to it will be refused.`;
    } catch (error) {
      $('#mcp-status').textContent = this.error(error);
    }
  }

  private updateMcpFormHints(): void {
    const kind = $<HTMLSelectElement>('#mcp-kind').value;
    $<HTMLInputElement>('#mcp-target').placeholder = kind === 'http'
      ? 'http://127.0.0.1:11434/mcp'
      : 'C:\\Tools\\my-mcp-server.exe';
    // Say what is actually reachable. The desktop build only permits the endpoints compiled into its
    // capability file, so a placeholder host outside that list would set the user up for a failure
    // whose message ("failed to fetch") explains nothing.
    $('#mcp-form-status').textContent = kind === 'http'
      ? 'Only the endpoints allowed in the desktop build can be reached, so a server on another host fails to connect here. Requests carry no cookies and no file paths.'
      : 'The program runs with a filtered environment (PATH, LANG and a few system variables) and no shell.';
  }

  private openMcpForm(): void {
    if (!this.mcpRegistry()) {
      $('#mcp-status').textContent = 'MCP servers run only in the Windows desktop app.';
      return;
    }
    $<HTMLInputElement>('#mcp-target').value = '';
    $<HTMLInputElement>('#mcp-label').value = '';
    $('#mcp-form-status').textContent = '';
    $('#mcp-form').hidden = false;
    this.updateMcpFormHints();
    $<HTMLInputElement>('#mcp-target').focus();
  }

  private saveMcpForm(): void {
    const servers = this.host.mcpServers?.() ?? [];
    const kind = $<HTMLSelectElement>('#mcp-kind').value === 'http' ? 'http' : 'stdio';
    // Reuse the validator that guards stored configuration, so a value that saves is a value that
    // loads. An id is derived once and never changes, so consent cannot be inherited by a new server.
    // A unique id, generated once. Consent is keyed by it, so two servers must never share one.
    let sequence = servers.length + 1;
    while (servers.some((server) => server.id === `mcp${sequence}`)) sequence += 1;
    const candidate = sanitizeMcpServers([{
      id: `mcp${sequence}`,
      label: $<HTMLInputElement>('#mcp-label').value,
      kind,
      target: $<HTMLInputElement>('#mcp-target').value,
      enabled: true,
    }]);
    if (!candidate.length) {
      $('#mcp-form-status').textContent = 'Enter the executable path or the http(s) URL of an MCP server.';
      return;
    }
    this.host.saveMcpServers?.([...servers, ...candidate]);
    $('#mcp-form').hidden = true;
    this.renderMcpPanel(`Saved “${candidate[0].label}”. Connect it when the workspace is trusted.`);
  }

  private async connectMcp(server: McpServerConfig, workspaceId: string | undefined): Promise<void> {
    const registry = this.mcpRegistry();
    if (!registry || !workspaceId) return;
    $('#mcp-status').textContent = `Connecting to “${server.label}”…`;
    try {
      const status: McpServerStatus = await registry.connect(workspaceId, server);
      this.renderMcpPanel(`Connected to “${server.label}” · ${status.toolCount} tool(s). Nothing runs until you approve a tool.`);
    } catch (error) {
      const diagnostics = await readMcpDiagnostics(server.id);
      const tail = diagnostics?.stderr.length ? `\nServer output: ${diagnostics.stderr.slice(-3).join(' / ')}` : '';
      this.renderMcpPanel(`Could not connect to “${server.label}”: ${this.error(error)}${tail}`);
    }
  }

  private async disconnectMcp(serverId: string): Promise<void> {
    await this.mcp?.disconnect(serverId);
    await stopAllMcpServers([serverId]);
    this.renderMcpPanel('Disconnected. Every approval for that server was forgotten.');
  }

  private async removeMcp(server: McpServerConfig): Promise<void> {
    const choice = await this.host.confirm(
      `Remove “${server.label}”?`,
      'This forgets the server configuration and every tool approval for it. It does not uninstall anything or delete files.',
      [{ id: 'cancel', label: 'Cancel' }, { id: 'remove', label: 'Remove server', style: 'danger' }],
      'MCP SERVER',
    );
    if (choice !== 'remove') return;
    await this.mcp?.disconnect(server.id);
    await stopAllMcpServers([server.id]);
    this.host.saveMcpServers?.((this.host.mcpServers?.() ?? []).filter((item) => item.id !== server.id));
    this.renderMcpPanel(`Removed “${server.label}”.`);
  }

  /** Re-list one root's top level so a newly created note appears in the tree immediately. */
  private async refreshRoot(root: WorkspaceRootState): Promise<void> {
    if (!this.roots.includes(root)) return;
    const generation = this.folderGeneration;
    this.host.onIndexChanged();
    try {
      root.listings.clear();
      root.listings.set('', await listWorkspaceDirectory(root.folder));
      if (generation !== this.folderGeneration) return;
      this.renderTree();
    } catch { /* A refresh failure must not undo a successful write. */ }
  }

  /** Stop every MCP child, forget consent, and say so once. Used by every trust-reducing path. */
  private async stopMcp(message: string): Promise<void> {
    if (!this.mcp) return;
    const ids = this.host.mcpServers?.().map((server) => server.id) ?? [];
    await this.mcp.disconnectAll();
    await stopAllMcpServers(ids);
    this.renderMcpPanel(message);
  }

  private bind(): void {
    $('#mcp-add').addEventListener('click', () => this.openMcpForm());
    $('#mcp-host-add').addEventListener('click', () => this.openApprovedHostForm());
    $('#mcp-host-cancel').addEventListener('click', () => {
      $('#mcp-host-form').hidden = true;
      $('#mcp-host-status').textContent = '';
    });
    $('#mcp-host-save').addEventListener('click', () => { void this.saveApprovedHost(); });
    // Enter in the address field approves, the same as the button: it is a one-field form.
    $('#mcp-host-target').addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); void this.saveApprovedHost(); }
    });
    $('#mcp-cancel').addEventListener('click', () => { $('#mcp-form').hidden = true; $('#mcp-form-status').textContent = ''; });
    $('#mcp-save').addEventListener('click', () => this.saveMcpForm());
    $('#mcp-kind').addEventListener('change', () => this.updateMcpFormHints());
    $('#workspace-close').addEventListener('click', () => this.closeFolder());
    $('#workspace-refresh').addEventListener('click', () => { void this.refreshFolder(); });
    $('#workspace-create-submit').addEventListener('click', () => { void this.submitCreate(); });
    $('#workspace-create-name').addEventListener('keydown', (event) => { if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); void this.submitCreate(); } });
    $('#workspace-create-dialog').addEventListener('cancel', (event) => { if (this.creating) event.preventDefault(); });
    $('#workspace-create-dialog').addEventListener('close', () => { this.createTarget = null; });
    $('#workspace-search-run').addEventListener('click', () => { void this.runSearch(); });
    $('#workspace-replace-preview').addEventListener('click', () => { void this.previewWorkspaceReplace(); });
    $('#workspace-replace-back').addEventListener('click', () => {
      if (this.replacing) return;
      this.replacePlan = null;
      $('#workspace-replace-review').hidden = true;
      $('#workspace-search-pane').hidden = false;
      $<HTMLInputElement>('#workspace-query').focus();
    });
    $('#workspace-replace-apply').addEventListener('click', () => { void this.applyWorkspaceReplace(); });
    $('#workspace-replace-list').addEventListener('change', () => this.updateReplaceApplyState());
    $('#workspace-search-cancel').addEventListener('click', () => this.searchController?.abort());
    for (const candidate of ['files', 'open', 'both'] as const) {
      $(`#workspace-scope-${candidate}`).addEventListener('click', () => {
        this.invalidateWorkspaceSearch('');
        this.setSearchScope(candidate);
      });
    }
    for (const id of ['#workspace-query', '#workspace-filter', '#workspace-case', '#workspace-regex']) {
      $(id).addEventListener((id === '#workspace-case' || id === '#workspace-regex') ? 'change' : 'input', () => {
        this.invalidateWorkspaceSearch('Search changed. Run the search again for current results.');
      });
    }
    $('#workspace-query').addEventListener('keydown', (event) => { if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); void this.runSearch(); } });
    $('#workspace-search-dialog').addEventListener('cancel', (event) => { if (this.replacing) event.preventDefault(); });
    $('#workspace-search-dialog').addEventListener('close', () => {
      this.searchController?.abort();
      if (!this.replacing) this.replacePlan = null;
      $('#workspace-search-pane').hidden = false;
      $('#workspace-replace-review').hidden = true;
    });
    $('#move-note-source').addEventListener('change', () => {
      const idx = Number($<HTMLSelectElement>('#move-note-source').value);
      const selected = this.moveNotes[idx];
      if (selected) $<HTMLInputElement>('#move-note-dest').value = selected.relative;
      this.invalidateMovePlan();
    });
    $('#move-note-dest').addEventListener('input', () => this.invalidateMovePlan());
    $('#move-note-preview').addEventListener('click', () => { void this.previewMoveNote(); });
    $('#move-note-commit').addEventListener('click', () => { void this.commitMoveNote(); });
    $('#move-note-dialog').addEventListener('cancel', (event) => { if (this.movingNote) event.preventDefault(); });
    $('#move-note-dialog').addEventListener('close', () => { this.movePlanState = null; this.moveNotes = []; });
    $('#quick-input').addEventListener('input', () => this.renderQuick());
    $('#quick-dialog').addEventListener('close', () => { this.quickController?.abort(); this.quickGeneration++; });
    $('#goto-submit').addEventListener('click', () => this.submitGoto());
    $('#goto-input').addEventListener('keydown', (event) => { if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); this.submitGoto(); } });
    $('#command-input').addEventListener('input', () => this.renderCommands());
    for (const [input, list] of [['#quick-input', '#quick-results'], ['#command-input', '#command-results']] as const) {
      $(input).addEventListener('keydown', (event) => {
        const key = (event as KeyboardEvent).key;
        if (key === 'Enter' || key === 'ArrowDown') { const first = document.querySelector<HTMLButtonElement>(`${list} button`); if (first) { event.preventDefault(); key === 'Enter' ? first.click() : first.focus(); } }
      });
      $(list).addEventListener('keydown', (event) => {
        const key = (event as KeyboardEvent).key;
        if (key !== 'ArrowUp' && key !== 'ArrowDown') return;
        const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(`${list} button`));
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (current < 0) return;
        event.preventDefault();
        if (key === 'ArrowUp' && current === 0) $(input).focus();
        else buttons[Math.max(0, Math.min(buttons.length - 1, current + (key === 'ArrowDown' ? 1 : -1)))]?.focus();
      });
    }
    $('#review-after').addEventListener('input', () => {
      $<HTMLButtonElement>('#review-apply').disabled = true;
      $('#review-status').textContent = 'Updating change preview…';
      window.clearTimeout(this.reviewTimer); this.reviewTimer = window.setTimeout(() => this.renderReview(), 100);
    });
    $('#review-apply').addEventListener('click', () => this.applyReview());
    $('#review-dialog').addEventListener('close', () => { this.reviewTarget = null; window.clearTimeout(this.reviewTimer); });
    $('#arena-open-browser').addEventListener('click', () => { void this.external(ARENA_WEBSITE); });
    $('#arena-open-keys').addEventListener('click', () => { void this.external(ARENA_KEYS_URL); });
    $('#arena-open-privacy').addEventListener('click', () => { void this.external(ARENA_PRIVACY_URL); });
    $('#arena-browser-tab').addEventListener('click', () => this.setArenaPanel('browser'));
    $('#arena-api-tab').addEventListener('click', () => this.setArenaPanel('api'));
    $('#arena-browser-capture').addEventListener('click', () => this.captureBrowserSelection());
    $('#arena-browser-copy').addEventListener('click', () => { void this.copyBrowserPrompt(); });
    $('#arena-browser-preview').addEventListener('input', () => this.updateBrowserWarning());
    $('#arena-review-paste').addEventListener('click', () => this.reviewBrowserPaste());
    $('#arena-capture').addEventListener('click', () => this.captureArena());
    for (const selector of ['#arena-key', '#arena-model', '#arena-model-second', '#arena-instruction']) {
      $(selector).addEventListener('input', () => { this.clearArenaResults(); this.updateSensitiveWarning(); });
    }
    for (const selector of ['#arena-mode', '#arena-compare']) {
      $(selector).addEventListener('change', () => { this.clearArenaResults(); this.updateArenaControls(); });
    }
    $('#arena-send').addEventListener('click', () => { void this.sendArena(); });
    $('#arena-cancel').addEventListener('click', () => this.arenaController?.abort());
    $('#arena-review-1').addEventListener('click', () => this.reviewArenaResult(0));
    $('#arena-review-2').addEventListener('click', () => this.reviewArenaResult(1));
    $('#arena-dialog').addEventListener('close', () => {
      this.arenaController?.abort(); this.arenaController = null; this.arenaTarget = null; this.browserTarget = null;
      this.setArenaBusy(false); this.clearArenaResults();
      $<HTMLInputElement>('#arena-key').value = '';
      $<HTMLTextAreaElement>('#arena-selection').value = '';
      $<HTMLTextAreaElement>('#arena-instruction').value = '';
      $<HTMLTextAreaElement>('#arena-browser-instruction').value = '';
      $<HTMLTextAreaElement>('#arena-browser-preview').value = '';
      $('#arena-browser-status').textContent = 'Nothing is copied or sent automatically.';
      this.updateBrowserWarning();
      $<HTMLSelectElement>('#arena-mode').value = 'ask';
      $<HTMLInputElement>('#arena-compare').checked = false;
      this.updateArenaControls(); this.updateSensitiveWarning();
    });
  }
}

// Re-exported for UI and regression tests so the size constraint has one source of truth.
export { MAX_REVIEW_CHARS };
