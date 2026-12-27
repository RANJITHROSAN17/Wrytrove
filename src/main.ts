import './style.css';
import { EditorState, Text, Transaction } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { isolateHistory, redo, selectAll, undo } from '@codemirror/commands';
import { closeSearchPanel, findNext, findPrevious, openSearchPanel, replaceAll, replaceNext, SearchQuery, setSearchQuery } from '@codemirror/search';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { allLanguages, applyEditorExtensions, applyFocus, clearGhost, createEditorState, findLanguage, hasGhost, languageCompartment, languageLabel, showGhost } from './editor';
import { inspectNativeFile, LargeFileView } from './large-file-view';
import { AUTOSAVE_DELAY_MS, autosaveNeedsDestination, shouldAutosave } from './autosave';
import { currentEditableFileLimit } from './large-file-policy';
import { MAX_FILE_BYTES, MAX_FILE_MIB, decodeFile, encodeFile, sha256, type LineEnding, type TextEncoding } from './encoding';
import { getDirection, localeName, resolveLocale, resolveMessage, t, type LocaleId, type LocaleKey } from './i18n';
import {
  COMMAND_ACTIONS,
  detectKeybindingConflicts,
  detectReservedNavigationConflicts,
  getCommandChord,
  isBindableChord,
  normalizeChord,
  resetKeybindings,
  sanitizeKeybindings,
  type CommandId,
} from './keybindings';
import { menuMove, resolveEditorShortcut } from './shortcuts';
import { checkNativeFileChange, chooseSaveTarget, describeNativeSaveMetadata, desktop, ExternalChangeError, fileName, NativeFileTooLargeError, NativeSaveError, pickFiles, pickNativePaths, readNative, refPath, writeTo, type FileRef, type NativeSaveMetadata, type OpenedFile, type OpenFailure, type WriteOutcome } from './platform';
import { planConflictRetry, sameNativePath, saveAttempt, type ConflictChoice } from './save-conflict';
import { buildAskDocumentRequest, buildCompletionRequest, complete, listModels, runAction, DEFAULT_MODEL } from './ai';
import { AI_PROVIDERS, AiSessionConsent, aiAttemptLedger, previewAiPayload, type AiCapability, type AiProvider } from './ai-provider';
import { buildAskConfirmation, executeProviderAskStream, type AskProviderRequest } from './ai-provider-adapter';
import { ARENA_DEFAULT_MODEL } from './arena';
import { MAX_ACTION_SELECTION, buildActionRequest, getAiAction, type AiActionId } from './ai-actions';
import { chunkDocument, retrievePassages, type AskAnswerResult } from './ask-document';
import { retrieveWorkspacePassages, type WorkspaceAskNote, type WorkspacePassageMeta } from './ask-workspace';
import { hasPartialSessionMetadata, loadSession, loadSettings, MAX_FONT_SIZE, MIN_FONT_SIZE, saveSession, saveSettings, type SavedDocument, type Session, type Settings } from './storage';
import { chooseRestoreText, classifyDraft, liveDraftDocId, nextJournalSequence, type DraftInput, type RecoveryRelation } from './recovery-journal';
import { KeyUnavailableError, type JournalKeyRing } from './recovery-crypto';
import { nativeJournalKeyProvider } from './journal-key';
import { clearAllDrafts, commitDraft, deleteDraftAt, deleteDraftsFor, readRecoveryDrafts, updateDraftCursor } from './recovery-journal-store';
import { draftContentEquals, groupRecoveryDrafts, planHeldRestore, planRecoveryReview } from './recovery-review';
import { RecoveryCoordinator } from './recovery-coordinator';
import { buildAccessRows, comparablePath, pathInside, type AccessRow, type PanelFolder } from './access-panel';
import { LeaseRegistry } from './access-leases';
import { isAccessRevokedError, listRevokedFolders, restoreFolderAccess, revokeFolderAccess } from './access-revocation';
import { formatLiveAnnouncement, getNonColorStateCue } from './a11y-validation';
import { DocumentStore } from './services/document-store';
import { MARKDOWN_SAMPLE, PYTHON_SAMPLE } from './samples';
import { icon } from './icons';
import { makeReviewTarget, reviewTargetIsCurrent, type ReviewTarget } from './change-review';
import { readWorkspaceFile, type OpenSearchDocument, type WorkspaceFile } from './workspace';
import {
  DOC_PERSISTENCE_LABELS, buildCompareSources, chooseSplitDocId, computeCompareView, describeDocPersistence,
  moveTabStep, reorderTabs, resolveCommandDocId, resolveCommandPane, tabsToCloseOthers, tabsToCloseRight,
  type CompareSourceOption, type DocPersistence, type EditorPane,
} from './tab-ops';
import { Workbench } from './workbench';
import { buildToolCatalog, composeToolAnswer, describeToolRequest, parseToolRequest, TOOL_REQUEST_INSTRUCTION, type ToolCatalogEntry } from './mcp-tools';
import { MarkdownPreview } from './markdown-preview';
import { ALLOWED_PREVIEW_TAGS, type PreviewNode } from './markdown-preview-contract';
import type { ExportDocumentPlan } from './export-document';
import { DictationEngine, LOCAL_SPEECH_ENDPOINTS, defaultDictationDependencies, joinDictatedText, normalizeChunkMs, normalizeSpeechLanguage, remapDictatedSpan, speechEndpoint, type DictationStatus } from './dictation';
import { applyLineOperation, type LineOperation } from './line-ops';
import { applySmartTypography, toggleBold, toggleBulletList, toggleHeading, toggleItalic, toggleInlineCode, toggleNumberedList, toggleQuote, toggleStrikethrough, toggleTaskList, wrapCodeBlock, wrapLink, type TextEdit } from './markdown-format';
import { countTextStats, describeStats, isLargeDocument, type TextStats } from './word-stats';
import { DailyGoalTracker, loadGoalState, saveGoalState } from './goal';
import { extractOutline, headingAt, isMarkdownName, rankHeadings, type Heading } from './outline';
import { collectTags, extractWikiLinks, resolveWikiTarget } from './notes';
import { INDEXABLE_EXTENSIONS, MAX_INDEX_FILE_BYTES, NoteIndex } from './note-index';
import { CoalescingQueue, resolveSavedNote, type SavedNoteTarget } from './note-index-update';
import { buildMinimapBars, minimapAvailable, viewportFraction, viewportMarker, type MinimapBar } from './minimap';
import { computeTypewriterScrollTop, focusAnnouncement, focusClassList, focusLabel, isAnyFocusActive, FOCUS_CLASSES, type FocusSettings } from './focus-mode';
import { DEFAULT_CAPTURE_SNIPPET, DEFAULT_CAPTURE_SUFFIX, DEFAULT_DAILY_TEMPLATE, MAX_CAPTURE_CHARS, expandDailyTemplate, humanDate, isoTime, dailyNotePath, isSafeRelativePath } from './daily';

const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const value = document.querySelector<T>(selector);
  if (!value) throw new Error(`Missing element ${selector}`);
  return value;
};
const el = <T extends keyof HTMLElementTagNameMap>(tag: T, className = ''): HTMLElementTagNameMap[T] => {
  const element = document.createElement(tag); if (className) element.className = className; return element;
};
const uuid = () => crypto.randomUUID();
/**
 * Replace a node's children with the parsed SVG for a static icon name. Icon markup is a trusted
 * constant from `icons.ts`; parsing it as an inert SVG document avoids `innerHTML` entirely, so the
 * static audit can ban HTML string insertion across the whole frontend.
 */
const setIcon = (node: HTMLElement, name: string, size?: number): void => {
  const parsed = new DOMParser().parseFromString(icon(name, size), 'image/svg+xml');
  const svg = parsed.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new Error('Unable to render the window icon.');
  node.replaceChildren(document.importNode(svg, true));
};
/**
 * Identifies the exact text and file format a draft holds, so unchanged tabs are not rewritten.
 * The caret is deliberately not part of the key: it changes on every click and is stored by a
 * small manifest-only update instead of re-sending the document. See `writeJournal`.
 */
const journalKeyOf = (text: string, encoding: TextEncoding, lineEnding: LineEnding): string => [text, encoding, lineEnding].join('\u0000');
/** Coalesce rapid saves before rebuilding the folder index off the keystroke path. */
const NOTE_INDEX_REFRESH_DELAY_MS = 300;

interface Doc {
  id: string;
  name: string;
  ref: FileRef | null;
  displayPath: string | null;
  state: EditorState;
  savedDoc: Text;
  encoding: TextEncoding;
  savedEncoding: TextEncoding;
  lineEnding: LineEnding;
  savedLineEnding: LineEnding;
  mixedLineEndings: boolean;
  hash: string | null;
  override: string | null;
  sample: boolean;
  saving: boolean;
  revision: number;
  /** AUD-02: sequence of the last draft written for this tab; -1 before any write. */
  journalSeq: number;
  /** Text, encoding and line ending last written to the draft journal; null when no draft exists. */
  journalKey: string | null;
  /** Caret last stored with that draft. Written without touching the chunks when only it changes. */
  journalCursor: number | null;
  /**
   * Batch 2: the live-edits companion slot, used only while this tab's recovered draft is held
   * for review. Fresh edits on the visible (file-version) tab are journaled under a separate
   * companion id (`liveDraftDocId`) so a crash can never collapse the held draft and the live
   * edits into a single recovery entry. Null/-1 when no companion entry exists.
   */
  liveJournalId: string | null;
  liveSeq: number;
  liveKey: string | null;
  liveCursor: number | null;
}
interface ConfirmButton { id: string; label: string; style?: 'primary' | 'danger'; }

class WrytroveApp {
  private settings: Settings;
  private settingsReadFailed: boolean;
  private settingsSaveFailed = false;
  private recentClearFailed = false;
  private workbench: Workbench;
  private markdownPreview = new MarkdownPreview();
  private dictation: DictationEngine | null = null;
  /** Document offset where this session's dictated run begins, and how much of it is dictated text. */
  private dictatedAnchor = 0;
  private dictatedLength = 0;
  private dictationDocId = '';
  private applyingDictation = false;
  private journalKeyRing: JournalKeyRing | null = null;
  private journalKeyError: string | null = null;
  private redactedIds = new Set<string>();
  private recoveryBlocked = false;
  private recoveryCleanupFailed = false;
  private recoveryOperationBusy = false;
  private docs: Doc[] = [];
  private activeId = '';
  private view!: EditorView;
  private languageSerial = 0;
  private recoveryTimer = 0;
  /** Idle timer for autosave; cleared whenever the buffer changes or the feature is switched off. */
  private autosaveTimer = 0;
  private recoveryFailed = false;
  private recoveryQuotaExceeded = false;
  private recoveryMetadataSaved = false;
  private partialRecovery = false;
  /**
   * Phase 2 Batch 2: journal queue and slot registry live in the coordinator (one owner for
   * flush ordering and companion bookkeeping); the journal pass and snapshot stay here.
   */
  private recovery = new RecoveryCoordinator();
  /** Identity of the last written session snapshot, excluding document text. */
  private sessionKey = '';
  private diskChecks = new Map<string, 'changed' | 'unavailable'>();
  /** Tabs whose recovered draft conflicts with the file on disk. The draft is kept until the user resolves it. */
  private pendingReview = new Map<string, { draft: DraftInput; relation: RecoveryRelation }>();
  /** Per-document disk-probe serials, so primary and split checks cannot stale each other. */
  private diskCheckSerials = new Map<string, number>();

  private bumpDiskCheck(docId: string): number {
    const next = (this.diskCheckSerials.get(docId) ?? 0) + 1;
    this.diskCheckSerials.set(docId, next);
    return next;
  }
  private toastTimer = 0;
  private lastGoalPersisted = '';
  /** Document already warned about, so the "autosave needs a location" toast fires once per tab. */
  /** Documents the user was told once that autosave cannot cover (no destination yet). */
  private autosaveNoticeDocs = new Set<string>();
  /** Documents edited since the last autosave pass; either pane can add to it (Batch 2). */
  private autosavePendingDocs = new Set<string>();
  private aiTimer = 0;
  private aiGeneration = 0;
  private aiController: AbortController | null = null;
  private aiCooldownUntil = 0;
  private aiPanelOpen = false;
  private aiActionId: AiActionId = 'improve';
  private aiConsent = new AiSessionConsent();
  private aiConsentEpoch = 0;
  private aiActionPreparing = false;
  private aiActionBusy = false;
  private aiActionController: AbortController | null = null;
  private askBusy = false;
  private askPreparing = false;
  private askController: AbortController | null = null;
  private lastTitle = '';
  private findOpen = false;
  private findRegex = false;
  private findCase = false;
  private closing = false;
  private noteIndex = new NoteIndex();
  private indexToken = 0;
  private indexStale = true;
  private indexNeedsRefresh = true;
  private indexEnabled = true;
  private indexProblem: string | null = null;
  private indexBusy = false;
  private indexRefreshTimer = 0;
  private indexController: AbortController | null = null;
  private indexSnapshot = false;
  private indexUpdateFailures = new Map<string, string>();
  private indexUpdateFailureOverflow = false;
  private indexUpdates = new CoalescingQueue<string | FileSystemFileHandle, { ref: FileRef; digest: string }>(
    async (_key, value, current) => this.updateSavedNote(value.ref, value.digest, current),
    () => this.renderNotesPanel(), NOTE_INDEX_REFRESH_DELAY_MS,
  );
  private goalTracker = new DailyGoalTracker(loadGoalState());
  private statsTimer = 0;
  private stats: TextStats = countTextStats('');
  private outline: Heading[] = [];
  private outlineKey = '';
  private notesOpen = false;
  private notesTab: 'outline' | 'tags' | 'links' = 'outline';
  private minimapCanvas: HTMLCanvasElement | null = null;
  private minimapCache: { key: string; bars: MinimapBar[] } | null = null;
  private lastStatsKey = '';
  private readonly docStore = new DocumentStore();
  private readonly leaseRegistry = new LeaseRegistry();
  private readonly folderLeaseIds = new Map<string, string>();
  private typewriterRaf = 0;
  private captureInFlight = false;
  private noteSubmitInFlight = false;
  private noteDialogKind: 'daily' | 'template' = 'template';
  private tabMenuDocId: string | null = null;
  private tabMenuTrigger: HTMLElement | null = null;
  private draggedDocId: string | null = null;
  private compareSources: CompareSourceOption[] = [];
  private splitOpen = false;
  private splitDocId: string | null = null;
  private splitView: EditorView | null = null;
  /** Last pane that held editor focus; toolbar/menu clicks blur both panes, so commands resolve through this. */
  private editorFocusPane: EditorPane = 'primary';
  private splitSyncing = false;
  private splitLanguageSerial = 0;
  private splitRenderedVersion = '';
  // Load the Markdown parser only when Print / Export is requested.
  private exportTools!: typeof import('./export-document');
  private exportSourceDocId = '';

  constructor() {
    const loaded = loadSettings();
    this.settings = loaded.settings;
    this.settingsReadFailed = loaded.readFailed;
    this.workbench = new Workbench({
      toast: (message) => this.toast(message),
      confirm: (title, message, buttons, eyebrow) => this.confirm(title, message, buttons, eyebrow),
      action: (name) => this.handleAction(name),
      captureSelection: () => this.captureReviewSelection(),
      targetIsCurrent: (target) => this.reviewIsCurrent(target),
      applyReview: (target, replacement) => this.applyReviewedChange(target, replacement),
      focusEditor: () => this.view.focus(),
      showAiActions: () => this.showAiActions(),
      showAskDocument: () => this.showAskDocument(),
      getCommandShortcut: (action) => this.shortcutForAction(action),
      // `displayPath` is only kept for clean files, so a dirty workspace file is identified through
      // its ref. Without the fallback, "unsaved edits block this move/replace" never fired for a
      // file the user had typed into but not yet saved.
      dirtyWorkspacePaths: () => this.docs
        .filter((doc) => this.dirty(doc))
        .map((doc) => refPath(doc.ref) ?? doc.displayPath)
        .filter((path): path is string => !!path),
      activeWorkspaceRelative: () => this.active?.displayPath ?? null,
      rebuildNoteIndexAfterMove: async () => {
        this.invalidateNoteIndex();
        if (this.notesOpen && this.indexEnabled) await this.buildNoteIndex(true);
      },
      onNoteMoved: async (rootName, oldPath, newPath, updatedPaths) => {
        await this.refreshDocsAfterNoteMove(rootName, oldPath, newPath, updatedPaths);
      },
      lineCount: () => this.view.state.doc.lines,
      goToLine: (line, column) => this.goToLine(line, column),
      openWorkspaceFile: async (entry, line, column) => { await this.openWorkspaceFile(entry, line, column); },
      openRecent: (path) => this.openRecent(path),
      listOpenDocuments: () => this.docs.map((doc) => ({ id: doc.id, name: doc.name, detail: refPath(doc.ref) || doc.displayPath || (doc.sample ? 'Example' : 'Unsaved'), path: refPath(doc.ref) })),
      openDocumentsForSearch: (): OpenSearchDocument[] => this.docs.map((doc) => ({
        id: doc.id,
        name: doc.name,
        displayPath: refPath(doc.ref) || doc.displayPath || doc.name,
        path: refPath(doc.ref),
        dirty: this.dirty(doc),
        revision: doc.revision,
        text: doc.state.doc.toString(),
      })),
      switchDocumentAndGoTo: (id, line, column) => {
        if (!this.docs.some((doc) => doc.id === id)) return;
        if (this.activeId !== id) this.switchDoc(id);
        this.goToLine(line, column);
      },
      openTabStateForFile: (entry) => {
        const match = this.docs.find((doc) => this.sameRefPath(doc, entry));
        if (!match) return 'none';
        return this.dirty(match) ? 'dirty' : 'clean';
      },
      applyOpenReplace: (docId, expectedRevision, nextText) => {
        const doc = this.docs.find((item) => item.id === docId);
        if (!doc) throw new Error('That tab was closed before the replacement could be applied.');
        if (doc.revision !== expectedRevision) throw new Error('The open tab changed after preview; run Preview replace again.');
        if (doc.id === this.activeId) {
          this.view.dispatch({ changes: { from: 0, to: this.view.state.doc.length, insert: nextText } });
        } else {
          const tx = doc.state.update({ changes: { from: 0, to: doc.state.doc.length, insert: nextText } });
          doc.state = tx.state;
          doc.revision++;
          this.docStore.markModified(doc.id);
          this.renderFiles();
          this.scheduleRecovery();
          if (this.settings.autosave) this.scheduleAutosave(doc.id);
        }
      },
      writeReplacedWorkspaceFile: async (entry, bytes, expectedHash) => {
        if (entry.kind === 'native') {
          const revoked = await listRevokedFolders().catch(() => [] as string[]);
          if (revoked.some((folder) => pathInside(entry.path, folder))) {
            throw new Error('Access to this folder was revoked. Reopen the folder to write again.');
          }
          await writeTo({ kind: 'native', path: entry.path }, bytes, entry.name, expectedHash ?? null);
          return;
        }
        if (expectedHash) {
          const file = await entry.handle.getFile();
          const currentHash = await sha256(new Uint8Array(await file.arrayBuffer()));
          if (currentHash !== expectedHash) {
            throw new Error('The file changed on disk during preview; nothing was overwritten.');
          }
        }
        await writeTo({ kind: 'browser', handle: entry.handle }, bytes, entry.name, null);
      },
      syncCleanOpenFile: async (entry, bytes, nextText) => {
        const doc = this.docs.find((item) => this.sameRefPath(item, entry));
        if (!doc || this.dirty(doc)) return;
        const nextHash = await sha256(bytes);
        const cursor = Math.min(doc.state.selection.main.head, nextText.length);
        doc.state = createEditorState(nextText, this.settings, (update) => this.onEditorUpdate(update), cursor);
        doc.savedDoc = doc.state.doc;
        doc.hash = nextHash;
        doc.revision++;
        this.diskChecks.delete(doc.id);
        this.docStore.open({ id: doc.id, path: refPath(doc.ref), content: nextText, baseHash: nextHash });
        if (doc.id === this.activeId) {
          this.view.setState(doc.state);
          this.applyEditorPreferences();
          this.lastStatsKey = '';
          this.minimapCache = null;
          this.refreshStats();
          this.drawMinimap();
        }
        this.renderFiles();
        this.scheduleRecovery();
      },
      recentPaths: () => this.settings.rememberRecent ? [...this.settings.recentFiles] : [],
      switchDocument: (id) => this.switchDoc(id),
      // MCP configuration only. Connecting, consent and trust are session state and live in the
      // workbench, so a saved setting can never by itself grant the ability to run anything.
      mcpServers: () => this.settings.mcpServers,
      saveMcpServers: (servers) => {
        this.settings.mcpServers = [...servers];
        this.persistSettings();
      },
      openFolderNote: async (rootName, relative, template) => { await this.openFolderNote(rootName, relative, template); },
      appendToFolderNote: (rootName, relative, text, header) => this.appendToFolderNote(rootName, relative, text, header),
      onIndexChanged: (workspaceChanged) => {
        if (workspaceChanged) { this.noteIndex.clear(); this.indexProblem = null; this.indexSnapshot = false; this.indexUpdateFailures.clear(); this.indexUpdateFailureOverflow = false; }
        this.invalidateNoteIndex();
      },
    });
  }

  private get active(): Doc { return this.docs.find((doc) => doc.id === this.activeId) || this.docs[0]; }

  async start(): Promise<void> {
    document.querySelectorAll<HTMLElement>('[data-icon]').forEach((node) => { setIcon(node, node.dataset.icon || 'info'); });
    this.populateLanguages();
    this.applySettings();
    let restored = false;
    if (this.settings.recovery) {
      try {
        if (desktop && this.settings.recoveryEncryption) await this.ensureJournalKey();
        const session = await loadSession();
        // A later quota-limited snapshot may have metadata but no current text.
        // Do not overwrite either record with the older restored session.
        this.partialRecovery = await hasPartialSessionMetadata();
        if (this.partialRecovery) { this.recoveryBlocked = true; this.recoveryFailed = true; }
        // Read every draft before creating any tab, so an unreadable journal cannot leave half-restored tabs.
        let journal = await readRecoveryDrafts(this.journalKeyRing);
        if (desktop && !this.journalKeyRing && journal.locked.length > 0) {
          const ring = await this.ensureJournalKey();
          if (ring) journal = await readRecoveryDrafts(ring);
        }
        // Sealed drafts need a key that is not loaded. Never replace them with older text.
        if (journal.locked.length) throw new Error('Recovery drafts are sealed with a key that is not loaded.');
        // A newer unfinished draft is reported on its own; the last complete recovery is still restored.
        if (journal.partial.length) this.toast(`${journal.partial.length} newer recovery draft(s) were incomplete and were not restored. The last complete recovery is shown where one exists.`);
        else if (journal.skipped) this.toast(`${journal.skipped} recovery draft(s) could not be verified and were skipped.`);
        // Batch 2: held drafts and live-edits companions are separate journal entries. Grouping
        // them by tab first is what keeps a crash from collapsing two edited versions into one.
        const { heldByDoc, liveByDoc } = groupRecoveryDrafts(journal.drafts);
        const snapshotIds = new Set(session?.documents.map((doc) => doc.id) ?? []);
        // Do not silently drop tabs from large saved sessions.
        const { relations, baselines } = await this.draftRelations(session?.documents ?? [], heldByDoc, liveByDoc);
        for (const saved of session?.documents ?? []) {
          const held = heldByDoc.get(saved.id) ?? null;
          const live = liveByDoc.get(saved.id) ?? null;
          const relation = relations.get(saved.id) ?? null;
          // A snapshot written before companions existed can itself carry the live edits.
          const snapshotHasUnsavedEdits = !saved.textRedacted && saved.text !== (saved.savedText ?? saved.text);
          const decision = planHeldRestore({ hasHeld: !!held, hasLive: !!live, snapshotHasUnsavedEdits, relation });
          let nextSaved = saved;
          if (decision === 'apply-held' && held) {
            nextSaved = this.applyDraft(saved, held, baselines.get(saved.id) ?? null);
          } else if (decision === 'apply-live' && live) {
            nextSaved = saved.textRedacted
              ? { ...saved, text: live.text, savedText: baselines.get(saved.id) ?? '', selection: live.cursor, encoding: live.encoding, lineEnding: live.lineEnding, hash: live.baseHash ?? saved.hash, textRedacted: false }
              : this.applyDraft(saved, live, null);
          } else if (decision === 'review-held' && held) {
            // A draft that conflicts with the file on disk never replaces the text; it waits for the user.
            this.pendingReview.set(saved.id, { draft: held, relation: relation ?? 'disk-newer' });
          } else if (decision === 'review-held-live' && held) {
            // Live edits are the newest editor work: they stay visible whatever the held draft's
            // relation to disk now is, and the held draft keeps waiting for an explicit choice.
            this.pendingReview.set(saved.id, { draft: held, relation: relation ?? 'disk-newer' });
            if (live) {
              const baseline = saved.textRedacted ? (baselines.get(saved.id) ?? '') : (saved.savedText ?? saved.text);
              nextSaved = { ...saved, text: live.text, savedText: baseline, selection: live.cursor, encoding: live.encoding, lineEnding: live.lineEnding, hash: live.baseHash ?? saved.hash, textRedacted: false };
            }
            // Legacy case: the snapshot text already is the live text, savedText the file baseline.
          }
          if (saved.textRedacted && (decision === 'review-held' || decision === 'snapshot')) this.redactedIds.add(saved.id);
          this.docs.push(this.restoreDoc(nextSaved));
        }
        // Drafts without a snapshot tab become recovered tabs rather than being dropped — but
        // never twice. A crash inside Compare draft can leave the copy's entry behind while the
        // original tab still holds the same draft; the held entry stays authoritative and the
        // duplicate orphan is queued for cleanup on the next journal flush.
        const snapshotHeld = [...heldByDoc.values()].filter((draft) => snapshotIds.has(draft.docId));
        for (const [baseId, held] of heldByDoc) {
          if (snapshotIds.has(baseId)) continue;
          const live = liveByDoc.get(baseId) ?? null;
          if (!live && snapshotHeld.some((heldDraft) => draftContentEquals(held, heldDraft))) {
            this.recovery.journaledIds.add(held.docId);
            continue;
          }
          this.docs.push(this.recoveredDoc(held));
          if (live && !draftContentEquals(live, held)) this.pendingReview.set(baseId, { draft: held, relation: 'disk-newer' });
        }
        for (const [baseId, live] of liveByDoc) {
          if (snapshotIds.has(baseId) || heldByDoc.has(baseId)) continue;
          this.docs.push(this.recoveredDoc(live, baseId));
        }
        for (const doc of this.docs) {
          const held = heldByDoc.get(doc.id);
          if (held) {
            doc.journalSeq = held.sequence;
            doc.journalKey = journalKeyOf(held.text, held.encoding, held.lineEnding);
            doc.journalCursor = held.cursor;
            this.recovery.journaledIds.add(doc.id);
          }
          const live = liveByDoc.get(doc.id);
          if (live) {
            doc.liveJournalId = live.docId;
            doc.liveSeq = live.sequence;
            doc.liveKey = journalKeyOf(live.text, live.encoding, live.lineEnding);
            doc.liveCursor = live.cursor;
            this.recovery.trackLive(live.docId, doc.id);
          }
        }
        if (this.docs.length) {
          this.activeId = session && this.docs.some((doc) => doc.id === session.activeId) ? session.activeId : this.docs[0].id;
          restored = true;
        }
      } catch {
        // Never overwrite an unreadable or incompatible snapshot with the example session.
        this.recoveryFailed = true;
        this.recoveryBlocked = true;
      }
    } else if (!this.settingsReadFailed) {
      // A previous deletion could have failed. Retry only when an explicit off setting was readable.
      const result = await saveSession(null);
      if (!result.saved) this.recoveryCleanupFailed = true;
      try { await clearAllDrafts(); } catch { this.recoveryCleanupFailed = true; }
    }
    if (!restored) {
      // Examples are real editable buffers, clearly labelled and never silently saved to disk.
      this.docs.push(this.makeDoc('welcome.py', PYTHON_SAMPLE, { sample: true }));
      this.docs.push(this.makeDoc('quick-notes.md', MARKDOWN_SAMPLE, { sample: true }));
      this.activeId = this.docs[0].id;
    } else if (desktop) {
      await this.refreshCleanRestoredFiles();
    }
    this.view = new EditorView({ state: this.active.state, parent: $('#editor') });
    this.renderAll();
    this.refreshStats();
    await this.applyLanguage();
    // Recovery and editor initialization must finish before actions can mutate tabs.
    this.bindUi();
    this.bindMinimap();
    $('#startup-status').hidden = true;
    $('#app').removeAttribute('inert');
    $('#app').setAttribute('aria-busy', 'false');
    this.view.focus();
    if (this.recoveryFailed) this.toast('Session recovery is unavailable. Save your work to a file.');
    this.scheduleRecovery();
    if (desktop) { await this.bindDesktop(); this.checkVisibleDisks(); }
    else this.bindBrowserDrop();
  }

  private makeDoc(name: string, text = '', options: { ref?: FileRef | null; displayPath?: string | null; encoding?: TextEncoding; lineEnding?: LineEnding; mixed?: boolean; hash?: string | null; sample?: boolean; id?: string; savedText?: string | null; savedEncoding?: TextEncoding; savedLineEnding?: LineEnding; cursor?: number; override?: string | null } = {}): Doc {
    const state = createEditorState(text, this.settings, (update) => this.onEditorUpdate(update), options.cursor || 0);
    const encoding = options.encoding || 'UTF-8';
    const lineEnding = options.lineEnding || 'LF';
    const doc: Doc = {
      id: options.id || uuid(), name, ref: options.ref || null, displayPath: options.displayPath || null, state,
      savedDoc: typeof options.savedText === 'string' ? Text.of(options.savedText.split('\n')) : state.doc,
      encoding, savedEncoding: options.savedEncoding || encoding,
      lineEnding, savedLineEnding: options.savedLineEnding || lineEnding,
      mixedLineEndings: !!options.mixed, hash: options.hash || null,
      override: options.override || null, sample: !!options.sample, saving: false, revision: 0,
      journalSeq: -1, journalKey: null, journalCursor: null,
      liveJournalId: null, liveSeq: -1, liveKey: null, liveCursor: null,
    };
    this.docStore.open({ id: doc.id, path: refPath(doc.ref), content: text, baseHash: doc.hash });
    if (typeof options.savedText === 'string' && options.savedText !== text) {
      this.docStore.markModified(doc.id);
    }
    return doc;
  }

  private async ensureJournalKey(): Promise<JournalKeyRing | null> {
    if (!desktop) return null;
    if (this.journalKeyRing) return this.journalKeyRing;
    try {
      this.journalKeyRing = await nativeJournalKeyProvider.load();
      this.journalKeyError = null;
      return this.journalKeyRing;
    } catch (error) {
      this.journalKeyRing = null;
      this.journalKeyError = error instanceof KeyUnavailableError ? error.message : this.errorText(error);
      return null;
    }
  }

  private restoreDoc(saved: SavedDocument): Doc {
    const allowedEncoding: TextEncoding[] = ['UTF-8', 'UTF-8 BOM', 'UTF-16 LE', 'UTF-16 BE'];
    const allowedEnding: LineEnding[] = ['LF', 'CRLF', 'CR'];
    const initialText = saved.textRedacted && !saved.text && saved.sample
      ? (saved.name === 'welcome.py' ? PYTHON_SAMPLE : saved.name === 'quick-notes.md' ? MARKDOWN_SAMPLE : '')
      : saved.text;
    return this.makeDoc(saved.name, initialText, {
      id: saved.id, ref: desktop && saved.path ? { kind: 'native', path: saved.path } : null,
      encoding: allowedEncoding.includes(saved.encoding) ? saved.encoding : 'UTF-8',
      savedEncoding: allowedEncoding.includes(saved.savedEncoding) ? saved.savedEncoding : saved.encoding,
      lineEnding: allowedEnding.includes(saved.lineEnding) ? saved.lineEnding : 'LF',
      savedLineEnding: allowedEnding.includes(saved.savedLineEnding) ? saved.savedLineEnding : saved.lineEnding,
      mixed: saved.mixedLineEndings, hash: saved.hash, sample: saved.sample, savedText: saved.savedText,
      cursor: saved.selection, override: saved.languageOverride,
    });
  }

  private dirty(doc: Doc): boolean {
    return !doc.state.doc.eq(doc.savedDoc) || doc.encoding !== doc.savedEncoding || doc.lineEnding !== doc.savedLineEnding;
  }

  /** True when a recovery draft matching the tab's current text/format is already stored. */
  private docJournaled(doc: Doc): boolean {
    if (!this.dirty(doc)) return false;
    const key = journalKeyOf(doc.state.doc.toString(), doc.encoding, doc.lineEnding);
    return this.pendingReview.has(doc.id) ? doc.liveKey === key : doc.journalKey === key;
  }

  /** Batch 2: saved-to-disk vs held-in-recovery vs not-yet-held, for tab and split indicators. */
  private docPersistence(doc: Doc): DocPersistence {
    return describeDocPersistence({
      dirty: this.dirty(doc),
      recoveryEnabled: this.settings.recovery,
      recoveryBlocked: this.recoveryBlocked,
      recoveryFailed: this.recoveryFailed,
      journaled: this.docJournaled(doc),
    });
  }

  private async refreshCleanRestoredFiles(): Promise<void> {
    // A clean restored tab should show current disk contents, not a stale recovery copy.
    // Dirty tabs retain their drafts and their old hash for the save-time conflict check.
    for (const doc of this.docs) {
      if (doc.ref?.kind !== 'native' || this.dirty(doc)) continue;
      const forceRedacted = this.redactedIds.has(doc.id);
      try {
        const file = await readNative(doc.ref.path);
        const hash = await sha256(file.bytes);
        // A clean tab adopts the identity from the freshly read bytes; dirty recovered tabs do not.
        doc.ref = file.ref;
        if (!forceRedacted && hash === doc.hash) continue;
        const decoded = decodeFile(file.bytes);
        const cursor = Math.min(doc.state.selection.main.head, decoded.text.length);
        doc.state = createEditorState(decoded.text, this.settings, (update) => this.onEditorUpdate(update), cursor);
        doc.savedDoc = doc.state.doc;
        doc.encoding = doc.savedEncoding = decoded.encoding;
        doc.lineEnding = doc.savedLineEnding = decoded.lineEnding;
        doc.mixedLineEndings = decoded.mixedLineEndings;
        doc.hash = hash;
        this.redactedIds.delete(doc.id);
        this.docStore.open({ id: doc.id, path: refPath(doc.ref), content: decoded.text, baseHash: hash });
        if (this.lastStatsKey.startsWith(`${doc.id}:`)) this.lastStatsKey = '';
        if (this.minimapCache?.key.startsWith(`${doc.id}:`)) this.minimapCache = null;
      } catch {
        // Keep the local snapshot. A later save checks for external changes or a missing file.
        this.toast(`Could not refresh ${doc.name} from disk. Showing the local recovery copy.`);
      }
    }
  }

  private onEditorUpdate(update: ViewUpdate): void {
    if (!this.docs.length || !this.activeId) return;
    if (update.focusChanged && this.view.hasFocus) this.editorFocusPane = 'primary';
    const doc = this.active;
    doc.state = update.state;
    if (update.docChanged) {
      doc.revision++;
      if (this.docStore.get(doc.id)) this.docStore.markModified(doc.id);
      if (this.splitOpen && this.splitView && this.splitDocId === doc.id && !this.splitSyncing) {
        this.splitSyncing = true;
        try {
          this.splitView.dispatch({ changes: update.changes, annotations: Transaction.addToHistory.of(false) });
          this.splitRenderedVersion = `${doc.id}:${doc.revision}`;
        } finally { this.splitSyncing = false; }
      }
      if (!this.applyingDictation && (this.dictation?.getStatus() === 'listening' || this.dictation?.getStatus() === 'starting')) {
        this.remapDictatedRange(update);
      }
      this.renderFiles();
      this.renderSplitHeader();
      this.renderDiskChange();
      this.updateStatus();
      this.updateMarkdownPreview();
      this.scheduleTypewriterScroll();
      this.scheduleRecovery();
      if (this.settings.autosave) this.scheduleAutosave(doc.id);
      this.scheduleStats();
      this.cancelAi();
      this.renderAiStatus();
      if (this.settings.aiEnabled) this.scheduleAi();
      if (this.findOpen) this.updateFindCount();
    } else if (update.selectionSet) {
      this.updateStatus();
      this.scheduleStats();
      this.scheduleTypewriterScroll();
      this.scheduleRecovery();
      this.cancelAi();
      this.renderAiStatus();
    }
  }

  /**
   * Everything the session snapshot stores except document text. Comparing this is cheap (no text
   * is serialized) and decides whether a snapshot rewrite is needed.
   *
   * Carets stay in the key: for a clean tab the snapshot is the only place the caret survives a
   * restart, because clean tabs have no draft. Text lives in the draft journal, which is why a
   * draft-only caret move does not have to be repeated here.
   */
  private sessionMetaKey(): string {
    return JSON.stringify([this.activeId, desktop && this.settings.recoveryEncryption, this.docs.map((doc) => [
      doc.id, doc.name, refPath(doc.ref), doc.hash, doc.encoding, doc.savedEncoding,
      doc.lineEnding, doc.savedLineEnding, doc.mixedLineEndings, doc.override, doc.sample,
      doc.ref?.kind ?? null, doc.state.doc.eq(doc.savedDoc) ? 'clean' : 'dirty',
      doc.state.selection.main.head,
    ])]);
  }

  private snapshot(): Session {
    const sealed = desktop && this.settings.recoveryEncryption && this.journalKeyRing !== null;
    return {
      version: 1, activeId: this.activeId,
      documents: this.docs.map((doc) => {
        const redact = sealed && (!doc.sample || this.dirty(doc));
        return {
          id: doc.id, name: doc.name, path: refPath(doc.ref),
          text: redact ? '' : doc.state.doc.toString(),
          savedText: redact ? null : (doc.state.doc.eq(doc.savedDoc) ? null : doc.savedDoc.toString()),
          ...(redact ? { textRedacted: true } : {}),
          encoding: doc.encoding, savedEncoding: doc.savedEncoding,
          lineEnding: doc.lineEnding, savedLineEnding: doc.savedLineEnding,
          mixedLineEndings: doc.mixedLineEndings, hash: doc.hash,
          selection: redact ? 0 : doc.state.selection.main.head, languageOverride: doc.override,
          sample: doc.sample, wasBrowserFile: doc.ref?.kind === 'browser',
        };
      }),
    };
  }

  /**
   * Debounce an autosave pass over every document edited since the last pass.
   *
   * Batch 2: edits can now arrive in either pane, so the edited document is named explicitly
   * instead of assuming the active tab. A pass re-checks each document with `shouldAutosave`
   * at fire time; `saveDoc` is re-entrancy guarded per document.
   */
  private scheduleAutosave(docId?: string): void {
    if (docId) this.autosavePendingDocs.add(docId);
    else if (this.activeId) this.autosavePendingDocs.add(this.activeId);
    window.clearTimeout(this.autosaveTimer);
    if (!this.settings.autosave) return;
    this.autosaveTimer = window.setTimeout(() => { void this.runAutosave(); }, AUTOSAVE_DELAY_MS);
  }

  private async runAutosave(): Promise<void> {
    if (!this.settings.autosave) {
      this.autosavePendingDocs.clear();
      return;
    }
    const pending = [...this.autosavePendingDocs];
    this.autosavePendingDocs.clear();
    for (const id of pending) {
      const doc = this.docs.find((item) => item.id === id);
      if (!doc) continue;
      const state = {
        refKind: doc.ref?.kind ?? null,
        dirty: this.dirty(doc),
        saving: doc.saving,
        mixedLineEndings: doc.mixedLineEndings,
        chars: doc.state.doc.length,
        // The tab already noticed an external edit. saveDoc would answer that with a modal, which a
        // timer must never do; leave the tab dirty and let the user's own save ask the question.
        diskChanged: this.diskChecks.get(doc.id) === 'changed',
      } as const;
      const decision = shouldAutosave(state);
      if (!decision.save) {
        // Tell the user once, per document, that autosave is not going to cover this buffer — silence
        // here is what makes people lose work believing autosave had them covered.
        if (autosaveNeedsDestination(state) && !this.autosaveNoticeDocs.has(doc.id)) {
          this.autosaveNoticeDocs.add(doc.id);
          this.toast('Autosave needs a location. Save this page once and it will be saved automatically after that.');
        }
        continue;
      }
      if (await this.saveDoc(doc, false, true)) {
        this.renderAiStatus();
        // Edited again while the write was in flight: queue another pass rather than dropping it.
        if (this.dirty(doc)) this.scheduleAutosave(doc.id);
      } else this.toast('Autosave could not write this file. Your changes are still here.');
    }
  }

  private scheduleRecovery(): void {
    if (!this.settings.recovery || this.recoveryBlocked || !this.view) return;
    window.clearTimeout(this.recoveryTimer);
    this.recoveryTimer = window.setTimeout(() => { void this.flushRecovery(); }, 1200);
  }
  /**
   * Compares each held draft with the file on disk. Unreadable files count as changed, so they
   * go to review. Live companions need no relation (they are never auto-applied over a held
   * draft), but a sealed tab showing live edits still needs the current disk text as its saved
   * baseline, so baselines are read for those tabs too.
   */
  private async draftRelations(documents: SavedDocument[], heldDrafts: Map<string, DraftInput>, liveDrafts: Map<string, DraftInput>): Promise<{ relations: Map<string, RecoveryRelation>; baselines: Map<string, string> }> {
    const relations = new Map<string, RecoveryRelation>();
    const baselines = new Map<string, string>();
    for (const saved of documents) {
      const held = heldDrafts.get(saved.id);
      const live = liveDrafts.get(saved.id);
      if ((!held && !live) || !saved.path || !desktop) continue;
      const needsRelation = !!held && (!!saved.textRedacted || !!live || chooseRestoreText(saved.text, held) === 'draft');
      const needsBaseline = !!live && saved.textRedacted;
      if (!needsRelation && !needsBaseline) continue;
      try {
        let diskBytes: Uint8Array | null = null;
        let diskHash: string | null = null;
        try {
          diskBytes = (await readNative(saved.path)).bytes;
          diskHash = await sha256(diskBytes);
        } catch { diskHash = null; }
        let relation: RecoveryRelation | null = null;
        if (held && needsRelation) {
          const contentHash = await sha256(encodeFile(held.text, held.encoding, held.lineEnding));
          relation = classifyDraft({ baseHash: held.baseHash, contentHash }, diskHash);
          relations.set(saved.id, relation);
        }
        if (saved.textRedacted && diskBytes && (live || relation === 'draft-newer')) {
          try { baselines.set(saved.id, decodeFile(diskBytes).text); } catch { /* ignore unreadable baseline */ }
        }
      } catch {
        if (held && needsRelation) relations.set(saved.id, 'disk-newer');
      }
    }
    return { relations, baselines };
  }

  /** Text of a tab's restored draft is applied only when it differs from the saved snapshot. */
  private applyDraft(saved: SavedDocument, draft: DraftInput | null, diskBaseline: string | null = null): SavedDocument {
    if (!draft || (!saved.textRedacted && chooseRestoreText(saved.text, draft) === 'snapshot')) return saved;
    // The saved baseline stays the file content; only the working text comes from the newer draft.
    const savedText = saved.savedText ?? (saved.textRedacted ? (diskBaseline ?? (saved.path ? null : '')) : saved.text);
    return {
      ...saved, text: draft.text, savedText, selection: draft.cursor,
      encoding: draft.encoding, lineEnding: draft.lineEnding, hash: draft.baseHash ?? saved.hash,
      textRedacted: false,
    };
  }

  /**
   * A draft whose tab snapshot is missing. It is kept as an unsaved tab, never dropped.
   * `tabId` is the base tab id for companion drafts, so the recovered tab journals under the
   * same identity on the next flush instead of forking a new one each restart.
   */
  private recoveredDoc(draft: DraftInput, tabId: string = draft.docId): Doc {
    return this.makeDoc('Recovered draft.txt', draft.text, {
      id: tabId, encoding: draft.encoding, lineEnding: draft.lineEnding, cursor: draft.cursor, savedText: '',
    });
  }

  /** Everything a journal pass captures for one tab; compared before/after each awaited write. */
  private journalSignature(doc: Doc): string {
    return [
      this.pendingReview.get(doc.id)?.draft.sequence ?? '',
      this.dirty(doc),
      journalKeyOf(doc.state.doc.toString(), doc.encoding, doc.lineEnding),
      doc.state.selection.main.head,
    ].join('\u0000');
  }

  /**
   * One journal pass over a single tab. Returns the quota flag instead of throwing so one tab's
   * failure cannot skip journaling the tabs after it. A held draft's own entry (under the tab
   * id) is never touched here; fresh edits go to the companion slot under a separate id.
   */
  private async journalDocument(doc: Doc, keyRing: JournalKeyRing | null): Promise<{ textChanged: boolean; quotaExceeded: boolean | null }> {
    const held = this.pendingReview.get(doc.id);
    const text = doc.state.doc.toString();
    const cursor = doc.state.selection.main.head;
    const key = journalKeyOf(text, doc.encoding, doc.lineEnding);
    if (held) {
      // A draft under review is kept until the user resolves it. Edits typed on the visible
      // file-version tab are newer work and get their own companion entry, so an abrupt kill
      // preserves both versions instead of only the one the snapshot happened to capture.
      if (!this.dirty(doc)) return { textChanged: this.recovery.retireLive(doc), quotaExceeded: null };
      if (doc.liveKey === key) {
        if (doc.liveSeq >= 0 && doc.liveJournalId && doc.liveCursor !== cursor) {
          const moved = await updateDraftCursor(doc.liveJournalId, doc.liveSeq, cursor, keyRing);
          doc.liveCursor = moved ? cursor : null;
        }
        return { textChanged: false, quotaExceeded: null };
      }
      const liveId = doc.liveJournalId ?? liveDraftDocId(doc.id);
      doc.liveJournalId = liveId;
      const sequence = nextJournalSequence(doc.liveSeq, Date.now());
      const result = await commitDraft({
        docId: liveId, companionFor: doc.id, pathToken: null, baseHash: doc.hash, sequence, timestamp: Date.now(),
        encoding: doc.encoding, lineEnding: doc.lineEnding, cursor, text,
      }, keyRing);
      if (!result.saved) {
        if (result.lastCompleteSequence !== null) {
          if (result.lastCompleteSequence > doc.liveSeq) doc.liveSeq = result.lastCompleteSequence;
          this.recovery.trackLive(liveId, doc.id);
        }
        return { textChanged: true, quotaExceeded: result.quotaExceeded };
      }
      doc.liveSeq = sequence;
      doc.liveKey = key;
      doc.liveCursor = cursor;
      this.recovery.trackLive(liveId, doc.id);
      return { textChanged: true, quotaExceeded: null };
    }
    if (!this.dirty(doc)) {
      let textChanged = false;
      if (doc.journalKey !== null) {
        await deleteDraftsFor(doc.id);
        doc.journalKey = null;
        doc.journalCursor = null;
        this.recovery.journaledIds.delete(doc.id);
        textChanged = true;
      }
      if (this.recovery.retireLive(doc)) textChanged = true;
      return { textChanged, quotaExceeded: null };
    }
    if (doc.journalKey === key) {
      // Same text and format: store only the caret. Re-sending every chunk here is what made a
      // click in a long document cost a full draft write.
      if (doc.journalSeq >= 0 && doc.journalCursor !== cursor) {
        const moved = await updateDraftCursor(doc.id, doc.journalSeq, cursor, keyRing);
        doc.journalCursor = moved ? cursor : null;
      }
      return { textChanged: this.recovery.retireLive(doc), quotaExceeded: null };
    }
    const sequence = nextJournalSequence(doc.journalSeq, Date.now());
    const result = await commitDraft({
      docId: doc.id, pathToken: null, baseHash: doc.hash, sequence, timestamp: Date.now(),
      encoding: doc.encoding, lineEnding: doc.lineEnding, cursor, text,
    }, keyRing);
    if (!result.saved) {
      if (result.lastCompleteSequence !== null && result.lastCompleteSequence > doc.journalSeq) doc.journalSeq = result.lastCompleteSequence;
      return { textChanged: true, quotaExceeded: result.quotaExceeded };
    }
    doc.journalSeq = sequence;
    doc.journalKey = key;
    doc.journalCursor = cursor;
    this.recovery.journaledIds.add(doc.id);
    // The main slot now carries this text durably, so any companion entry is superseded.
    this.recovery.retireLive(doc);
    return { textChanged: true, quotaExceeded: null };
  }

  /**
   * Write drafts for changed tabs and remove drafts for tabs that are closed or clean.
   * Each write is atomic in the journal, so a failure keeps the last complete draft. One tab's
   * failure no longer aborts the pass: later tabs are still journaled in this flush.
   */
  private async writeJournal(): Promise<{ saved: boolean; quotaExceeded: boolean; textChanged: boolean }> {
    let keyRing: JournalKeyRing | null = null;
    if (desktop && this.settings.recoveryEncryption) {
      keyRing = await this.ensureJournalKey();
      if (!keyRing) return { saved: false, quotaExceeded: false, textChanged: true };
    }
    const open = new Set(this.docs.map((doc) => doc.id));
    // True when any document's text, format or draft presence changed. A flush that only moved a
    // caret leaves the session snapshot valid, so the caller can skip rewriting it.
    let textChanged = false;
    let failure: { quotaExceeded: boolean } | null = null;
    for (const id of [...this.recovery.journaledIds]) {
      if (open.has(id)) continue;
      await deleteDraftsFor(id);
      this.recovery.journaledIds.delete(id);
      textChanged = true;
    }
    for (const [liveId, baseId] of [...this.recovery.liveJournalOwners]) {
      if (open.has(baseId)) continue;
      await deleteDraftsFor(liveId);
      this.recovery.forgetLive(liveId);
      textChanged = true;
    }
    for (const doc of this.docs) {
      // The tab may change while its draft is being written. Rewriting from the fresh state
      // (bounded passes) stops an older completion from standing as the newest recovery copy
      // while newer text exists only in memory; anything still moving is picked up next flush.
      for (let pass = 0; pass < 3; pass += 1) {
        if (!this.docs.includes(doc)) break;
        const before = this.journalSignature(doc);
        const outcome = await this.journalDocument(doc, keyRing);
        if (outcome.textChanged) textChanged = true;
        if (outcome.quotaExceeded !== null) {
          failure ??= { quotaExceeded: outcome.quotaExceeded };
          break;
        }
        if (this.journalSignature(doc) === before) break;
        textChanged = true;
      }
    }
    return { saved: !failure, quotaExceeded: failure?.quotaExceeded ?? false, textChanged };
  }

  private flushRecovery(): Promise<boolean> {
    return this.recovery.enqueue(() => this.flushRecoveryOnce());
  }

  private async flushRecoveryOnce(): Promise<boolean> {
    if (!this.settings.recovery || !this.view) return true;
    if (this.recoveryBlocked) return false;
    window.clearTimeout(this.recoveryTimer);
    try {
      // The journal goes first. The snapshot is written only after the drafts it describes are stored,
      // so the journal is never older than the snapshot it is compared against on restore.
      const journal = await this.writeJournal();
      if (!journal.saved) {
        if (!this.recoveryFailed) this.toast('Could not save a recovery draft. Save your work to a file.');
        this.recoveryFailed = true; this.recoveryQuotaExceeded = journal.quotaExceeded; this.recoveryMetadataSaved = false;
        this.renderRecoveryStatus(); this.renderStorageWarning(); this.renderFiles(); this.renderSplitHeader();
        return false;
      }
      // The snapshot repeats every open document's text. When neither the text (journal) nor the
      // session metadata changed, rewriting it would cost a full copy of the session for nothing.
      const snapshotKey = this.sessionMetaKey();
      if (!journal.textChanged && snapshotKey === this.sessionKey) {
        // The durable snapshot already describes this state, so superseded companions are safe
        // to remove even when no snapshot rewrite was needed this flush.
        await this.recovery.deleteRetiredLive((liveId) => deleteDraftsFor(liveId));
        if (journal.textChanged) { this.renderFiles(); this.renderSplitHeader(); }
        return true;
      }
      const result = await saveSession(this.snapshot());
      if (result.saved) {
        this.sessionKey = snapshotKey;
        // Only now is the snapshot that supersedes companion entries durable.
        await this.recovery.deleteRetiredLive((liveId) => deleteDraftsFor(liveId));
      }
      if (!result.saved && !this.recoveryFailed) this.toast('Could not save a local recovery copy. Save your work to a file.');
      this.recoveryFailed = !result.saved;
      this.recoveryQuotaExceeded = result.quotaExceeded;
      this.recoveryMetadataSaved = result.metadataSaved;
      this.renderRecoveryStatus(); this.renderStorageWarning();
      // A successful pass may just have journaled the current text: refresh saved-vs-held indicators.
      if (journal.textChanged || !result.saved) { this.renderFiles(); this.renderSplitHeader(); }
      return result.saved;
    } catch {
      if (!this.recoveryFailed) this.toast('Could not save a local recovery copy. Save your work to a file.');
      this.recoveryFailed = true; this.recoveryQuotaExceeded = false; this.recoveryMetadataSaved = false;
      this.renderRecoveryStatus(); this.renderStorageWarning();
      return false;
    }
  }

  /**
   * Batch 2: probe one document's file for external changes. Used for both panes, so a file
   * open in the secondary pane gets the same early warning (and autosave suppression) as the
   * primary. The save-time hash check in `saveDoc` remains the authoritative conflict gate.
   */
  private async checkDiskFor(doc: Doc): Promise<void> {
    const serial = this.bumpDiskCheck(doc.id);
    if (!desktop || !this.view) return;
    if (doc.ref?.kind !== 'native' || doc.saving) { this.renderDiskChange(); return; }
    const path = doc.ref.path, hash = doc.hash, identity = doc.ref.identity, version = doc.ref.version;
    // The version probe is a metadata comparison; only a mismatch costs a full read and hash.
    const result = await checkNativeFileChange(path, hash, identity, version);
    if (this.diskCheckSerials.get(doc.id) !== serial || !this.docs.includes(doc)
      || doc.ref?.kind !== 'native' || doc.ref.path !== path || doc.ref.identity !== identity
      || doc.ref.version !== version || doc.hash !== hash || doc.saving) return;
    if (result === 'unchanged') this.diskChecks.delete(doc.id);
    else this.diskChecks.set(doc.id, result);
    this.renderDiskChange();
  }

  private checkActiveDisk(): void {
    if (this.activeId) void this.checkDiskFor(this.active);
  }

  private checkSplitDisk(): void {
    if (!this.splitOpen || !this.splitDocId || this.splitDocId === this.activeId) return;
    const doc = this.docs.find((item) => item.id === this.splitDocId);
    if (doc) void this.checkDiskFor(doc);
  }

  private checkVisibleDisks(): void {
    this.checkActiveDisk();
    this.checkSplitDisk();
  }

  private renderDiskChange(): void {
    const banner = $('#disk-change-warning');
    const doc = this.activeId ? this.active : undefined;
    const status = doc && this.diskChecks.get(doc.id);
    const reload = $<HTMLButtonElement>('#disk-change-reload');
    banner.hidden = !status;
    reload.hidden = status !== 'changed' || !doc || this.dirty(doc);
    if (doc && status) {
      $('#disk-change-message').textContent = status === 'unavailable'
        ? `Cannot check “${doc.name}” on disk. Your editor text is unchanged; save will still check for conflicts.`
        : this.dirty(doc)
          ? `“${doc.name}” changed on disk. Your unsaved edits are preserved; save a copy or review the conflict when saving.`
          : `“${doc.name}” changed on disk. Reload to see the latest contents.`;
    }
    this.renderSplitDiskChange();
  }

  /** Batch 2: the secondary pane's own external-change notice, shown in its header. */
  private renderSplitDiskChange(): void {
    const warning = document.getElementById('split-disk-warning');
    if (!warning) return;
    const doc = this.splitOpen && this.splitDocId && this.splitDocId !== this.activeId
      ? this.docs.find((item) => item.id === this.splitDocId)
      : undefined;
    const status = doc && this.diskChecks.get(doc.id);
    warning.hidden = !status;
    if (!doc || !status) return;
    warning.textContent = status === 'unavailable'
      ? `Cannot check “${doc.name}” on disk`
      : this.dirty(doc)
        ? `“${doc.name}” changed on disk — edits preserved; saving will ask`
        : `“${doc.name}” changed on disk`;
    warning.title = `${doc.name} changed on disk. Saving this pane’s document will ask before overwriting.`;
  }

  private async reloadActiveFromDisk(): Promise<void> {
    const doc = this.active;
    if (doc.ref?.kind !== 'native' || this.dirty(doc) || doc.saving || this.diskChecks.get(doc.id) !== 'changed') return;
    const path = doc.ref.path, revision = doc.revision, oldHash = doc.hash;
    this.bumpDiskCheck(doc.id);
    try {
      // Read again on click; the disk may have changed since the notification.
      const file = await readNative(path);
      const hash = await sha256(file.bytes);
      const decoded = decodeFile(file.bytes);
      if (this.activeId !== doc.id || doc.ref?.kind !== 'native' || doc.ref.path !== path || doc.revision !== revision || doc.hash !== oldHash || doc.saving || this.dirty(doc)) {
        this.toast('The document changed while reloading. Your edits were kept.');
        return;
      }
      const cursor = Math.min(doc.state.selection.main.head, decoded.text.length);
      doc.state = createEditorState(decoded.text, this.settings, (update) => this.onEditorUpdate(update), cursor);
      doc.savedDoc = doc.state.doc;
      doc.encoding = doc.savedEncoding = decoded.encoding;
      doc.lineEnding = doc.savedLineEnding = decoded.lineEnding;
      doc.mixedLineEndings = decoded.mixedLineEndings;
      doc.ref = file.ref;
      doc.hash = hash; doc.revision++;
      this.docStore.open({ id: doc.id, path: refPath(doc.ref), content: decoded.text, baseHash: hash });
      if (this.lastStatsKey.startsWith(`${doc.id}:`)) this.lastStatsKey = '';
      if (this.minimapCache?.key.startsWith(`${doc.id}:`)) this.minimapCache = null;
      this.diskChecks.delete(doc.id);
      this.cancelAi(); this.view.setState(doc.state); this.applyEditorPreferences();
      if (this.findOpen) { openSearchPanel(this.view); this.updateSearchQuery(); }
      this.renderAll(); void this.applyLanguage(); this.scheduleRecovery(); this.view.focus();
      this.toast(`Reloaded ${doc.name} from disk.`);
    } catch (error) {
      this.diskChecks.set(doc.id, 'unavailable'); this.renderDiskChange();
      this.toast(`Could not reload ${doc.name}: ${this.errorText(error)}`);
    }
  }

  private populateLanguages(): void {
    const select = $<HTMLSelectElement>('#language');
    const auto = el('option'); auto.value = '__auto__'; auto.textContent = 'Auto · Plain text'; select.append(auto);
    const plain = el('option'); plain.value = 'Plain text'; plain.textContent = 'Plain text'; select.append(plain);
    for (const language of [...allLanguages()].sort((a, b) => a.name.localeCompare(b.name))) {
      const option = el('option'); option.value = language.name; option.textContent = language.name; select.append(option);
    }
  }

  private async applyLanguage(): Promise<void> {
    if (!this.view) return;
    const doc = this.active;
    const serial = ++this.languageSerial;
    const description = findLanguage(doc.name, doc.override);
    try {
      const support = description ? await description.load() : [];
      if (serial !== this.languageSerial || doc.id !== this.activeId) return;
      this.view.dispatch({ effects: languageCompartment.reconfigure(support) });
    } catch { if (serial === this.languageSerial) this.toast(`Could not load highlighting for ${description?.name || 'this file'}.`); }
    this.updateStatus();
  }

  private switchDoc(id: string): void {
    if (id === this.activeId) { this.view.focus(); return; }
    const next = this.docs.find((doc) => doc.id === id); if (!next) return;
    const previousId = this.activeId;
    this.cancelAi(); clearGhost(this.view);
    this.activeId = id;
    if (this.dictation?.getStatus() === 'listening' || this.dictation?.getStatus() === 'starting') {
      this.dictationDocId = id;
      this.dictatedAnchor = next.state.selection.main.head;
      this.dictatedLength = 0;
    }
    this.view.setState(next.state);
    this.applyEditorPreferences();
    if (this.findOpen) { openSearchPanel(this.view); this.updateSearchQuery(); }
    this.renderAll();
    void this.applyLanguage();
    this.scheduleRecovery();
    // Switching away from a dirty tab is a natural save point: the user has stopped typing in it,
    // and waiting for the idle timer would leave it dirty behind a tab they can no longer see.
    if (this.settings.autosave && previousId) this.scheduleAutosave(previousId);
    this.view.focus();
    this.checkVisibleDisks();
  }

  private newFile(): void {
    const names = new Set(this.docs.map((doc) => doc.name));
    let name = 'Untitled', n = 2;
    while (names.has(name)) name = `Untitled ${n++}`;
    const doc = this.makeDoc(name);
    this.docs.push(doc); this.switchDoc(doc.id);
    this.toast('A fresh page, just for you.');
  }

  private readonly largeFiles = new LargeFileView();

  private async loadNativeForOpen(path: string, displayPath?: string): Promise<OpenedFile | null> {
    const editableLimit = currentEditableFileLimit();
    try {
      return { ...(await readNative(path, editableLimit)), displayPath };
    } catch (error) {
      if (!(error instanceof NativeFileTooLargeError)) throw error;
      const info = await inspectNativeFile(path);
      if (info.size <= editableLimit) return { ...(await readNative(path, editableLimit)), displayPath };
      await this.largeFiles.open(path, fileName(path), info);
      return null;
    }
  }

  private async openFiles(): Promise<void> {
    try {
      if (desktop) { await this.openNativePaths(await pickNativePaths()); return; }
      const result = await pickFiles();
      const failures = [...result.failures];
      for (const file of result.files) {
        try { await this.addOpened(file); }
        catch (error) { failures.push({ name: file.name, message: this.errorText(error) }); }
      }
      this.reportOpenFailures(failures);
    } catch (error) { this.toast(`Could not open file picker: ${this.errorText(error)}`); }
  }

  private reportOpenFailures(failures: OpenFailure[]): void {
    if (!failures.length) return;
    const dialog = $<HTMLDialogElement>('#open-errors-dialog');
    const list = $('#open-errors-list');
    if (!dialog.open) list.replaceChildren();
    $('#open-errors-summary').textContent = 'The files below could not be opened and were not changed.';
    for (const failure of failures) {
      const item = el('li');
      const name = el('strong'); name.textContent = failure.name;
      const reason = el('span'); reason.textContent = failure.message;
      item.append(name, reason); list.append(item);
    }
    if (!dialog.open) {
      dialog.showModal();
      $<HTMLButtonElement>('#open-errors-dialog .modal-actions button').focus();
    }
  }

  private async addOpened(file: OpenedFile): Promise<void> {
    if (file.ref.kind === 'native') {
      const path = file.ref.path;
      const same = this.docs.find((doc) => doc.ref?.kind === 'native' && doc.ref.path.toLowerCase() === path.toLowerCase());
      if (same) { this.switchDoc(same.id); this.recordRecent(path); return; }
    } else if (file.ref.kind === 'browser') {
      for (const current of this.docs) {
        if (current.ref?.kind !== 'browser') continue;
        let same = current.ref.handle === file.ref.handle;
        if (!same && typeof current.ref.handle.isSameEntry === 'function') {
          try { same = await current.ref.handle.isSameEntry(file.ref.handle); } catch { /* treat unavailable identity as distinct */ }
        }
        if (same) { this.switchDoc(current.id); return; }
      }
    }
    const decoded = decodeFile(file.bytes);
    const hash = await sha256(file.bytes);
    const doc = this.makeDoc(file.name, decoded.text, { ref: file.ref, displayPath: file.displayPath, encoding: decoded.encoding, lineEnding: decoded.lineEnding, mixed: decoded.mixedLineEndings, hash });
    // Replace an unused empty untitled buffer, without throwing away anything typed.
    const empty = this.docs.find((item) => !item.ref && !item.sample && !this.dirty(item) && item.state.doc.length === 0);
    this.docs.push(doc);
    // Switch while the old document still exists: update listeners must never target a different tab.
    this.switchDoc(doc.id);
    if (empty) {
      this.docs.splice(this.docs.indexOf(empty), 1);
      this.docStore.close(empty.id);
      this.renderFiles();
    }
    if (file.ref.kind === 'native') this.recordRecent(file.ref.path);
    if (decoded.mixedLineEndings) this.toast(`Mixed line endings detected in ${file.name}. Saving will normalize them to ${decoded.lineEnding}.`);
  }

  private recordRecent(path: string): void {
    if (!this.settings.rememberRecent || this.settingsReadFailed) return;
    this.settings.recentFiles = [path, ...this.settings.recentFiles.filter((item) => item.toLowerCase() !== path.toLowerCase())].slice(0, 20);
    this.persistSettings();
  }

  private async openRecent(path: string): Promise<void> {
    try { const file = await this.loadNativeForOpen(path); if (file) await this.addOpened(file); }
    catch (error) { this.reportOpenFailures([{ name: path, message: this.errorText(error) }]); }
  }

  private async openWorkspaceFile(entry: WorkspaceFile, line?: number, column?: number): Promise<Doc | null> {
    try {
      const opened = entry.kind === 'native' ? await this.loadNativeForOpen(entry.path, entry.relative) : await readWorkspaceFile(entry);
      if (!opened) return null;
      await this.addOpened(opened);
      const openedDoc = this.docs.find((doc) => this.sameRefPath(doc, entry)) ?? this.active;
      if (line) {
        const doc = this.active;
        if (this.dirty(doc)) this.toast('Search results refer to the saved file; unsaved changes may shift the line.');
        else if (doc.hash && await sha256(opened.bytes) !== doc.hash) this.toast('The file changed on disk since it was opened; this saved-file result may not match the editor.');
        if (!this.docs.includes(doc)) return openedDoc;
        if (this.activeId !== doc.id) this.switchDoc(doc.id);
        this.goToLine(line, column);
      }
      return openedDoc;
    } catch (error) { this.reportOpenFailures([{ name: entry.relative, message: this.errorText(error) }]); return null; }
  }

  private goToLine(line: number, column = 1): void {
    const number = Math.max(1, Math.min(this.view.state.doc.lines, Math.trunc(line)));
    const target = this.view.state.doc.line(number);
    const position = Math.min(target.to, target.from + Math.max(0, Math.trunc(column) - 1));
    this.view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) });
    this.view.focus();
  }

  private captureReviewSelection(): ReviewTarget {
    const selection = this.view.state.selection;
    if (selection.ranges.length !== 1) throw new Error('Select one continuous range of text to review.');
    const range = selection.main;
    const doc = this.active;
    return makeReviewTarget(doc.id, doc.revision, refPath(doc.ref) || doc.displayPath || doc.name, range.from, range.to, this.view.state.sliceDoc(range.from, range.to));
  }

  private reviewIsCurrent(target: ReviewTarget): boolean {
    const doc = this.docs.find((item) => item.id === target.docId);
    if (!doc || target.to > doc.state.doc.length) return false;
    return reviewTargetIsCurrent(target, doc.id, doc.revision, doc.state.sliceDoc(target.from, target.to));
  }

  private applyReviewedChange(target: ReviewTarget, replacement: string): void {
    if (!this.reviewIsCurrent(target)) throw new Error('The target document changed or was closed. Select it again before applying.');
    if (target.docId !== this.activeId) this.switchDoc(target.docId);
    this.view.dispatch({
      changes: { from: target.from, to: target.to, insert: replacement },
      selection: { anchor: target.from + replacement.length },
      annotations: isolateHistory.of('full'),
      userEvent: 'input.wrytrove-review',
    });
    this.view.focus();
  }

  private reportNativeSaveMetadata(name: string, metadata: NativeSaveMetadata): void {
    const description = describeNativeSaveMetadata(metadata);
    // A save that preserved everything it could check must not raise a notice. The banner is for a
    // detected difference or a failed check only; a permanent warning trains users to ignore it.
    $('#save-metadata-message').textContent = description ? `Saved “${name}”. ${description}` : '';
    $('#save-metadata-warning').hidden = description.length === 0;
  }

  /**
   * Save without any UI of its own. Autosave must never open a dialog or take focus, so it only
   * runs when `shouldAutosave` says the write needs no decision; this flag suppresses the "Saved X"
   * toast that would otherwise fire every two seconds of typing.
   */
  private async saveDoc(doc: Doc, saveAs = false, quiet = false): Promise<boolean> {
    if (doc.saving) { this.toast('This file is already being saved.'); return false; }
    doc.saving = true;
    try {
      if (doc.mixedLineEndings) {
        const choice = await this.confirm('Mixed line endings', `This file contains more than one line-ending style. Saving will normalize every line to ${doc.lineEnding}. The original mix cannot be preserved. Continue?`, [
          { id: 'cancel', label: 'Cancel' }, { id: 'continue', label: 'Save anyway', style: 'primary' },
        ], 'CHECK BEFORE SAVING');
        if (choice !== 'continue') return false;
      }
      let target = !saveAs && doc.ref && doc.ref.kind !== 'download' ? { name: doc.name, ref: doc.ref } : await chooseSaveTarget(doc.name.startsWith('Untitled') ? 'Untitled.txt' : doc.name);
      if (!target) return false;
      const textAtSave = doc.state.doc;
      const storeRevisionAtSave = this.docStore.get(doc.id)?.revision ?? 1;
      const encodingAtSave = doc.encoding, endingAtSave = doc.lineEnding;
      const bytes = encodeFile(textAtSave.toString(), encodingAtSave, endingAtSave);
      let sameTarget = await this.sameRef(doc.ref, target.ref);
      // Only a save over the file this tab was opened from may carry its recorded identity.
      const adoptIdentity = (chosen: { name: string; ref: FileRef }) => {
        if (sameTarget && doc.ref?.kind === 'native' && chosen.ref.kind === 'native') chosen.ref.identity = doc.ref.identity;
      };
      adoptIdentity(target);
      let expected = saveAttempt({ sameTarget, hash: doc.hash }).expected;
      let outcome: WriteOutcome;
      for (;;) {
        try { outcome = await writeTo(target.ref, bytes, target.name, expected); break; }
        catch (error) {
          if (!(error instanceof ExternalChangeError)) throw error;
          const choice = await this.confirm('File changed on disk', `“${target.name}” already exists, changed outside Wrytrove, was removed, or its original identity is unavailable. Overwriting may lose changes.`, [
            { id: 'cancel', label: 'Cancel' }, { id: 'save-as', label: 'Save a copy' }, { id: 'overwrite', label: 'Overwrite', style: 'danger' },
          ], 'CHECK BEFORE SAVING');
          const step = planConflictRetry(choice as ConflictChoice);
          if (!step.retry) return false;
          if (step.chooseTarget) {
            const newTarget = await chooseSaveTarget(doc.name); if (!newTarget) return false;
            target = newTarget; sameTarget = await this.sameRef(doc.ref, target.ref);
            expected = saveAttempt({ sameTarget, hash: doc.hash }).expected;
            adoptIdentity(target);
            // Even choosing the same file or an existing copy must be checked again.
            continue;
          }
          outcome = await writeTo(target.ref, bytes, target.name, expected, step.force); break;
        }
      }
      if (outcome.nativeMetadata) this.reportNativeSaveMetadata(target.name, outcome.nativeMetadata);
      if (!sameTarget) doc.displayPath = null;
      // Ask the store *before* the tab's hash moves to the freshly written digest: `canSave` compares
      // the recorded base hash with the hash the file had when this save started.
      const storeDecision = this.docStore.get(doc.id)
        ? this.docStore.canSave(doc.id, storeRevisionAtSave, sameTarget ? doc.hash : null)
        : null;
      doc.ref = target.ref; doc.name = target.name; doc.hash = outcome.digest; doc.sample = false;
      let storeStayedDirty = false;
      if (storeDecision?.allowed) {
        this.docStore.markSaved(doc.id, storeRevisionAtSave, outcome.digest, refPath(target.ref));
      } else if (storeDecision) {
        // The store entry moved on (or its base hash no longer matches) between this save starting
        // and finishing. The bytes are on disk, so the save is real, but the store must stay dirty:
        // marking it clean here is what let a stale entry suppress the next conflict.
        storeStayedDirty = true;
      }
      this.diskChecks.delete(doc.id); this.bumpDiskCheck(doc.id);
      if (target.ref.kind === 'native') this.recordRecent(target.ref.path);
      doc.savedDoc = textAtSave; doc.savedEncoding = encodingAtSave; doc.savedLineEnding = endingAtSave; doc.mixedLineEndings = false;
      this.renderAll(); if (doc.id === this.activeId) void this.applyLanguage();
      this.scheduleRecovery();
      this.enqueueSavedNote(target.ref, outcome.digest);
      if (!quiet) {
        this.toast(target.ref.kind === 'download'
          ? 'A copy was downloaded. Browser preview cannot overwrite the original file.'
          : `Saved ${doc.name}.${storeStayedDirty ? ' It is still marked unsaved because the tab changed during the save.' : ''}`);
      }
      // Clicking the toolbar save button leaves focus on that button, so anything typed, pasted or
      // dictated straight after a save would be dropped. A keyboard save is already here, which
      // makes this a no-op rather than a second code path.
      if (doc.id === this.activeId && !this.splitView?.hasFocus) this.view.focus();
      return true;
    } catch (error) {
      if (error instanceof NativeSaveError && (error.phase === 'replace' || error.phase === 'unknown')) {
        this.toast(error.message);
      } else {
        this.toast(`Could not save ${doc.name}: ${this.errorText(error)}`);
      }
      return false;
    }
    finally { doc.saving = false; }
  }

  private async sameRef(a: FileRef | null, b: FileRef): Promise<boolean> {
    if (!a || a.kind !== b.kind) return false;
    if (a.kind === 'native' && b.kind === 'native') return sameNativePath(a.path, b.path);
    if (a.kind === 'browser' && b.kind === 'browser') {
      if (a.handle === b.handle) return true;
      try {
        if (typeof a.handle.isSameEntry === 'function') return await a.handle.isSameEntry(b.handle);
      } catch { /* Never silently skip a conflict check when identity is unknown. */ }
      throw new Error('Cannot verify whether this is the same file. Save to a different destination or reopen the file.');
    }
    return false;
  }

  // Only on exit. A timer or an in-flight write does not protect the current text and format.
  private hasUnjournaledChanges(): boolean {
    return this.docs.some((doc) => this.dirty(doc) && (
      !this.settings.recovery || this.recoveryBlocked || this.recoveryFailed ||
      this.pendingReview.has(doc.id) ||
      doc.journalKey !== journalKeyOf(doc.state.doc.toString(), doc.encoding, doc.lineEnding)
    ));
  }

  private async confirmClose(doc: Doc): Promise<boolean> {
    if (doc.saving) { this.toast('Wait for the file to finish saving.'); return false; }
    if (this.pendingReview.has(doc.id)) {
      // Consent to discard a held draft cannot authorize discarding newer editor changes.
      if (this.dirty(doc)) {
        this.switchDoc(doc.id);
        this.toast('Review recovered drafts before closing. Compare draft opens a separate tab and keeps your edits.');
        $('#draft-review-compare').focus();
        return false;
      }
      const choice = await this.confirm('Discard the recovered draft?', `“${doc.name}” changed on disk after your unsaved draft. Closing keeps the file version and discards the draft.`, [
        { id: 'cancel', label: 'Cancel' }, { id: 'discard', label: 'Discard draft', style: 'danger' },
      ]);
      if (choice !== 'discard') return false;
      this.pendingReview.delete(doc.id);
      return true;
    }
    if (!this.dirty(doc)) return true;
    const choice = await this.confirm('Save your changes?', `“${doc.name}” has unsaved changes. Save them before closing this tab?`, [
      { id: 'cancel', label: 'Cancel' }, { id: 'discard', label: 'Don’t save', style: 'danger' }, { id: 'save', label: 'Save changes', style: 'primary' },
    ]);
    if (choice === 'discard') return true;
    if (choice === 'save') {
      if (!(await this.saveDoc(doc))) return false;
      // An asynchronous save writes a snapshot. Never close if the user edited
      // the document again while the dialog or file write was in progress.
      if (this.dirty(doc)) { this.toast('The document changed while saving. Save again before closing.'); return false; }
      return true;
    }
    return false;
  }
  private async closeDoc(id: string): Promise<boolean> {
    const doc = this.docs.find((item) => item.id === id); if (!doc || !(await this.confirmClose(doc))) return false;
    const index = this.docs.indexOf(doc); const wasActive = doc.id === this.activeId;
    this.docs.splice(index, 1); this.docStore.close(doc.id); this.diskChecks.delete(doc.id); this.bumpDiskCheck(doc.id);
    this.pendingReview.delete(doc.id);
    if (this.lastStatsKey.startsWith(`${doc.id}:`)) this.lastStatsKey = '';
    if (this.minimapCache?.key.startsWith(`${doc.id}:`)) this.minimapCache = null;
    if (!this.docs.length) this.docs.push(this.makeDoc('Untitled'));
    if (wasActive) {
      // switchDoc needs a valid old active document while clearing ghost.
      this.activeId = this.docs[Math.min(index, this.docs.length - 1)].id;
      this.cancelAi(); this.view.setState(this.active.state); this.applyEditorPreferences();
      if (this.findOpen) { openSearchPanel(this.view); this.updateSearchQuery(); }
      void this.applyLanguage(); this.view.focus();
    }
    this.renderAll(); this.scheduleRecovery(); this.checkVisibleDisks();
    return true;
  }

  private async closeOtherDocs(keepId: string): Promise<void> {
    const targets = tabsToCloseOthers(this.docs, keepId);
    for (const target of targets) {
      if (!(await this.closeDoc(target.id))) break;
    }
  }

  private async closeDocsToRight(pivotId: string): Promise<void> {
    const targets = tabsToCloseRight(this.docs, pivotId);
    for (const target of targets) {
      if (!(await this.closeDoc(target.id))) break;
    }
  }

  private reorderDoc(fromId: string, toIndex: number): void {
    const reordered = reorderTabs(this.docs, fromId, toIndex);
    if (reordered.every((doc, index) => doc === this.docs[index])) return;
    this.docs = reordered;
    this.renderFiles();
    this.scheduleRecovery();
  }

  private moveDoc(id: string, delta: -1 | 1): void {
    const moved = moveTabStep(this.docs, id, delta);
    if (moved.every((doc, index) => doc === this.docs[index])) return;
    this.docs = moved;
    this.renderFiles();
    this.scheduleRecovery();
  }

  private fileBadge(name: string): HTMLElement {
    const lower = name.toLowerCase();
    let label = 'TXT', kind = 'other';
    if (/\.pyw?$/.test(lower)) { label = 'PY'; kind = ''; }
    else if (/\.(md|markdown|mdx)$/.test(lower)) { label = 'MD'; kind = 'md'; }
    else if (/\.(js|jsx|mjs|cjs)$/.test(lower)) { label = 'JS'; kind = 'js'; }
    else if (/\.(ts|tsx)$/.test(lower)) { label = 'TS'; kind = 'md'; }
    else if (/\.(json|ya?ml|toml|xml)$/.test(lower)) { label = '{}'; kind = 'data'; }
    else if (/\.(html|htm)$/.test(lower)) { label = '<>'; kind = 'js'; }
    else if (/\.css$/.test(lower)) { label = '#'; kind = 'md'; }
    else if (/\.rs$/.test(lower)) { label = 'RS'; kind = 'js'; }
    else if (/\.go$/.test(lower)) { label = 'GO'; kind = 'md'; }
    else if (/\.java$/.test(lower)) { label = 'JV'; kind = 'js'; }
    else if (/\.(c|cpp|h|hpp|cs)$/.test(lower)) { label = 'C'; kind = 'data'; }
    const badge = el('span', `file-icon ${kind}`); badge.textContent = label; badge.setAttribute('aria-hidden', 'true'); return badge;
  }

  private renderFiles(): void {
    const tabs = $('#tabs'), list = $('#file-list');
    tabs.replaceChildren(); list.replaceChildren();
    const nameCounts = new Map<string, number>(), labelCounts = new Map<string, number>();
    for (const doc of this.docs) nameCounts.set(doc.name.toLowerCase(), (nameCounts.get(doc.name.toLowerCase()) || 0) + 1);
    const dirtyCue = getNonColorStateCue('dirty');
    for (let docIndex = 0; docIndex < this.docs.length; docIndex++) {
      const doc = this.docs[docIndex];
      const fullPath = refPath(doc.ref) || doc.displayPath;
      const parent = fullPath?.match(/^(.*)[\\/][^\\/]+$/u)?.[1] || (doc.sample ? 'example' : 'unsaved');
      let displayName = (nameCounts.get(doc.name.toLowerCase()) || 0) > 1 ? `${doc.name} · ${parent}` : doc.name;
      const labelKey = displayName.toLowerCase();
      const labelCount = (labelCounts.get(labelKey) || 0) + 1; labelCounts.set(labelKey, labelCount);
      if (labelCount > 1) displayName += ` (${labelCount})`;
      const active = doc.id === this.activeId, dirty = this.dirty(doc);
      const persistence = this.docPersistence(doc);
      const tab = el('div', `tab${active ? ' active' : ''}`);
      tab.setAttribute('role', 'tab'); tab.setAttribute('aria-selected', String(active)); tab.tabIndex = active ? 0 : -1;
      tab.title = `${fullPath || `${doc.name}${doc.sample ? ' (example)' : ''}`}${dirty ? ` — ${DOC_PERSISTENCE_LABELS[persistence]}` : ''}`;
      tab.dataset.docId = doc.id;
      tab.dataset.dirty = String(dirty);
      tab.dataset.persistence = persistence;
      tab.draggable = this.docs.length > 1;
      tab.append(this.fileBadge(doc.name));
      const tabName = el('span', 'tab-name'); tabName.textContent = displayName; tab.append(tabName);
      if (dirty) {
        const dot = el('span', 'dirty-dot');
        dot.title = DOC_PERSISTENCE_LABELS[persistence];
        dot.setAttribute('aria-hidden', 'true');
        tab.append(dot);
        const sr = el('span', 'sr-only');
        sr.textContent = `, ${dirtyCue.ariaLabelSuffix}${persistence === 'held-in-recovery' ? ' (held in local recovery)' : persistence === 'recovery-unavailable' ? ' (recovery unavailable)' : ''}`;
        tab.append(sr);
      }
      const close = el('button', 'tab-close'); close.type = 'button'; setIcon(close, 'close', 13); close.setAttribute('aria-label', `Close ${doc.name}`); close.title = `Close ${doc.name}`;
      close.addEventListener('click', (event) => { event.stopPropagation(); void this.closeDoc(doc.id); });
      tab.append(close); tab.addEventListener('click', () => this.switchDoc(doc.id));
      tab.addEventListener('mousedown', (event) => { if (event.button === 1) event.preventDefault(); });
      tab.addEventListener('auxclick', (event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        event.stopPropagation();
        void this.closeDoc(doc.id);
      });
      tab.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this.openTabContextMenu(doc.id, event.clientX, event.clientY, tab);
      });
      tab.addEventListener('dragstart', (event) => {
        this.draggedDocId = doc.id;
        if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', doc.id); }
      });
      tab.addEventListener('dragover', (event) => {
        if (!this.draggedDocId || this.draggedDocId === doc.id) return;
        event.preventDefault();
        tab.classList.add('drag-over');
      });
      tab.addEventListener('dragleave', () => tab.classList.remove('drag-over'));
      tab.addEventListener('drop', (event) => {
        tab.classList.remove('drag-over');
        if (!this.draggedDocId || this.draggedDocId === doc.id) return;
        event.preventDefault();
        const fromId = this.draggedDocId;
        this.draggedDocId = null;
        this.reorderDoc(fromId, docIndex);
      });
      tab.addEventListener('dragend', () => { this.draggedDocId = null; });
      tab.addEventListener('keydown', (event) => {
        // A close button is nested inside the tab: never intercept its Enter/Space.
        if (event.target !== tab) return;
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          const rect = tab.getBoundingClientRect();
          this.openTabContextMenu(doc.id, rect.left + 8, rect.bottom + 2, tab);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.switchDoc(doc.id); return; }
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const index = this.docs.findIndex((item) => item.id === doc.id);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? this.docs.length - 1
          : (index + (event.key === 'ArrowRight' ? 1 : -1) + this.docs.length) % this.docs.length;
        this.switchDoc(this.docs[next].id);
        tabs.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
      });
      tabs.append(tab);

      const item = el('button', `file-list-item${active ? ' active' : ''}`); item.type = 'button'; item.setAttribute('role', 'listitem');
      item.dataset.dirty = String(dirty);
      item.title = fullPath || doc.name; item.append(this.fileBadge(doc.name));
      const itemName = el('span', 'file-list-name'); itemName.textContent = displayName; item.append(itemName);
      if (dirty) {
        const state = el('span', 'file-list-state'); state.textContent = 'MODIFIED'; state.setAttribute('aria-hidden', 'true'); item.append(state);
        const dot = el('span', 'dirty-dot'); dot.title = 'Unsaved changes'; dot.setAttribute('aria-hidden', 'true'); item.append(dot);
        const sr = el('span', 'sr-only'); sr.textContent = `, ${dirtyCue.ariaLabelSuffix}`; item.append(sr);
      }
      else if (doc.sample) { const tag = el('span', 'file-list-state'); tag.textContent = 'SAMPLE'; item.append(tag); }
      item.addEventListener('click', () => this.switchDoc(doc.id)); list.append(item);
    }
    $('#file-count').textContent = String(this.docs.length);
    const doc = this.active;
    $('#breadcrumb-file').textContent = doc.name;
    $('#breadcrumb-root').textContent = doc.sample ? 'EXAMPLES' : 'YOUR FILES';
    $('#toolbar-dirty').hidden = !this.dirty(doc);
    $('#example-banner').hidden = !doc.sample;
    const title = `${this.dirty(doc) ? '● ' : ''}${doc.name} — Wrytrove`;
    if (title !== this.lastTitle) {
      this.lastTitle = title; document.title = title;
      if (desktop) void getCurrentWindow().setTitle(title).catch(() => {});
    }
  }


  /* -------------------------------------------------------------------------------------- *
   * Writing surface: word statistics, goals, outline, focus modes and the minimap.
   * -------------------------------------------------------------------------------------- */

  /** Debounced statistics so typing stays responsive on a long note. */
  private scheduleStats(): void {
    window.clearTimeout(this.statsTimer);
    // Counting is O(n); on a huge buffer a longer debounce keeps typing smooth while the numbers
    // still catch up within a couple of seconds.
    const slow = (this.view?.state.doc.length ?? 0) > 400_000;
    this.statsTimer = window.setTimeout(() => this.refreshStats(), slow ? 1_400 : 220);
  }

  private refreshStats(): void {
    if (!this.view || !this.activeId) return;
    const doc = this.active;
    const statsKey = `${doc.id}:${doc.revision}`;
    if (statsKey !== this.lastStatsKey) {
      this.lastStatsKey = statsKey;
      const text = doc.state.doc.toString();
      this.stats = countTextStats(text);
      $('#word-count').textContent = `${this.stats.words.toLocaleString()} ${this.stats.words === 1 ? 'word' : 'words'}`;
      const read = this.stats.readingMinutes ? ` · ${this.stats.readingMinutes} min read` : '';
      $('#read-stats').textContent = isLargeDocument(text.length)
        ? `${this.stats.characters.toLocaleString()} characters`
        : `${this.stats.characters.toLocaleString()} characters${read}`;
      $('#word-count').title = describeStats(this.stats);
      $('#read-stats').title = `${this.stats.paragraphs.toLocaleString()} paragraph(s) · ${this.stats.lines.toLocaleString()} line(s)`;
      this.goalTracker.record(doc.id, this.stats.words);
      this.renderGoal();
      this.refreshOutline(text);
      this.renderNotesPanel();
    } else if (this.notesOpen && this.notesTab === 'outline') {
      this.renderOutline();
    }
    this.drawMinimap();
  }

  private renderGoal(): void {
    const chip = $('#goal-chip');
    const status = this.goalTracker.status();
    if (!status.target) { chip.hidden = true; return; }
    chip.hidden = false;
    chip.classList.toggle('met', status.met);
    $('#goal-text').textContent = status.met
      ? `${status.words.toLocaleString()}/${status.target.toLocaleString()} · goal met`
      : `${status.words.toLocaleString()}/${status.target.toLocaleString()} words today`;
    chip.title = status.met
      ? `Daily goal met — ${status.words.toLocaleString()} words written today.`
      : `${status.remaining.toLocaleString()} words to today's goal of ${status.target.toLocaleString()}.`;
    const value = $('#setting-goal-value');
    if (value) value.textContent = status.met ? `Met (${status.words.toLocaleString()})` : `${status.words.toLocaleString()} of ${status.target.toLocaleString()}`;
    // `renderGoal` runs on every statistics refresh, so persisting unconditionally meant a
    // localStorage write (and a JSON serialisation) several times a second while typing.
    this.persistGoal();
  }

  private persistGoal(): void {
    // A goal is optional; losing it must never block editing.
    const state = this.goalTracker.toJSON();
    const serialized = JSON.stringify(state);
    if (serialized === this.lastGoalPersisted) return;
    if (saveGoalState(state)) this.lastGoalPersisted = serialized;
  }

  private setGoal(target: number): void {
    this.goalTracker.setTarget(target);
    this.goalTracker.record(this.activeId, this.stats.words);
    this.persistGoal();
    this.renderGoal();
    $('#setting-goal-value').textContent = target ? `${this.goalTracker.words.toLocaleString()} of ${target.toLocaleString()}` : 'Off';
    this.toast(target ? `Daily goal set to ${target.toLocaleString()} words.` : 'Daily goal turned off.');
  }

  private refreshOutline(text: string): void {
    const doc = this.active;
    if (!isMarkdownName(doc.name)) { this.outline = []; this.outlineKey = ''; this.renderOutline(); return; }
    // `revision` advances on every document change (typing, disk reload, undo), so it is the exact
    // key for "the text this outline was built from". A length component used to sit here as well,
    // which was the wrong signal: replacing one heading with another of the same length would have
    // been treated as unchanged if the revision did not move.
    const key = `${doc.id}:${doc.revision}`;
    if (key === this.outlineKey) return;
    this.outlineKey = key;
    this.outline = extractOutline(text, { underline: /\.txt$/iu.test(doc.name) }).headings;
    this.renderOutline();
  }

  private renderOutline(): void {
    const list = $('#outline-list');
    if (!list) return;
    list.replaceChildren();
    $('#outline-empty').hidden = this.outline.length > 0;
    const doc = this.active;
    const current = this.view ? headingAt(this.outline, doc.state.doc.lineAt(doc.state.selection.main.head).number - 1) : null;
    for (const heading of this.outline) {
      const item = el('li', `level-${heading.level}`);
      const button = el('button'); button.type = 'button';
      button.textContent = heading.text || '(untitled heading)';
      button.title = `Line ${heading.line + 1}`;
      if (current && current.line === heading.line) button.setAttribute('aria-current', 'true');
      button.addEventListener('click', () => this.goToLine(heading.line + 1));
      item.append(button);
      list.append(item);
    }
  }

  private renderNotesPanel(): void {
    const panel = $('#notes-panel');
    panel.hidden = !this.notesOpen;
    $('#notes-chip').setAttribute('aria-pressed', String(this.notesOpen));
    if (!this.notesOpen) return;
    for (const tab of ['outline', 'tags', 'links'] as const) {
      $(`#notes-tab-${tab}`).setAttribute('aria-selected', String(this.notesTab === tab));
      $(`#notes-view-${tab}`).hidden = this.notesTab !== tab;
    }
    $('#index-status').textContent = this.indexStatusText();
    $('#links-index-status').textContent = this.indexStatusText();
    // Only the visible tab is rebuilt; the other views refresh when they are selected.
    if (this.notesTab === 'tags') this.renderTags();
    if (this.notesTab === 'links') this.renderLinks();
  }

  private renderTags(): void {
    const doc = this.active;
    const tags = collectTags(doc.state.doc.toString());
    const list = $('#note-tags');
    list.replaceChildren();
    if (!tags.length) {
      const empty = el('li', 'notes-hint'); empty.textContent = 'No tags in this note yet.'; list.append(empty);
    }
    for (const tag of tags) {
      const item = el('li');
      const button = el('button'); button.type = 'button';
      button.append(document.createTextNode(`#${tag}`));
      button.title = `Show notes tagged #${tag}`;
      button.addEventListener('click', () => void this.showNotesWithTag(tag));
      item.append(button); list.append(item);
    }
    const all = this.noteIndex.tagIndex();
    const allList = $('#all-tags');
    allList.replaceChildren();
    $('#index-status').textContent = this.indexStatusText();
    $('#all-tags-heading').hidden = all.length === 0;
    for (const entry of all.slice(0, 40)) {
      const item = el('li');
      const button = el('button'); button.type = 'button';
      button.append(document.createTextNode(`#${entry.tag}`));
      const count = el('span', 'tag-count'); count.textContent = String(entry.count);
      button.append(count);
      button.title = entry.notes.slice(0, 8).map((note) => note.relative).join('\n');
      button.addEventListener('click', () => void this.showNotesWithTag(entry.tag));
      item.append(button); allList.append(item);
    }
  }

  private indexStatusText(): string {
    if (this.indexBusy) return 'Indexing folder notes…';
    if (this.indexUpdates.busy) return 'Updating saved notes… The index may be incomplete or out of date.';
    if (!this.indexEnabled) return 'Index cleared. Choose “Index this folder’s notes” to enable it again.';
    const updateProblems = [...this.indexUpdateFailures.values()];
    if (this.indexUpdateFailureOverflow) updateProblems.push('additional saved notes could not be updated');
    if (this.indexProblem || updateProblems.length) return `${this.noteIndex.size.toLocaleString()} notes indexed · incomplete or out of date: ${[this.indexProblem, ...updateProblems.slice(0, 8)].filter(Boolean).join('; ')} Refresh to retry.`;
    if (!this.noteIndex.size) return this.workbench.workspaceNames().length
      ? 'No folder notes indexed yet. Choose “Index this folder’s notes” to enable backlinks and the tag cloud.'
      : 'Open a folder first. The index reads only folders you chose, stays on this machine and can be cleared.';
    if (this.indexStale) return `${this.noteIndex.size.toLocaleString()} notes indexed · out of date — refresh pending.`;
    return `${this.noteIndex.size.toLocaleString()} notes indexed locally. External changes are not watched; refresh to check for them. Nothing is uploaded.`;
  }

  private renderLinks(): void {
    const doc = this.active;
    const text = doc.state.doc.toString();
    const links = extractWikiLinks(text);
    const outbound = $('#outbound-links'); outbound.replaceChildren();
    const candidates = this.noteIndex.candidates();
    if (!links.length) {
      const empty = el('li', 'notes-hint'); empty.textContent = 'No [[wiki links]] in this note yet.'; outbound.append(empty);
    }
    for (const link of links.slice(0, 60)) {
      const resolved = resolveWikiTarget(link.target, candidates);
      const item = el('li');
      const button = el('button'); button.type = 'button';
      if (resolved.status !== 'linked') button.classList.add(resolved.status === 'ambiguous' ? 'ambiguous' : 'broken');
      const label = el('span', 'link-target');
      label.textContent = link.alias || link.target || '(this note)';
      button.append(label);
      const line = el('span', 'link-line'); line.textContent = `L${link.line + 1}`;
      button.append(line);
      button.title = resolved.status === 'linked' ? `Open ${resolved.match!.relative ?? resolved.match!.name}`
        : resolved.status === 'ambiguous' ? `${resolved.matches} notes share this name; open one from Quick Open`
        : 'No note in the index matches this link yet';
      if (resolved.status === 'linked') button.addEventListener('click', () => {
        const match = resolved.match as (typeof candidates)[number];
        void this.openIndexedNote(match.name, match.relative ?? match.name, undefined, match.record.rootName);
      });
      item.append(button); outbound.append(item);
    }

    const backlinks = $('#backlink-list'); backlinks.replaceChildren();
    const target = isMarkdownName(doc.name) ? doc.name : null;
    const found = target ? this.noteIndex.backlinksTo(target) : { backlinks: [], ambiguous: [] };
    if (!this.noteIndex.size) {
      const empty = el('li', 'notes-hint'); empty.textContent = 'Index your folder to see which notes link here.'; backlinks.append(empty);
    } else if (!found.backlinks.length && !found.ambiguous.length) {
      const empty = el('li', 'notes-hint'); empty.textContent = 'No indexed note links here yet.'; backlinks.append(empty);
    }
    for (const entry of found.backlinks.slice(0, 60)) {
      const item = el('li');
      const button = el('button'); button.type = 'button';
      const label = el('span', 'link-target'); label.textContent = entry.record.relative;
      button.append(label);
      const line = el('span', 'link-line'); line.textContent = `L${entry.link.line + 1}`;
      button.append(line);
      button.addEventListener('click', () => { void this.openIndexedNote(entry.record.name, entry.record.relative, entry.link.line + 1, entry.record.rootName); });
      item.append(button); backlinks.append(item);
    }
    for (const entry of found.ambiguous.slice(0, 10)) {
      const item = el('li');
      const button = el('button', 'ambiguous'); button.type = 'button';
      const label = el('span', 'link-target'); label.textContent = `${entry.record.relative} (ambiguous link)`;
      button.append(label);
      button.title = 'More than one note shares this name, so Wrytrove does not pick one for you.';
      item.append(button); backlinks.append(item);
    }

    const orphans = $('#orphan-list'); orphans.replaceChildren();
    const orphanHeading = $('#orphan-heading');
    const orphanNotes = this.noteIndex.size ? this.noteIndex.orphans() : [];
    orphanHeading.hidden = orphanNotes.length === 0;
    for (const note of orphanNotes.slice(0, 40)) {
      const item = el('li');
      const button = el('button'); button.type = 'button';
      const label = el('span', 'link-target'); label.textContent = note.relative;
      button.append(label);
      button.addEventListener('click', () => { void this.openIndexedNote(note.name, note.relative, undefined, note.rootName); });
      item.append(button); orphans.append(item);
    }
  }

  private async showNotesWithTag(tag: string): Promise<void> {
    if (!this.noteIndex.size) { this.toast('Index a folder first to search notes by tag.'); return; }
    const notes = this.noteIndex.tagIndex().find((entry) => entry.tag === tag)?.notes ?? [];
    if (!notes.length) { this.toast(`No indexed note is tagged #${tag}.`); return; }
    if (notes.length === 1) { await this.openIndexedNote(notes[0].name, notes[0].relative, undefined, notes[0].rootName); return; }
    const list = notes.map((note) => `• ${note.relative}`).join('\n');
    const choice = await this.confirm(`${notes.length} notes tagged #${tag}`, `${list}\n\nOpen the first one?`, [
      { id: 'cancel', label: 'Close' }, { id: 'open', label: 'Open first note', style: 'primary' },
    ], 'TAG SEARCH');
    if (choice === 'open') await this.openIndexedNote(notes[0].name, notes[0].relative, undefined, notes[0].rootName);
  }

  private async openIndexedNote(name: string, relative: string, line?: number, rootName: string | null = null): Promise<void> {
    // `relative` already includes the extension, so it opens as-is.
    await this.openFolderNote(rootName, relative, '', line);
    void name;
  }

  /** Queue only committed saves. Read and verify the saved bytes before replacing an indexed record. */
  private enqueueSavedNote(ref: FileRef, digest: string): void {
    if (!this.indexEnabled || ref.kind === 'download' || !this.workbench.workspaceNames().length) return;
    const name = ref.kind === 'native' ? fileName(ref.path) : ref.handle.name;
    if (!INDEXABLE_EXTENSIONS.test(name)) return;
    if (!this.indexSnapshot || this.indexBusy || this.indexRefreshTimer) { this.invalidateNoteIndex(); return; }
    const key = ref.kind === 'browser' ? ref.handle : /^(?:[a-z]:[\\/]|\\\\)/iu.test(ref.path) ? ref.path.replace(/\\/gu, '/').toLowerCase() : ref.path;
    if (!this.indexUpdates.enqueue(key, { ref, digest })) this.invalidateNoteIndex();
  }

  private async updateSavedNote(ref: FileRef, digest: string, current: () => boolean): Promise<void> {
    let targets: SavedNoteTarget[] = [];
    try {
      targets = await resolveSavedNote(this.workbench.indexRoots(), ref);
      if (!current()) return;
      if (!targets.length) return;
      if (targets.some(({ rootName, file }) => !this.noteIndex.has(rootName, file.relative))) {
        this.invalidateNoteIndex(); return;
      }
      const opened = await readWorkspaceFile(targets[0].file, MAX_INDEX_FILE_BYTES);
      if (!current()) return;
      const actual = await sha256(opened.bytes);
      if (!current()) return;
      if (actual !== digest) throw new Error('File changed again after the save.');
      const text = decodeFile(opened.bytes).text;
      // Build all records before committing, so parser errors cannot partially replace the snapshot.
      const parsed = new NoteIndex();
      for (const { rootName, file } of targets) parsed.set({ rootName, name: file.name, relative: file.relative }, text);
      if (!current()) return;
      this.noteIndex.mergeFrom(parsed);
      for (const { rootName, file } of targets) this.indexUpdateFailures.delete(JSON.stringify([rootName, file.relative]));
    } catch (error) {
      if (!current()) return;
      if (!targets.length) { this.invalidateNoteIndex(); return; }
      for (const { rootName, file } of targets) {
        const key = JSON.stringify([rootName, file.relative]);
        if (!this.indexUpdateFailures.has(key) && this.indexUpdateFailures.size >= 100) { this.indexUpdateFailureOverflow = true; continue; }
        this.indexUpdateFailures.set(key, `${rootName}/${file.relative}: ${this.errorText(error)}`);
      }
    }
  }

  /** Mark the index stale; a refresh is scheduled only while the Notes panel is open. */
  private invalidateNoteIndex(): void {
    this.indexUpdates.cancel();
    this.indexToken++;
    this.indexStale = true;
    this.indexNeedsRefresh = true;
    this.indexController?.abort();
    this.indexController = null;
    this.renderNotesPanel();
    this.scheduleNoteIndexRefresh();
  }

  private scheduleNoteIndexRefresh(): void {
    window.clearTimeout(this.indexRefreshTimer);
    this.indexRefreshTimer = 0;
    if (!this.notesOpen || !this.indexEnabled || !this.workbench.workspaceNames().length) return;
    this.indexRefreshTimer = window.setTimeout(() => {
      this.indexRefreshTimer = 0;
      void this.buildNoteIndex();
    }, NOTE_INDEX_REFRESH_DELAY_MS);
  }

  private cancelNoteIndexRefresh(): void {
    this.indexToken++;
    window.clearTimeout(this.indexRefreshTimer);
    this.indexRefreshTimer = 0;
    this.indexController?.abort();
    this.indexController = null;
  }

  private async buildNoteIndex(force = false): Promise<void> {
    if (force) this.indexEnabled = true;
    if (force && this.indexBusy) { this.invalidateNoteIndex(); return; }
    if (!this.notesOpen || this.indexBusy || !this.indexEnabled) return;
    if (!force && this.indexSnapshot && !this.indexNeedsRefresh) return;
    this.indexUpdates.cancel();
    this.indexBusy = true;
    this.indexStale = true;
    this.indexNeedsRefresh = true;
    const controller = new AbortController();
    this.indexController = controller;
    const token = ++this.indexToken;
    let failure: string | null = null;
    this.renderNotesPanel();
    try {
      const scan = await this.workbench.indexableFiles(controller.signal);
      if (controller.signal.aborted || token !== this.indexToken || !this.notesOpen) return;
      const next = new NoteIndex();
      for (const file of scan.files) {
        try { next.set({ name: file.name, relative: file.relative, rootName: file.rootName }, file.text); }
        catch (error) {
          scan.skipped++;
          if (scan.issues.length < 8) scan.issues.push(`${file.rootName}/${file.relative}: ${this.errorText(error)}`);
        }
      }
      const incomplete = scan.truncated || scan.skipped > 0 || scan.issues.length > 0;
      // A partial snapshot cannot prove old records were deleted. Preserve them until a complete scan.
      if (incomplete) {
        const omitted = this.noteIndex.mergeFrom(next);
        if (omitted) {
          scan.skipped += omitted;
          if (scan.issues.length < 8) scan.issues.push('record limit reached while retaining previous notes');
        }
      } else this.noteIndex = next;
      for (const record of next.all()) this.indexUpdateFailures.delete(JSON.stringify([record.rootName, record.relative]));
      this.indexSnapshot = true;
      this.indexNeedsRefresh = false;
      if (!incomplete) { this.indexUpdateFailures.clear(); this.indexUpdateFailureOverflow = false; }
      this.indexStale = incomplete;
      this.indexProblem = incomplete ? [scan.truncated ? 'scan limit reached' : '', scan.skipped ? `${scan.skipped} items skipped` : '', ...scan.issues].filter(Boolean).join('; ') : null;
    } catch (error) {
      if (controller.signal.aborted || token !== this.indexToken || !this.notesOpen) return;
      this.indexStale = true;
      this.indexProblem = `Could not index folder notes: ${this.errorText(error)}`;
      failure = this.indexProblem;
    } finally {
      if (this.indexController === controller) this.indexController = null;
      this.indexBusy = false;
      if (this.notesOpen) {
        this.renderTags();
        this.renderLinks();
        $('#index-status').textContent = failure ?? this.indexStatusText();
        $('#links-index-status').textContent = failure ?? this.indexStatusText();
        // A save or panel action invalidated this scan while it was running; coalesce into one more pass.
        if (token !== this.indexToken) this.scheduleNoteIndexRefresh();
      }
    }
  }

  /* Focus, typewriter and zen ------------------------------------------------------------- */

  private applyFocusModes(announce = false): void {
    const focus = this.settings.focus;
    const active = isAnyFocusActive(focus);
    document.documentElement.classList.remove(...FOCUS_CLASSES);
    for (const name of focusClassList(focus)) document.documentElement.classList.add(name);
    const chip = $('#focus-chip');
    chip.hidden = !active;
    chip.setAttribute('aria-pressed', String(active));
    chip.setAttribute('aria-label', active ? `${focusLabel(focus)} mode on. Turn off focus modes` : 'Focus modes off');
    $('#focus-text').textContent = focusLabel(focus);
    $('#setting-focus').setAttribute('aria-checked', String(focus.focus));
    $('#setting-typewriter').setAttribute('aria-checked', String(focus.typewriter));
    $('#setting-focus-scope').textContent = `Scope: ${focus.scope}`;
    if (this.view) applyFocus(this.view, focus);
    this.scheduleTypewriterScroll();
    if (announce) $('#focus-status').textContent = formatLiveAnnouncement('info', focusAnnouncement(focus)).message;
  }

  private toggleFocus(part: keyof FocusSettings): void {
    if (part === 'scope') return;
    this.settings.focus = { ...this.settings.focus, [part]: !this.settings.focus[part] };
    this.persistSettings();
    this.applyFocusModes(true);
    this.toast(focusLabel(this.settings.focus));
  }

  /** Keep the caret near the vertical centre when typewriter mode is on. */
  private scheduleTypewriterScroll(): void {
    if (!this.settings.focus.typewriter || !this.view) return;
    window.cancelAnimationFrame(this.typewriterRaf);
    this.typewriterRaf = window.requestAnimationFrame(() => {
      const view = this.view;
      if (!view) return;
      const head = view.state.selection.main.head;
      const scroller = view.scrollDOM;
      const block = view.lineBlockAt(head);
      const scrollerRect = scroller.getBoundingClientRect();
      const docTopOffset = view.documentTop - (scrollerRect.top + scroller.clientTop) + scroller.scrollTop;
      const desired = computeTypewriterScrollTop({
        blockTop: block.top,
        blockHeight: block.height,
        docTopOffset,
        clientHeight: scroller.clientHeight,
        scrollHeight: scroller.scrollHeight,
        currentScrollTop: scroller.scrollTop,
      });
      if (desired !== null) scroller.scrollTop = desired;
    });
  }

  /* Minimap -------------------------------------------------------------------------------- */

  private drawMinimap(): void {
    const holder = $('#minimap');
    const canvas = this.minimapCanvas ?? ($('#minimap-canvas') as HTMLCanvasElement);
    this.minimapCanvas = canvas;
    if (!this.view || !this.active || !minimapAvailable(this.active.state.doc.length, this.settings.minimap)) {
      holder.hidden = true;
      return;
    }
    holder.hidden = false;
    const context = canvas.getContext('2d');
    if (!context) return;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const height = Math.max(200, holder.clientHeight);
    canvas.width = Math.floor(holder.clientWidth * ratio);
    canvas.height = Math.floor(height * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, holder.clientWidth, height);
    const color = getComputedStyle(document.documentElement).getPropertyValue('--dim').trim() || '#888';
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-strong').trim() || '#aaa';
    const barCount = Math.min(240, Math.max(40, Math.floor(height / 3)));
    const cacheKey = `${this.active.id}:${this.active.revision}:${barCount}`;
    let bars: MinimapBar[];
    if (this.minimapCache?.key === cacheKey) {
      bars = this.minimapCache.bars;
    } else {
      bars = buildMinimapBars(this.active.state.doc.toString(), barCount);
      this.minimapCache = { key: cacheKey, bars };
    }
    const barHeight = Math.max(1, height / Math.max(1, bars.length) - 1);
    context.fillStyle = color;
    context.globalAlpha = 0.55;
    for (const bar of bars) {
      if (bar.width <= 0) continue;
      context.fillRect(2, bar.y * height, Math.max(1, (holder.clientWidth - 4) * bar.width), barHeight);
    }
    context.globalAlpha = 1;
    // Viewport marker, so the map answers "where am I" as well as "what is where". It has to track
    // the *scroll position*, not the caret: scrolling away from the caret used to leave the marker
    // pinned to the caret's line, which then claimed you were somewhere you were not.
    const lines = this.active.state.doc.lines;
    const ranges = this.view.visibleRanges;
    const firstRange = ranges[0];
    const lastRange = ranges[ranges.length - 1];
    const caretLine = this.active.state.doc.lineAt(this.active.state.selection.main.head).number;
    const firstLine = firstRange ? this.active.state.doc.lineAt(firstRange.from).number : caretLine;
    const lastLine = lastRange ? this.active.state.doc.lineAt(lastRange.to).number : firstLine;
    const marker = ranges.length
      ? viewportMarker(lines, firstLine, lastLine)
      : { top: (Math.max(1, Math.min(lines, caretLine)) - 1) / Math.max(1, lines), height: viewportFraction(lines, Math.max(1, Math.floor(this.view.scrollDOM.clientHeight / Math.max(14, this.settings.fontSize)))) };
    const top = marker.top * height;
    context.strokeStyle = accent;
    context.lineWidth = 1;
    context.strokeRect(1.5, top + 0.5, holder.clientWidth - 3, Math.max(8, marker.height * height));
  }

  private openGoalDialog(): void {
    $<HTMLInputElement>('#goal-input').value = String(this.goalTracker.target || 500);
    $('#goal-status').textContent = this.goalTracker.enabled
      ? `${this.goalTracker.words.toLocaleString()} words written today. Set 0 to turn the goal off.`
      : 'No goal set. A common starting point is 500 words a day.';
    this.showDialog('goal-dialog');
    $<HTMLInputElement>('#goal-input').focus();
  }

  private bindMinimap(): void {
    const holder = $('#minimap');
    holder.addEventListener('click', (event) => {
      if (!this.view) return;
      const rect = holder.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
      const lines = this.view.state.doc.lines;
      this.goToLine(Math.max(1, Math.round(fraction * lines)));
    });
    this.view.scrollDOM.addEventListener('scroll', () => {
      if (this.settings.minimap) this.drawMinimap();
    }, { passive: true });
  }

  /* Markdown editing commands -------------------------------------------------------------- */

  private applyTextEdit(edit: TextEdit | null, view: EditorView = this.view): void {
    if (!edit) { this.toast('That command does not apply here.'); return; }
    view.dispatch({
      changes: { from: edit.from, to: edit.to, insert: edit.insert },
      selection: { anchor: edit.selection.from, head: edit.selection.to },
      scrollIntoView: true,
      userEvent: 'input.format',
    });
    view.focus();
  }

  private runFormat(action: string, pane: EditorPane = this.focusedPane()): void {
    const view = this.commandView(pane);
    if (!view) return;
    const text = view.state.doc.toString();
    const span = { from: view.state.selection.main.from, to: view.state.selection.main.to };
    const apply = (edit: TextEdit | null): void => this.applyTextEdit(edit, view);
    switch (action) {
      case 'bold': apply(toggleBold(text, span)); return;
      case 'italic': apply(toggleItalic(text, span)); return;
      case 'code': apply(toggleInlineCode(text, span)); return;
      case 'strike': apply(toggleStrikethrough(text, span)); return;
      case 'link': apply(wrapLink(text, span)); return;
      case 'quote': apply(toggleQuote(text, span)); return;
      case 'bullets': apply(toggleBulletList(text, span)); return;
      case 'numbers': apply(toggleNumberedList(text, span)); return;
      case 'tasks': apply(toggleTaskList(text, span)); return;
      case 'code-block': apply(wrapCodeBlock(text, span)); return;
      case 'smart-typography': {
        const selected = text.slice(span.from, span.to);
        if (!selected) { this.toast('Select text to convert its quotes and dashes.'); return; }
        const converted = applySmartTypography(selected);
        if (converted === selected) { this.toast('Nothing to convert in the selection.'); return; }
        apply({ from: span.from, to: span.to, insert: converted, selection: span });
        return;
      }
      case 'heading': apply(toggleHeading(text, span)); return;
      default:
        if (action.startsWith('heading-')) apply(toggleHeading(text, span, Number(action.slice(-1))));
        else if (action.startsWith('line-')) apply(applyLineOperation(text, span, action.slice(5) as LineOperation));
    }
  }

  /* Notes: capture, daily notes, templates ------------------------------------------------- */

  private async openFolderNote(rootName: string | null, relative: string, template: string, line?: number): Promise<boolean> {
    if (!this.workbench.workspaceNames().length) {
      this.toast('Open a folder first — folder notes live inside the folder you chose.');
      return false;
    }
    try {
      // The workbench owns file creation so a template is written through one bounded path.
      const result = await this.workbench.ensureFolderNote(rootName, relative, template);
      if (result.nativeMetadata) this.reportNativeSaveMetadata(result.file.name, result.nativeMetadata);
      const doc = await this.openWorkspaceFile(result.file);
      if (!doc) return false;
      if (line) this.goToLine(line);
      if (!result.created) this.toast(`${relative} is already in your folder — opened it instead of overwriting.`);
      return true;
    } catch (error) { this.toast(`Could not open ${relative}: ${this.errorText(error)}`); return false; }
    finally { this.invalidateNoteIndex(); }
  }

  private async appendToFolderNote(rootName: string | null, relative: string, text: string, header = ''): Promise<void> {
    if (!this.workbench.workspaceNames().length) throw new Error('Open a folder first — capture writes into it.');
    let result: Awaited<ReturnType<Workbench['appendToNote']>>;
    try {
      result = await this.workbench.appendToNote(rootName, relative, text, header);
      if (result.nativeMetadata) this.reportNativeSaveMetadata(result.file.name, result.nativeMetadata);
    } catch (error) {
      const message = `Capture could not be confirmed. Check ${relative} on disk before retrying: ${this.errorText(error)}`;
      this.toast(message);
      throw new Error(message);
    } finally { this.invalidateNoteIndex(); }

    // The append has committed. Never replace an open editor buffer here: it may
    // already contain edits, or have changed while the append was in flight. Keep
    // its old hash/identity so a later save checks for the capture on disk.
    const saved = result.created ? `Captured to a new ${relative}.` : `Captured to ${relative}.`;
    try {
      const ref: FileRef = result.file.kind === 'native'
        ? { kind: 'native', path: result.file.path }
        : { kind: 'browser', handle: result.file.handle };
      let open: Doc | undefined;
      for (const doc of this.docs) {
        if (await this.sameRef(doc.ref, ref) && this.docs.includes(doc)) { open = doc; break; }
      }
      if (open) {
        if (open.ref?.kind === 'native') { this.diskChecks.set(open.id, 'changed'); this.renderDiskChange(); }
        this.toast(`${saved} The open tab was not updated; its edits are safe. Review the disk version before saving.`);
      } else {
        const file = await readWorkspaceFile(result.file);
        await this.addOpened(file);
        this.toast(saved);
      }
    } catch {
      // A lookup or UI failure after the write is not a failed capture. In
      // particular, do not leave the dialog open inviting an accidental retry.
      this.toast(`${saved} Could not open or update the note view; check it on disk before retrying.`);
    }
  }

  private sameRefPath(doc: Doc, file: WorkspaceFile): boolean {
    if (!doc.ref || doc.ref.kind !== file.kind) return false;
    if (doc.ref.kind === 'native' && file.kind === 'native') return doc.ref.path.toLowerCase() === file.path.toLowerCase();
    if (doc.ref.kind === 'browser' && file.kind === 'browser') return doc.ref.handle === file.handle;
    return false;
  }

  private capturePath(): string {
    const raw = this.settings.capturePath.trim();
    const candidate = /\.md$/iu.test(raw) ? raw : `${raw}.md`;
    return raw && isSafeRelativePath(candidate) ? candidate : DEFAULT_CAPTURE_SUFFIX;
  }

  private openCapture(): void {
    if (this.captureInFlight) return;
    if (!this.workbench.workspaceNames().length) { this.toast('Open a folder first — quick capture writes into it.'); return; }
    $('#capture-target-name').textContent = this.capturePath();
    $<HTMLTextAreaElement>('#capture-text').value = '';
    $<HTMLInputElement>('#capture-task').checked = false;
    $('#capture-status').textContent = '';
    this.showDialog('capture-dialog');
    $<HTMLTextAreaElement>('#capture-text').focus();
  }

  private async submitCapture(): Promise<void> {
    // The disabled button is a UI affordance; this guard also covers Ctrl+Enter,
    // synthetic clicks and any second caller while the filesystem operation is pending.
    if (this.captureInFlight) return;
    const text = $<HTMLTextAreaElement>('#capture-text').value.trim();
    if (!text) { $('#capture-status').textContent = 'Write something first — an empty capture is not appended.'; return; }
    if (text.length > MAX_CAPTURE_CHARS) { $('#capture-status').textContent = `Captures are limited to ${MAX_CAPTURE_CHARS.toLocaleString()} characters.`; return; }
    const asTasks = $<HTMLInputElement>('#capture-task').checked;
    const now = new Date();
    const body = text.split('\n').map((line) => asTasks && line.trim() && !/^\s*[-*+]\s/u.test(line) ? `- [ ] ${line.trim()}` : line).join('\n');
    const header = DEFAULT_CAPTURE_SNIPPET.replace(/\{\{\s*time\s*\}\}/giu, isoTime(now)).replace(/\n$/u, '');
    const button = $<HTMLButtonElement>('#capture-submit');
    this.captureInFlight = true;
    button.disabled = true;
    $('#capture-status').textContent = 'Appending…';
    try {
      await this.appendToFolderNote(null, this.capturePath(), body, header);
      $<HTMLDialogElement>('#capture-dialog').close();
    } catch (error) { $('#capture-status').textContent = this.errorText(error); }
    finally {
      this.captureInFlight = false;
      button.disabled = false;
    }
  }

  private openDailyNote(): void {
    if (!this.workbench.workspaceNames().length) { this.toast('Open a folder first — today’s note is written into it.'); return; }
    try {
      const now = new Date();
      const relative = `${dailyNotePath(this.settings.daily.format, now, this.settings.daily.folder)}.md`;
      const title = humanDate(now);
      const template = this.settings.daily.template || DEFAULT_DAILY_TEMPLATE;
      void this.openFolderNote(null, relative, expandDailyTemplate(template, now, title));
    } catch (error) { this.toast(`Could not prepare today’s note: ${this.errorText(error)}`); }
  }

  private openTemplateDialog(kind: 'daily' | 'template'): void {
    if (!this.workbench.workspaceNames().length) { this.toast('Open a folder first — new notes are written into it.'); return; }
    this.noteDialogKind = kind;
    const now = new Date();
    $('#note-dialog-eyebrow').textContent = kind === 'daily' ? "TODAY'S NOTE" : 'NEW NOTE FROM TEMPLATE';
    $('#note-dialog-title').textContent = kind === 'daily' ? "Today's note" : 'Create a note';
    $('#note-dialog-intro').textContent = kind === 'daily'
      ? 'Creates today’s dated note in your folder using the template below. An existing note with that name is opened, never overwritten.'
      : 'Creates a note from the template below inside your chosen folder. An existing file is opened, never overwritten.';
    $<HTMLInputElement>('#note-name').value = kind === 'daily' ? dailyNotePath(this.settings.daily.format, now, '') : '';
    $<HTMLInputElement>('#note-folder').value = this.settings.daily.folder;
    $<HTMLTextAreaElement>('#note-template').value = this.settings.daily.template;
    $('#note-create').textContent = 'Create and open';
    $('#note-dialog-status').textContent = '';
    this.showDialog('note-dialog');
    $<HTMLInputElement>(kind === 'daily' ? '#note-template' : '#note-name').focus();
  }

  private async submitNoteDialog(): Promise<void> {
    // Match the capture guard: disabling the button must not be the only protection
    // against two creates racing through the read/create/write sequence.
    if (this.noteSubmitInFlight) return;
    const name = $<HTMLInputElement>('#note-name').value.trim();
    const folder = $<HTMLInputElement>('#note-folder').value.trim();
    const template = $<HTMLInputElement>('#note-use-template').checked ? $<HTMLTextAreaElement>('#note-template').value : '';
    if (!name) { $('#note-dialog-status').textContent = 'Give the note a name.'; return; }
    if (/[\\/]/u.test(name) || /[<>:"|?*\u0000-\u001f]/u.test(name)) { $('#note-dialog-status').textContent = 'Use one file name without slashes or special characters.'; return; }
    if (folder && !isSafeRelativePath(folder)) { $('#note-dialog-status').textContent = 'The folder path is not valid.'; return; }
    const relative = `${folder ? `${folder.replace(/^[\\/]+|[\\/]+$/gu, '')}/` : ''}${name.endsWith('.md') ? name : `${name}.md`}`;
    const now = new Date();
    const body = template ? expandDailyTemplate(template, now, name.replace(/\.md$/iu, '')) : '';
    this.noteSubmitInFlight = true;
    $<HTMLButtonElement>('#note-create').disabled = true;
    $('#note-dialog-status').textContent = 'Creating…';
    try {
      const opened = await this.openFolderNote(null, relative, body);
      if (!opened) { $('#note-dialog-status').textContent = 'The note was not created. Review the error message and try again.'; return; }
      this.settings.daily.template = $<HTMLTextAreaElement>('#note-template').value.slice(0, 50_000);
      if (this.noteDialogKind === 'daily') this.settings.daily.folder = folder;
      this.persistSettings();
      $<HTMLDialogElement>('#note-dialog').close();
    } catch (error) { $('#note-dialog-status').textContent = this.errorText(error); }
    finally {
      this.noteSubmitInFlight = false;
      $<HTMLButtonElement>('#note-create').disabled = false;
    }
  }

  private showTabOutline(): void {
    const text = this.active.state.doc.toString();
    const headings = extractOutline(text, { underline: /\.txt$/iu.test(this.active.name) }).headings;
    const input = $<HTMLInputElement>('#outline-input');
    input.value = '';
    const render = () => {
      const results = $('#outline-results');
      results.replaceChildren();
      const matched = rankHeadings(headings, input.value, 60);
      if (!matched.length) {
        const empty = el('p', 'notes-hint');
        empty.textContent = headings.length ? 'No heading matches that filter.' : 'This note has no headings yet. Start a line with # or use Ctrl+Shift+1.';
        results.append(empty);
        return;
      }
      for (const heading of matched) {
        const button = el('button'); button.type = 'button'; button.setAttribute('role', 'option');
        button.textContent = `${'·'.repeat(Math.max(0, heading.level - 1))}${'·'.repeat(heading.level > 1 ? 1 : 0)}${heading.text}`;
        button.title = `Line ${heading.line + 1}`;
        button.addEventListener('click', () => { $<HTMLDialogElement>('#outline-dialog').close(); this.goToLine(heading.line + 1); });
        results.append(button);
      }
    };
    render();
    input.oninput = render;
    input.onkeydown = (event) => {
      if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); document.querySelector<HTMLButtonElement>('#outline-results button')?.click(); }
    };
    $('#outline-status').textContent = headings.length
      ? `${headings.length} heading${headings.length === 1 ? '' : 's'} in this note.`
      : 'No headings found.';
    this.showDialog('outline-dialog');
    input.focus();
  }

  private toggleNotesPanel(): void {
    this.notesOpen = !this.notesOpen;
    if (!this.notesOpen) this.cancelNoteIndexRefresh();
    this.renderNotesPanel();
    this.view?.requestMeasure();
    if (this.notesOpen) void this.buildNoteIndex();
  }

  private selectNotesTab(tab: 'outline' | 'tags' | 'links'): void {
    this.notesTab = tab;
    this.renderNotesPanel();
    this.view?.requestMeasure();
    if (tab !== 'outline') void this.buildNoteIndex();
  }

  /* Zoom ----------------------------------------------------------------------------------- */

  private zoom(delta: number | 'reset'): void {
    const next = delta === 'reset' ? 14 : Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, this.settings.fontSize + delta));
    if (next === this.settings.fontSize) return;
    this.settings.fontSize = next;
    this.persistSettings();
    this.toast(`Editor text ${next}px`);
  }

  private updateStatus(): void {
    if (!this.view || !this.active) return;
    const doc = this.active;
    const position = doc.state.selection.main.head;
    const line = doc.state.doc.lineAt(position);
    $('#position').textContent = `Ln ${line.number}, Col ${position - line.from + 1}`;
    $('#status-language').textContent = languageLabel(doc.name, doc.override);
    $<HTMLSelectElement>('#encoding').value = doc.encoding;
    $<HTMLSelectElement>('#line-ending').value = doc.lineEnding;
    $<HTMLSelectElement>('#tab-size').value = String(this.settings.tabSize);
    const language = $<HTMLSelectElement>('#language');
    language.options[0].textContent = `Auto · ${languageLabel(doc.name, null)}`;
    language.value = doc.override || '__auto__';
  }

  private renderRecoveryStatus(): void {
    const status = $('#recovery-status');
    const encrypted = desktop && this.settings.recoveryEncryption;
    const label = this.settingsReadFailed ? 'Recovery paused — settings unavailable'
      : this.recoveryBlocked ? 'Recovery paused — save your work'
      : this.recoveryCleanupFailed && !this.settings.recovery ? 'Recovery off — old copy not removed'
      : (this.recoveryFailed || (encrypted && !this.journalKeyRing && !!this.journalKeyError)) && this.settings.recovery ? 'Recovery unavailable — save your work'
      : this.settings.recovery ? (encrypted ? 'Encrypted recovery on (DPAPI key)' : 'Local session recovery on') : 'Session recovery off';
    status.replaceChildren(el('span', 'status-dot'), document.createTextNode(' '), el('span'));
    status.lastElementChild!.textContent = label;
    status.title = !this.settings.recovery
      ? 'Save important work to files. Recovery copies are not backups.'
      : encrypted
        ? 'Recovery drafts are sealed locally with AES-256-GCM using a Windows DPAPI key. They are not backups.'
        : 'Recovery copies are stored locally, unencrypted. They are not backups.';
  }

  private renderStorageWarning(): void {
    const messages: string[] = [];
    if (this.settingsReadFailed) messages.push('Settings could not be read. AI is off and recovery is paused; any existing recovery copy is untouched. Save your files and restart after fixing storage.');
    else if (this.settingsSaveFailed) messages.push('Settings could not be saved. Changes, including recovery preferences, may revert after restarting. AI always starts off.');
    if (this.recoveryBlocked) messages.push(this.partialRecovery ? 'The latest recovery attempt stored tab metadata only; unsaved text was not saved. Any restored complete snapshot may be older. Recovery is paused to preserve the stored copies; save your work to files.' : 'The previous recovery session could not be read. Its stored copy has not been overwritten. Save your current work and restart after fixing storage.');
    else if (this.recoveryFailed && this.settings.recovery) messages.push(this.recoveryQuotaExceeded ? `A recovery copy could not be saved because storage is full. ${this.recoveryMetadataSaved ? 'Only tab metadata was stored; it cannot restore unsaved text. ' : ''}The previous complete copy was left untouched. Save your work to a file.` : 'A recovery copy could not be saved. Save your work to a file.');
    if (this.recoveryCleanupFailed && !this.settings.recovery) messages.push('Recovery is off, but an old recovery copy could not be removed and may still contain text.');
    if (this.recentClearFailed) messages.push('Recent file paths could not be cleared from local storage and may still be present after restart.');
    const warning = $('#storage-warning');
    $('#storage-warning-text').textContent = messages.join(' ');
    warning.hidden = messages.length === 0;
    const inSettings = $('#settings-storage-message');
    inSettings.textContent = messages.join(' ');
    inSettings.hidden = messages.length === 0;
    $<HTMLButtonElement>('#setting-recovery').disabled = this.settingsReadFailed || this.recoveryOperationBusy || (!this.settings.recovery && this.recoveryCleanupFailed);
    const retry = $<HTMLButtonElement>('#retry-recovery-cleanup');
    retry.hidden = !this.recoveryCleanupFailed || this.settings.recovery || this.settingsReadFailed;
    retry.disabled = this.recoveryOperationBusy;
  }

  // The banner and both actions must refer to the same tab, including after a close attempt.
  private reviewTarget(): string | undefined {
    if (this.pendingReview.has(this.activeId)) return this.activeId;
    return [...this.pendingReview.keys()].find((id) => this.docs.some((doc) => doc.id === id));
  }

  private renderDraftReview(): void {
    const banner = $('#draft-review');
    const id = this.reviewTarget();
    const held = id && this.pendingReview.get(id);
    banner.hidden = !held;
    if (!held) return;
    const { relation } = held;
    const doc = this.docs.find((item) => item.id === id);
    if (!doc) return;
    const plan = planRecoveryReview(relation);
    $('#draft-review-message').textContent = `${plan.title}: “${doc.name}”. ${plan.message}`;
  }

  /** Opens the held draft as a new unsaved tab. The original tab keeps the file version. */
  private async compareDraft(id: string): Promise<void> {
    const held = this.pendingReview.get(id);
    const doc = this.docs.find((item) => item.id === id);
    if (!held || !doc) return;
    // The copy's saved baseline is the file version the original tab shows. An empty held draft
    // against an empty baseline would read as "clean", skip journaling entirely, and then lose
    // its tab (and the held entry) in the crash window before the snapshot lands.
    const copy = this.makeDoc(`${doc.name} (draft)`, held.draft.text, {
      encoding: held.draft.encoding, lineEnding: held.draft.lineEnding, cursor: held.draft.cursor, savedText: doc.savedDoc.toString(),
    });
    this.docs.push(copy);
    // Journal the copy first, while the original draft is still held, so no crash window loses the text.
    // Success is judged on the copy itself: an unrelated tab failing this flush must not make the
    // user retry (and risk a duplicate) when the copy is already durably journaled.
    await this.recovery.enqueue(() => this.writeJournal());
    const copyJournaled = !this.dirty(copy)
      || copy.journalKey === journalKeyOf(copy.state.doc.toString(), copy.encoding, copy.lineEnding);
    if (!copyJournaled) {
      const idx = this.docs.indexOf(copy);
      if (idx >= 0) this.docs.splice(idx, 1);
      this.toast('Could not save the draft copy. The recovered draft is still kept; try again.');
      this.renderAll();
      return;
    }
    this.pendingReview.delete(id);
    await deleteDraftsFor(id);
    this.recovery.journaledIds.delete(id);
    doc.journalKey = null;
    doc.journalCursor = null;
    this.switchDoc(copy.id);
    await this.flushRecovery();
    this.renderAll();
    this.toast(`Opened the recovered draft as “${copy.name}”.`);
  }

  /** Keeps the file version and discards the held draft, after an explicit confirmation. */
  private async keepFileVersion(id: string): Promise<void> {
    const doc = this.docs.find((item) => item.id === id);
    const held = this.pendingReview.get(id);
    if (!held || !doc) return;
    const choice = await this.confirm('Keep the file version?', `The recovered draft for “${doc.name}” will be discarded. The file on disk is not changed.`, [
      { id: 'cancel', label: 'Cancel' }, { id: 'discard', label: 'Discard draft', style: 'danger' },
    ]);
    if (choice !== 'discard') return;
    const heldSequence = held.draft.sequence;
    this.pendingReview.delete(id);
    this.recovery.journaledIds.delete(id);
    doc.journalKey = null;
    doc.journalCursor = null;
    // Flush first: live edits are committed under the tab's own id and the snapshot lands before
    // the held entry is removed, so no crash window can leave live edits with no journal copy.
    // If the process dies in between, the held entry is simply an older timeline entry under a
    // newer main draft — and discarding it was the user's explicit choice anyway.
    await this.flushRecovery();
    await deleteDraftAt(id, heldSequence).catch(() => undefined);
    this.renderAll();
  }

  private renderAll(): void {
    if (!this.view) return;
    this.renderFiles(); this.renderDiskChange(); this.renderDraftReview(); this.updateStatus(); this.renderRecoveryStatus(); this.renderStorageWarning(); this.renderAiStatus(); this.updateMarkdownPreview();
    if (this.splitOpen) this.syncSplitViewToDoc();
    this.refreshStats();
  }

  private updateMarkdownPreview(): void {
    if (!this.markdownPreview.isOpen() || !this.activeId) return;
    const doc = this.active;
    this.markdownPreview.update(`${doc.id}:${doc.revision}`, doc.state.doc.length, () => doc.state.doc.toString());
  }

  private toggleMarkdownPreview(): void {
    const open = !this.markdownPreview.isOpen();
    this.markdownPreview.setOpen(open);
    this.updateMarkdownPreview();
    this.view.requestMeasure();
    // Closing the panel has to hand the caret back. The preview is not focusable, so without this
    // the document ends up with nothing focused and the next keystroke — typed, pasted or
    // dictated — goes nowhere until the editor is clicked again.
    if (!open) this.view.focus();
  }

  // ── Dictation ─────────────────────────────────────────────────────────────────────────────────
  // The microphone is opened only by an explicit click on the mic button, and consent is
  // deliberately session-only: loadSettings never returns dictation.enabled === true, so a launch
  // cannot start recording on its own.

  /**
   * The toolbar mic button. Pressing it while already listening stops, so a single control both
   * starts and ends a session; the status is the only thing that changes.
   */
  private toggleDictation(): void {
    if (this.dictation?.getStatus() === 'listening' || this.dictation?.getStatus() === 'starting') {
      this.stopDictation();
      return;
    }
    this.startDictation();
  }

  private startDictation(): void {
    const settings = this.settings.dictation;
    if (!settings.enabled) {
      this.announceDictation('Dictation is off. Turn it on in Settings first.');
      return;
    }
    // Text lands where the caret is, so an unfocused editor would swallow it silently.
    if (!this.view) { this.announceDictation('No document is open to dictate into.'); return; }
    this.view.focus();
    this.dictationDocId = this.activeId;
    this.dictatedAnchor = this.view.state.selection.main.head;
    this.dictatedLength = 0;
    const endpoint = speechEndpoint(settings.endpoint);
    this.dictation = new DictationEngine(
      {
        onStatus: (status) => this.renderDictationStatus(status),
        onError: (message) => this.announceDictation(message),
        onText: (text) => this.insertDictatedText(text),
      },
      defaultDictationDependencies(endpoint, settings.language),
    );
    void this.dictation.start(settings.chunkMs);
  }

  private stopDictation(): void {
    this.dictation?.stop();
    this.dictationDocId = '';
    this.dictatedAnchor = 0;
    this.dictatedLength = 0;
    this.renderDictationStatus('off');
  }

  private remapDictatedRange(update: ViewUpdate): void {
    if (this.dictationDocId !== this.activeId) return;
    const next = remapDictatedSpan(
      this.dictatedAnchor,
      this.dictatedLength,
      (pos, assoc) => update.changes.mapPos(pos, assoc),
    );
    this.dictatedAnchor = next.anchor;
    this.dictatedLength = next.length;
  }

  /**
   * Recognised text is applied to the run owned by this dictation session (anchored where
   * dictation started or remapped across user edits). One transaction per chunk means a single
   * undo removes a whole phrase rather than one character at a time.
   */
  private insertDictatedText(text: string): void {
    if (!this.view || (this.dictation?.getStatus() !== 'listening' && this.dictation?.getStatus() !== 'starting')) return;
    if (this.dictationDocId !== this.activeId) {
      this.dictationDocId = this.activeId;
      this.dictatedAnchor = this.view.state.selection.main.head;
      this.dictatedLength = 0;
    }
    const docLen = this.view.state.doc.length;
    const from = Math.max(0, Math.min(this.dictatedAnchor, docLen));
    const to = Math.max(from, Math.min(from + this.dictatedLength, docLen));
    const current = this.view.state.doc.sliceString(from, to);
    const merged = joinDictatedText(current, text);
    const head = this.view.state.selection.main.head;
    const caretInSpan = head >= from && head <= to;
    const transaction = this.view.state.update({
      changes: { from, to, insert: merged },
      ...(caretInSpan ? { selection: { anchor: from + merged.length } } : {}),
      userEvent: 'input.dictation',
    });
    this.applyingDictation = true;
    try { this.view.dispatch(transaction); }
    finally { this.applyingDictation = false; }
    this.dictatedAnchor = from;
    this.dictatedLength = merged.length;
    this.view.focus();
  }

  private announceDictation(message: string): void {
    this.toast(message);
    this.renderDictationStatus('error');
  }

  private renderDictationStatus(status?: DictationStatus): void {
    const current = status ?? this.dictation?.getStatus() ?? 'off';
    const button = $('#dictate-button');
    const chip = $('#dictation-chip');
    const chipText = $('#dictation-chip-text');
    const label = $('#dictation-status');
    const listening = current === 'listening' || current === 'starting';
    button.setAttribute('aria-pressed', String(listening));
    button.setAttribute('aria-label', listening ? 'Stop dictation' : 'Start dictation');
    button.title = listening ? 'Stop dictation (Ctrl+Shift+M)' : 'Dictate (Ctrl+Shift+M)';
    chip.hidden = !listening;
    chipText.textContent = current === 'starting' ? 'Starting…' : 'Listening';
    const state = this.settings.dictation.enabled ? 'On' : 'Off';
    label.textContent = listening ? (current === 'starting' ? 'Starting…' : 'Listening') : state;
    const help = $('#dictation-help');
    if (help) help.textContent = listening
      ? 'Speak now. Click the mic button again to stop.'
      : 'Pick a speech server, then press the mic button in the toolbar.';
  }

  private renderDictationSettings(): void {
    const server = $<HTMLSelectElement>('#setting-speech-server');
    if (server.options.length === 0) {
      for (const entry of LOCAL_SPEECH_ENDPOINTS) {
        const option = document.createElement('option');
        option.value = entry.id;
        option.textContent = entry.label;
        server.append(option);
      }
    }
    server.value = this.settings.dictation.endpoint;
    $<HTMLSelectElement>('#setting-dictation-chunk').value = String(this.settings.dictation.chunkMs);
    $<HTMLInputElement>('#setting-dictation-language').value = this.settings.dictation.language;
    $('#setting-dictation').setAttribute('aria-checked', String(this.settings.dictation.enabled));
    this.renderDictationStatus();
  }

  /** Turn dictation off, releasing the microphone, whenever a session ends. */
  private resetDictationConsent(): void {
    this.stopDictation();
    this.settings.dictation.enabled = false;
    this.renderDictationSettings();
  }

  private applyEditorPreferences(): void {
    if (!this.view) return;
    applyEditorExtensions(this.view, this.settings);
    if (this.splitView) applyEditorExtensions(this.splitView, this.settings);
    this.applyTypeface();
    this.applyFocusModes();
    this.drawMinimap();
  }

  private applyTypeface(): void {
    for (const selector of ['#editor', '#split-editor']) {
      const holder = document.querySelector<HTMLElement>(selector);
      if (!holder) continue;
      holder.classList.toggle('typeface-serif', this.settings.fontFamily === 'serif');
      holder.classList.toggle('typeface-sans', this.settings.fontFamily === 'sans');
    }
  }

  private applySettings(): void {
    document.documentElement.dataset.theme = this.settings.theme;
    document.documentElement.style.setProperty('--editor-font-size', `${this.settings.fontSize}px`);
    $('#sidebar').hidden = !this.settings.sidebar;
    $('#show-sidebar').hidden = this.settings.sidebar;
    $('#wrap-button').setAttribute('aria-pressed', String(this.settings.wrap));
    $('#setting-wrap').setAttribute('aria-checked', String(this.settings.wrap));
    $('#setting-recovery').setAttribute('aria-checked', String(this.settings.recovery));
    $('#setting-recovery-encryption').setAttribute('aria-checked', String(desktop && this.settings.recoveryEncryption));
    $('#setting-recent').setAttribute('aria-checked', String(this.settings.rememberRecent));
    $<HTMLButtonElement>('#setting-recovery').disabled = this.settingsReadFailed || this.recoveryOperationBusy || (!this.settings.recovery && this.recoveryCleanupFailed);
    $<HTMLButtonElement>('#setting-recovery-encryption').disabled = !desktop || this.settingsReadFailed || this.recoveryOperationBusy;
    $('#setting-recovery-encryption-note').textContent = !desktop
      ? 'Desktop app only: the Windows desktop app seals recovery drafts with AES-256-GCM using a Windows DPAPI key.'
      : this.journalKeyError
        ? `Could not load the Windows DPAPI sealing key: ${this.journalKeyError}`
        : 'Seal local recovery drafts with AES-256-GCM using a Windows DPAPI key.';
    $<HTMLButtonElement>('#setting-recent').disabled = this.settingsReadFailed;
    $<HTMLSelectElement>('#setting-theme').value = this.settings.theme;
    $<HTMLSelectElement>('#setting-font').value = String(this.settings.fontSize);
    $<HTMLSelectElement>('#tab-size').value = String(this.settings.tabSize);
    $<HTMLInputElement>('#model-name').value = this.settings.model;
    $('#ai-toggle').setAttribute('aria-checked', String(this.settings.aiEnabled));
    $<HTMLSelectElement>('#setting-font-family').value = this.settings.fontFamily;
    $<HTMLSelectElement>('#setting-ruler').value = String(this.settings.maxLineLength);
    $('#setting-spellcheck').setAttribute('aria-checked', String(this.settings.spellcheck));
    $('#setting-minimap').setAttribute('aria-checked', String(this.settings.minimap));
    $('#setting-autosave').setAttribute('aria-checked', String(this.settings.autosave));
    $('#setting-smart').setAttribute('aria-checked', String(this.settings.smart ?? false));
    $('#setting-focus').setAttribute('aria-checked', String(this.settings.focus.focus));
    $('#setting-typewriter').setAttribute('aria-checked', String(this.settings.focus.typewriter));
    $('#setting-focus-scope').textContent = `Scope: ${this.settings.focus.scope}`;
    $<HTMLInputElement>('#setting-daily-folder').value = this.settings.daily.folder;
    this.renderDictationSettings();
    $('#setting-goal-value').textContent = this.goalTracker.target ? `${this.goalTracker.words.toLocaleString()} of ${this.goalTracker.target.toLocaleString()}` : 'Off';
    this.applyLocaleAndShortcuts();
    this.applyEditorPreferences();
    this.renderRecoveryStatus();
    this.renderStorageWarning();
  }

  private tr(key: LocaleKey, params?: Readonly<Record<string, string>>): string {
    return t(this.settings.locale, key, params);
  }

  /**
   * Translate and mark the result with the direction it is actually written in. Without the
   * per-element `lang`/`dir`, an Arabic UI laid out its untranslated English fallbacks right-to-left.
   */
  private applyTr(element: Element | null, key: LocaleKey, params?: Readonly<Record<string, string>>): void {
    if (!element) return;
    const message = resolveMessage(this.settings.locale, key, params);
    element.textContent = message.text;
    element.setAttribute('lang', message.lang);
    element.setAttribute('dir', message.dir);
  }

  /** The same, for strings the app writes directly rather than through a bundle key. */
  private markDirection(element: Element | null, text: string): void {
    if (!element) return;
    const rtl = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff]/u.test(text);
    const ltr = /[A-Za-z\u00c0-\u024f]/u.test(text);
    element.setAttribute('dir', rtl && !ltr ? 'rtl' : 'ltr');
  }

  private shortcutForAction(action: string): string | undefined {
    const entry = (Object.entries(COMMAND_ACTIONS) as [CommandId, { action: string; label: string }][])
      .find(([, meta]) => meta.action === action);
    return entry ? getCommandChord(entry[0], this.settings.keybindings) : undefined;
  }

  private applyLocaleAndShortcuts(): void {
    const locale: LocaleId = resolveLocale(this.settings.locale);
    this.settings.locale = locale;
    document.documentElement.lang = locale;
    // The document follows the chosen locale so an Arabic shell reads right-to-left. English
    // fallbacks inside it are marked `dir="ltr"` individually (see applyTr/markDirection) — that,
    // not suppressing the root direction, is what keeps mixed content readable.
    document.documentElement.dir = getDirection(locale);
    $<HTMLSelectElement>('#setting-locale').value = locale;
    this.applyTr($('#settings-recovery-footnote'), 'recovery.notBackup');
    this.applyTr($('#setting-keybindings-reset'), 'keybindings.reset');
    this.applyTr($('#arena-cloud-consent-note'), 'security.cloudConsent');
    this.applyTr($('#setting-locale-coverage'), 'settings.localeCoverage');

    // Update shortcut <kbd> labels on customizable menu items and Save toolbar tooltip without
    // overriding default English button aria-labels used by Playwright & screen-reader locators.
    // Every customizable command that appears in a menu keeps its <kbd> label in sync. Actions with
    // no menu row simply match nothing, so the list can stay exhaustive.
    const menuBindings: [string, CommandId][] = [
      ['settings', 'settings.open'],
      ['command-palette', 'commandPalette.open'],
      ['save', 'file.save'],
      ['save-as', 'file.saveAs'],
      ['open', 'file.open'],
      ['new', 'file.new'],
      ['close', 'tab.close'],
      ['find', 'search.find'],
      ['replace', 'search.replace'],
      ['quick-open', 'workspace.quickOpen'],
      ['goto-line', 'editor.gotoLine'],
      ['toggle-split', 'view.split'],
      ['ai-ask', 'ai.askDocument'],
    ];
    for (const [action, commandId] of menuBindings) {
      const chord = getCommandChord(commandId, this.settings.keybindings).replace(/\+/gu, ' ');
      const item = document.querySelector<HTMLElement>(`[data-menu-panel] [data-action="${action}"] kbd`);
      if (item) item.textContent = chord;
      const help = document.querySelector<HTMLElement>(`#help-dialog kbd[data-command="${commandId}"]`);
      if (help) help.textContent = chord;
    }
    const saveTool = document.querySelector<HTMLElement>('.toolbar [data-action="save"]');
    if (saveTool) {
      saveTool.title = `${this.tr('command.save')} (${getCommandChord('file.save', this.settings.keybindings)})`;
    }
    this.renderKeybindingsSettings();
  }

  private renderKeybindingsSettings(): void {
    const list = $('#setting-keybindings-list');
    const status = $('#setting-keybindings-status');
    // Rows are rebuilt from scratch on every save, which destroys the element the user is editing and
    // drops focus to <body> — the next keystroke then goes nowhere. Capture the input and its caret
    // *before* replacing the children; after that the element is detached and focus has already moved.
    const active = document.activeElement;
    const editing = active instanceof HTMLInputElement && list.contains(active)
      ? { index: Array.from(list.querySelectorAll('input')).indexOf(active), caret: active.selectionEnd ?? active.value.length }
      : null;
    list.replaceChildren();
    const entries = sanitizeKeybindings(this.settings.keybindings);
    this.settings.keybindings = entries;
    const conflicts = detectKeybindingConflicts(entries);
    const reserved = detectReservedNavigationConflicts(entries);
    for (const entry of entries) {
      const li = document.createElement('li');
      const left = document.createElement('span');
      left.textContent = COMMAND_ACTIONS[entry.commandId].label;
      if (entry.protected) {
        const tag = el('span', 'keybinding-protected');
        tag.textContent = '(protected)';
        left.append(tag);
      }
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'input compact keybinding-input';
      input.value = entry.chord;
      input.setAttribute('aria-label', `${COMMAND_ACTIONS[entry.commandId].label} shortcut`);
      input.spellcheck = false;
      input.autocomplete = 'off';
      input.addEventListener('change', () => {
        const normalized = normalizeChord(input.value);
        // Reject a chord that could never fire instead of storing one: this app only resolves
        // Ctrl-based chords, so a bare letter or an Alt chord would look bound and do nothing.
        if (!normalized || !isBindableChord(normalized)) {
          input.value = entry.chord;
          status.textContent = 'Enter a shortcut chord that starts with Ctrl, such as Ctrl+K or Ctrl+Shift+L.';
          status.classList.add('error');
          return;
        }
        status.classList.remove('error');
        const next = entries.map((item) => item.commandId === entry.commandId
          ? { ...item, chord: normalized }
          : item);
        this.settings.keybindings = sanitizeKeybindings(next);
        this.persistSettings();
      });
      li.append(left, input);
      list.append(li);
    }

    // Both branches are reached only when there is no conflict, so the old trailing
    // `reservedMap.size === 0 && conflictMap.size === 0` test was always true; it is now the
    // single success path, and every path sets the class it needs.
    if (conflicts.length > 0) {
      const first = conflicts[0];
      const winnerLabel = COMMAND_ACTIONS[first.commands[0]].label;
      status.textContent = this.tr('keybindings.conflict', { chord: first.chord, command: winnerLabel });
      status.classList.add('error');
    } else if (reserved.length > 0) {
      const first = reserved[0];
      status.textContent = `Built-in navigation (${first.reservedFor}) keeps ${first.chord} active over custom assignment.`;
      status.classList.add('error');
    } else {
      status.textContent = 'No shortcut conflicts.';
      status.classList.remove('error');
    }
    if (editing) {
      const restored = list.querySelectorAll('input')[editing.index];
      if (restored) {
        restored.focus();
        restored.setSelectionRange(editing.caret, editing.caret);
      }
    }
  }

  private persistSettings(): boolean {
    // Do not replace unreadable settings with defaults; doing so could also erase the user's recovery preference.
    const saved = !this.settingsReadFailed && saveSettings(this.settings);
    this.settingsSaveFailed = !saved && !this.settingsReadFailed;
    if (saved && this.settings.recentFiles.length === 0) this.recentClearFailed = false;
    this.applySettings(); this.updateStatus(); this.scheduleRecovery();
    return saved;
  }
  private toggleSidebar(): void {
    // Both sidebar buttons hide themselves as part of the toggle — the hide button lives inside the
    // panel it closes, and the show button is hidden again as soon as the panel returns. Hiding the
    // element that holds the caret blurs it to <body>, which discards the next keystroke.
    this.view?.focus();
    this.settings.sidebar = !this.settings.sidebar;
    this.persistSettings();
  }
  private toggleWrap(): void { this.settings.wrap = !this.settings.wrap; this.persistSettings(); this.toast(`Word wrap ${this.settings.wrap ? 'on' : 'off'}.`); }
  private toggleTheme(): void { this.settings.theme = this.settings.theme === 'dark' ? 'light' : 'dark'; this.persistSettings(); }

  private toast(message: string): void {
    const toast = $('#toast'); toast.textContent = message;
    // Toasts mix translated and English text and user file names; mark the run direction so a
    // filename or an English fallback inside an Arabic UI is not reordered.
    this.markDirection(toast, message);
    toast.hidden = false;
    window.clearTimeout(this.toastTimer); this.toastTimer = window.setTimeout(() => { toast.hidden = true; }, 4500);
  }
  private errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

  private confirm(title: string, message: string, buttons: ConfirmButton[], eyebrow = 'BEFORE YOU GO'): Promise<string> {
    const dialog = $<HTMLDialogElement>('#confirm-dialog');
    if (dialog.open) return Promise.resolve('cancel');
    $('#confirm-title').textContent = title; $('#confirm-message').textContent = message; $('#confirm-eyebrow').textContent = eyebrow;
    const actions = $('#confirm-actions'); actions.replaceChildren();
    // Remember where focus came from. A modal dialog hides that element, so Chromium falls back to
    // <body> when the dialog closes and the next keystroke — including dictated or pasted text —
    // goes nowhere until the editor is clicked again.
    const restore = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : null;
    return new Promise((resolve) => {
      let done = false;
      const finish = (id: string) => {
        if (done) return;
        done = true; dialog.removeEventListener('cancel', onCancel); dialog.close();
        restore?.focus();
        // The caret is unusable in two ways here, and both need an explicit focus() on the editor:
        // the remembered element is gone or hidden — everything opened from a menu is exactly that —
        // and, even when focus already looks back on the editor, showing a modal disturbed
        // CodeMirror's DOM selection, so dictated or pasted text lands nowhere. A dialog opened
        // from a control must return focus to that control instead, so only the editor case forces it.
        if (!restore || restore.closest('.cm-editor') || document.activeElement !== restore) this.view?.focus();
        resolve(id);
      };
      const onCancel = (event: Event) => { event.preventDefault(); finish('cancel'); };
      dialog.addEventListener('cancel', onCancel, { once: true });
      const x = $('#confirm-x'); x.onclick = () => finish('cancel');
      for (const item of buttons) {
        const button = el('button', item.style || ''); button.textContent = item.label; button.type = 'button';
        button.addEventListener('click', () => { dialog.removeEventListener('cancel', onCancel); finish(item.id); }); actions.append(button);
      }
      dialog.showModal();
      (actions.querySelector('button') as HTMLButtonElement | null)?.focus();
    });
  }

  /** AUD-03: the Access leases panel. Lists workspace folders and revoked folders, and applies the rules in access-panel.ts. */
  private async renderAccessLeases(): Promise<void> {
    const list = $('#access-leases-list');
    const status = $('#access-leases-status');
    status.textContent = '';
    if (!desktop) {
      list.replaceChildren();
      status.textContent = 'Folder access leases are managed in the Windows desktop app.';
      return;
    }
    let revoked: string[];
    try {
      revoked = await listRevokedFolders();
    } catch (error) {
      list.replaceChildren();
      status.textContent = `Could not read folder access records: ${this.errorText(error)}`;
      return;
    }
    const openPaths = this.docs.map((doc) => refPath(doc.ref)).filter((path): path is string => !!path);
    const seen = new Set<string>();
    const folders: PanelFolder[] = [];
    for (const folder of this.workbench.nativeFolders()) {
      seen.add(comparablePath(folder.path));
      folders.push({
        path: folder.path,
        name: folder.name,
        inWorkspace: true,
        openDocuments: openPaths.filter((path) => pathInside(folder.path, path)).length,
      });
    }
    for (const folder of this.workbench.knownNativeFolders()) {
      const key = comparablePath(folder.path);
      if (seen.has(key)) continue;
      seen.add(key);
      folders.push({
        path: folder.path,
        name: folder.name,
        inWorkspace: false,
        openDocuments: openPaths.filter((path) => pathInside(folder.path, path)).length,
      });
    }
    this.syncFolderLeases(folders, revoked);
    const rows = buildAccessRows(folders, revoked);
    list.replaceChildren(...rows.map((row) => this.accessLeaseItem(row)));
    if (!rows.length) status.textContent = 'No folders are open or revoked.';
  }

  private syncFolderLeases(folders: PanelFolder[], revoked: string[]): void {
    const revokedKeys = new Set(revoked.map(comparablePath));
    for (const folder of folders) {
      const key = comparablePath(folder.path);
      if (revokedKeys.has(key)) {
        const existingId = this.folderLeaseIds.get(key);
        if (existingId) {
          this.leaseRegistry.revoke(existingId);
          this.folderLeaseIds.delete(key);
        }
        continue;
      }
      let leaseId = this.folderLeaseIds.get(key);
      if (!leaseId || !this.leaseRegistry.allowsNewAccess(leaseId)) {
        leaseId = this.leaseRegistry.grant('folder', key);
        this.folderLeaseIds.set(key, leaseId);
      }
      if (folder.openDocuments > 0) this.leaseRegistry.retain(leaseId, 'open-document');
      else this.leaseRegistry.release(leaseId, 'open-document');
    }
  }

  private accessLeaseItem(row: AccessRow): HTMLLIElement {
    const item = document.createElement('li');
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = row.name;
    const detail = document.createElement('small');
    detail.textContent = row.state === 'revoked' ? `Access revoked · ${row.path}` : row.action === 'blocked' ? row.reason : row.path;
    text.append(title, detail);
    item.append(text);
    if (row.state === 'revoked') {
      item.append(this.accessLeaseButton('Restore access', row.path, async () => {
        await restoreFolderAccess(row.path);
        this.folderLeaseIds.delete(comparablePath(row.path));
        this.toast('Folder access record cleared. Choose the folder again to use it.');
      }));
    } else if (row.action === 'revoke') {
      item.append(this.accessLeaseButton('Revoke access', row.path, async () => {
        await revokeFolderAccess(row.path);
        const key = comparablePath(row.path);
        const leaseId = this.folderLeaseIds.get(key);
        if (leaseId) {
          this.leaseRegistry.revoke(leaseId);
          this.folderLeaseIds.delete(key);
        }
        this.toast('Access revoked. Wrytrove will refuse new reads and writes in this folder.');
      }));
    }
    return item;
  }

  private accessLeaseButton(label: string, path: string, action: () => Promise<void>): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', `${label}: ${path}`);
    button.addEventListener('click', () => {
      button.disabled = true;
      action()
        .catch((error: unknown) => {
          $('#access-leases-status').textContent = isAccessRevokedError(error)
            ? 'This folder is already revoked.'
            : `Could not change folder access: ${this.errorText(error)}`;
        })
        .finally(() => { void this.renderAccessLeases(); });
    });
    return button;
  }

  private showDialog(id: string): void {
    const dialog = $<HTMLDialogElement>(`#${id}`); if (!dialog.open) dialog.showModal();
  }

  /**
   * Batch 2: the pane a command should act on. Live focus flags decide while typing; a toolbar
   * or menu click has already blurred both editors, so the last typing pane decides there.
   * Always resolve this BEFORE `closeMenus()`, which itself moves focus to the primary editor.
   */
  private focusedPane(): EditorPane {
    return resolveCommandPane({
      splitOpen: this.splitOpen,
      primaryHasFocus: !!this.view?.hasFocus,
      splitHasFocus: !!this.splitView?.hasFocus,
      lastPane: this.editorFocusPane,
    });
  }

  private commandDoc(pane: EditorPane): Doc {
    const id = resolveCommandDocId(this.docs, this.activeId, this.splitDocId, pane);
    return this.docs.find((doc) => doc.id === id) ?? this.active;
  }

  private commandView(pane: EditorPane): EditorView {
    return pane === 'secondary' && this.splitView ? this.splitView : this.view;
  }

  private async handleAction(action: string): Promise<void> {
    const pane = this.focusedPane();
    this.closeMenus();
    if (await this.workbench.action(action)) return;
    await this.dispatchAction(action, pane);
  }

  private async dispatchAction(action: string, pane: EditorPane = this.focusedPane()): Promise<void> {
    switch (action) {
      case 'new': this.newFile(); break;
      case 'open': await this.openFiles(); break;
      case 'save':
      case 'save-as': {
        await this.saveDoc(this.commandDoc(pane), action === 'save-as');
        // Return focus to the pane the command came from; saveDoc only refocuses the primary.
        if (pane === 'secondary') this.splitView?.focus();
        break;
      }
      case 'print-export': await this.openExportDialog(this.commandDoc(pane).id); break;
      case 'close': await this.closeDoc(this.commandDoc(pane).id); break;
      case 'undo': { const target = this.commandView(pane); undo(target); target.focus(); break; }
      case 'redo': { const target = this.commandView(pane); redo(target); target.focus(); break; }
      case 'select-all': { const target = this.commandView(pane); selectAll(target); target.focus(); break; }
      case 'find': this.showFind(false); break;
      case 'replace': this.showFind(true); break;
      case 'compare-files': this.openCompareDialog(this.commandDoc(pane).id); break;
      case 'close-other-tabs': await this.closeOtherDocs(this.activeId); break;
      case 'close-tabs-right': await this.closeDocsToRight(this.activeId); break;
      case 'move-tab-left': this.moveDoc(this.activeId, -1); break;
      case 'move-tab-right': this.moveDoc(this.activeId, 1); break;
      case 'sidebar': this.toggleSidebar(); break;
      case 'toggle-split': this.toggleSplit(); break;
      case 'wrap': this.toggleWrap(); break;
      case 'preview-markdown': this.toggleMarkdownPreview(); break;
      case 'dictate': this.toggleDictation(); break;
      case 'theme': this.toggleTheme(); break;
      case 'settings': this.showDialog('settings-dialog'); void this.renderAccessLeases(); this.workbench.renderMcpPanel(); break;
      case 'shortcuts': this.showDialog('help-dialog'); break;
      case 'ai': this.toggleAiPanel(); break;
      case 'about': await this.confirm('A little space for big ideas.', `Wrytrove ${__APP_VERSION__} is an open-source text and code editor. Your files stay yours. This is an early preview; save important work regularly.`, [{ id: 'ok', label: 'Sounds good', style: 'primary' }], 'ABOUT WRYTROVE'); break;
      case 'bold': case 'italic': case 'code': case 'strike': case 'link': case 'quote': case 'bullets': case 'numbers': case 'tasks': case 'code-block': case 'smart-typography': case 'heading':
        this.runFormat(action, pane); break;
      case 'line-duplicate':
      case 'line-delete':
      case 'line-sort':
      case 'line-sort-desc':
      case 'line-trim-trailing':
      case 'line-join':
        this.runFormat(action, pane); break;
      case 'quick-capture': this.openCapture(); break;
      case 'daily-note': this.openDailyNote(); break;
      case 'new-template': this.openTemplateDialog('template'); break;
      case 'tab-outline': this.showTabOutline(); break;
      case 'notes-panel': case 'sidebar-notes': this.toggleNotesPanel(); break;
      case 'build-index': void this.buildNoteIndex(true); break;
      case 'clear-index': this.indexEnabled = false; this.indexUpdates.cancel(); this.indexSnapshot = false; this.indexUpdateFailures.clear(); this.indexUpdateFailureOverflow = false; this.cancelNoteIndexRefresh(); this.noteIndex.clear(); this.indexStale = true; this.indexNeedsRefresh = true; this.indexProblem = null; this.toast('The local note index was cleared. Nothing on disk was changed.'); this.renderNotesPanel(); break;
      case 'focus-mode': this.toggleFocus('focus'); break;
      case 'typewriter-mode': this.toggleFocus('typewriter'); break;
      case 'zen-mode': this.toggleFocus('zen'); break;
      case 'spellcheck': this.settings.spellcheck = !this.settings.spellcheck; this.persistSettings(); this.toast(`Spell-check ${this.settings.spellcheck ? 'on' : 'off'}.`); break;
      case 'minimap': this.settings.minimap = !this.settings.minimap; this.persistSettings(); this.drawMinimap(); this.toast(`Minimap ${this.settings.minimap ? 'on' : 'off'}.`); break;
      case 'zoom-in': this.zoom(1); break;
      case 'zoom-out': this.zoom(-1); break;
      case 'zoom-reset': this.zoom('reset'); break;
      case 'goal': this.openGoalDialog(); break;
      default:
        // A `data-action` in the markup with no handler used to do nothing at all — the click was
        // swallowed and the feature looked broken. Surface it instead of failing silently.
        console.warn(`Wrytrove: no handler for action "${action}".`);
        this.toast(`That command is not available in this build (“${action}”).`);
        break;
    }
  }

  private closeMenus(): void {
    // Hiding a panel that contains the focused element blurs it to <body>, and a document with
    // nothing focused silently discards the next keystroke. Move the caret to the editor first so
    // the browser's focus fixup has a valid target. The menu trigger itself is not inside a panel,
    // so reopening a menu is unaffected.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('[data-menu-panel]')) this.view?.focus();
    document.querySelectorAll<HTMLElement>('[data-menu-panel]').forEach((panel) => { panel.hidden = true; });
    document.querySelectorAll<HTMLElement>('[data-menu]').forEach((button) => button.setAttribute('aria-expanded', 'false'));
    this.closeTabContextMenu();
  }

  private openTabContextMenu(docId: string, clientX: number, clientY: number, trigger: HTMLElement): void {
    const index = this.docs.findIndex((item) => item.id === docId);
    if (index < 0) return;
    const doc = this.docs[index];
    this.closeMenus();
    this.tabMenuDocId = docId;
    this.tabMenuTrigger = trigger;
    const menu = $('#tab-context-menu');
    const setDisabled = (action: string, disabled: boolean) => {
      const btn = menu.querySelector<HTMLButtonElement>(`[data-tab-action="${action}"]`);
      if (btn) btn.disabled = disabled;
    };
    setDisabled('close-others', this.docs.length <= 1);
    setDisabled('close-right', index >= this.docs.length - 1);
    setDisabled('move-left', index <= 0);
    setDisabled('move-right', index >= this.docs.length - 1);
    setDisabled('copy-path', !(refPath(doc.ref) || doc.displayPath));
    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const x = Math.max(6, Math.min(clientX, Math.max(6, window.innerWidth - (rect.width || 210) - 8)));
    const y = Math.max(6, Math.min(clientY, Math.max(6, window.innerHeight - (rect.height || 260) - 8)));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }

  private closeTabContextMenu(restoreFocus = false): void {
    const menu = document.getElementById('tab-context-menu');
    if (!menu || menu.hidden) {
      this.tabMenuDocId = null;
      this.tabMenuTrigger = null;
      return;
    }
    const trigger = this.tabMenuTrigger;
    const active = document.activeElement;
    if (active instanceof HTMLElement && menu.contains(active) && !restoreFocus) this.view?.focus();
    menu.hidden = true;
    this.tabMenuDocId = null;
    this.tabMenuTrigger = null;
    if (restoreFocus && trigger?.isConnected) trigger.focus();
  }

  private async handleTabMenuAction(action: string): Promise<void> {
    const targetId = this.tabMenuDocId;
    this.closeTabContextMenu();
    if (!targetId) return;
    const doc = this.docs.find((item) => item.id === targetId);
    if (!doc) return;
    switch (action) {
      case 'close':
        await this.closeDoc(targetId);
        break;
      case 'close-others':
        await this.closeOtherDocs(targetId);
        break;
      case 'close-right':
        await this.closeDocsToRight(targetId);
        break;
      case 'move-left':
        this.moveDoc(targetId, -1);
        this.view?.focus();
        break;
      case 'move-right':
        this.moveDoc(targetId, 1);
        this.view?.focus();
        break;
      case 'copy-path': {
        const path = refPath(doc.ref) || doc.displayPath;
        if (!path) { this.toast('This unsaved tab does not have a file path yet.'); return; }
        try {
          await navigator.clipboard.writeText(path);
          this.toast('File path copied.');
        } catch {
          this.toast(path);
        }
        this.view?.focus();
        break;
      }
      case 'open-split':
        this.openSplit(targetId);
        break;
      case 'compare':
        this.openCompareDialog(targetId);
        break;
    }
  }

  /* Split editor & print/export ----------------------------------------------------------- */

  private toggleSplit(): void {
    if (this.splitOpen) this.closeSplit();
    else this.openSplit();
  }

  private openSplit(preferredDocId?: string): void {
    const targetId = chooseSplitDocId(this.docs, this.activeId, preferredDocId ?? this.splitDocId);
    if (!targetId) return;
    this.splitDocId = targetId;
    this.splitOpen = true;
    $('#split-pane').hidden = false;
    $('#editor-columns').classList.add('split-open');
    $('#split-button').setAttribute('aria-pressed', 'true');
    if (!this.splitView) {
      const doc = this.docs.find((item) => item.id === targetId) || this.active;
      const initialState = createEditorState(
        doc.state.doc.toString(),
        this.settings,
        (update) => this.onSplitEditorUpdate(update),
        doc.state.selection.main.head,
        'Secondary document text',
      );
      this.splitView = new EditorView({ state: initialState, parent: $('#split-editor') });
      this.splitRenderedVersion = `${doc.id}:${doc.revision}`;
      applyEditorExtensions(this.splitView, this.settings);
      this.applyTypeface();
      void this.applySplitLanguage();
    } else {
      this.syncSplitViewToDoc(true);
    }
    this.renderSplitHeader();
    this.view?.requestMeasure();
    this.splitView.requestMeasure();
  }

  private closeSplit(): void {
    if (!this.splitOpen) return;
    this.splitOpen = false;
    this.splitDocId = null;
    this.editorFocusPane = 'primary';
    this.splitRenderedVersion = '';
    ++this.splitLanguageSerial;
    this.splitView?.destroy();
    this.splitView = null;
    $('#split-pane').hidden = true;
    $('#editor-columns').classList.remove('split-open');
    $('#split-button').setAttribute('aria-pressed', 'false');
    this.view?.requestMeasure();
    this.view?.focus();
  }

  private onSplitEditorUpdate(update: ViewUpdate): void {
    if (this.splitSyncing || !this.splitOpen || !this.splitView || !this.splitDocId) return;
    const doc = this.docs.find((item) => item.id === this.splitDocId);
    if (!doc) return;
    if (update.focusChanged && this.splitView?.hasFocus) this.editorFocusPane = 'secondary';
    if (doc.id === this.activeId) {
      if (update.docChanged) {
        this.splitSyncing = true;
        try {
          // Pane-local history (Batch 2): primary edits already reach the split with
          // addToHistory.of(false); mirror that here so secondary undo/redo cannot pollute
          // the primary pane's history or clear its redo stack.
          this.view.dispatch({ changes: update.changes, annotations: Transaction.addToHistory.of(false) });
          this.splitRenderedVersion = `${doc.id}:${doc.revision}`;
        } finally { this.splitSyncing = false; }
      }
      return;
    }
    // Keep the primary state's listener, undo history and accessibility label. Installing
    // the secondary state here makes future primary edits stop tracking after split close.
    // Normal edits forward their userEvent so the document's own history groups them the way
    // the secondary pane did. An undo/redo in the secondary pane instead reaches the document
    // state as an external change (addToHistory.of(false)): the split pane owns that undo, and
    // mapping the document history through it keeps earlier primary undos valid after the
    // document is promoted back to the primary pane.
    if (update.docChanged || update.selectionSet) {
      const userEvent = update.transactions[0]?.annotation(Transaction.userEvent);
      const paneHistoryEvent = userEvent === 'undo' || userEvent === 'redo'
        || userEvent === 'select.undo' || userEvent === 'select.redo';
      doc.state = doc.state.update({
        changes: update.changes,
        selection: update.state.selection,
        annotations: paneHistoryEvent
          ? [Transaction.addToHistory.of(false), Transaction.userEvent.of(userEvent!)]
          : userEvent ? Transaction.userEvent.of(userEvent) : undefined,
      }).state;
    }
    if (update.docChanged) {
      doc.revision++;
      this.splitRenderedVersion = `${doc.id}:${doc.revision}`;
      if (this.docStore.get(doc.id)) this.docStore.markModified(doc.id);
      this.renderFiles();
      this.renderSplitHeader();
      this.scheduleRecovery();
      if (this.settings.autosave) this.scheduleAutosave(doc.id);
    }
  }

  private syncSplitViewToDoc(force = false): void {
    if (!this.splitOpen || !this.splitView) return;
    const targetId = chooseSplitDocId(this.docs, this.activeId, this.splitDocId);
    if (!targetId) { this.closeSplit(); return; }
    const doc = this.docs.find((item) => item.id === targetId);
    if (!doc) { this.closeSplit(); return; }
    const switched = this.splitDocId !== doc.id;
    this.splitDocId = doc.id;
    const nextVersion = `${doc.id}:${doc.revision}`;
    if (force || switched || this.splitRenderedVersion !== nextVersion) {
      const cursor = switched
        ? doc.state.selection.main.head
        : Math.min(this.splitView.state.selection.main.head, doc.state.doc.length);
      this.splitSyncing = true;
      try {
        this.splitView.setState(createEditorState(
          doc.state.doc.toString(),
          this.settings,
          (update) => this.onSplitEditorUpdate(update),
          cursor,
          'Secondary document text',
        ));
        this.splitRenderedVersion = nextVersion;
        applyEditorExtensions(this.splitView, this.settings);
        this.applyTypeface();
      } finally { this.splitSyncing = false; }
      void this.applySplitLanguage();
    }
    this.renderSplitHeader();
  }

  private renderSplitHeader(): void {
    if (!this.splitOpen) return;
    const select = $<HTMLSelectElement>('#split-doc-select');
    select.replaceChildren();
    for (const doc of this.docs) {
      const option = el('option');
      option.value = doc.id;
      option.textContent = `${this.dirty(doc) ? '● ' : ''}${doc.name}`;
      select.append(option);
    }
    if (this.splitDocId && this.docs.some((doc) => doc.id === this.splitDocId)) {
      select.value = this.splitDocId;
    }
    const splitDoc = this.docs.find((doc) => doc.id === this.splitDocId) || null;
    const splitDirty = $('#split-dirty');
    const splitPersistence = splitDoc ? this.docPersistence(splitDoc) : 'saved';
    splitDirty.hidden = !splitDoc || !this.dirty(splitDoc);
    splitDirty.textContent = DOC_PERSISTENCE_LABELS[splitPersistence];
    splitDirty.title = DOC_PERSISTENCE_LABELS[splitPersistence];
    select.dataset.persistence = splitPersistence;
    this.renderSplitDiskChange();
  }

  private async applySplitLanguage(): Promise<void> {
    if (!this.splitView || !this.splitDocId) return;
    const doc = this.docs.find((item) => item.id === this.splitDocId);
    if (!doc) return;
    const serial = ++this.splitLanguageSerial;
    const description = findLanguage(doc.name, doc.override);
    try {
      const support = description ? await description.load() : [];
      if (!this.splitView || serial !== this.splitLanguageSerial || doc.id !== this.splitDocId) return;
      this.splitView.dispatch({ effects: languageCompartment.reconfigure(support) });
    } catch { /* Keep plain text if syntax highlighting cannot load for secondary pane. */ }
  }

  private async openExportDialog(sourceId: string): Promise<void> {
    try {
      this.exportTools = await import('./export-document');
    } catch (error) {
      this.toast(`Could not load Print / Export: ${this.errorText(error)}`);
      return;
    }
    // The original tab may have closed while loading. Never substitute another file.
    const doc = this.docs.find((item) => item.id === sourceId);
    if (!doc || document.querySelector('dialog[open]')) return;
    this.exportSourceDocId = doc.id;
    const markdownCheck = $<HTMLInputElement>('#export-as-markdown');
    markdownCheck.checked = isMarkdownName(doc.name);
    $('#export-status').textContent = '';
    this.renderExportDialog();
    this.showDialog('export-dialog');
    $<HTMLButtonElement>('#export-print-btn').focus();
  }

  private currentExportPlan(): ExportDocumentPlan {
    const doc = this.docs.find((item) => item.id === this.exportSourceDocId) || this.active;
    const markdown = $<HTMLInputElement>('#export-as-markdown').checked;
    return this.exportTools.buildExportPlan({
      name: doc.name,
      text: doc.state.doc.toString(),
      markdown,
    });
  }

  private renderExportDialog(): void {
    const plan = this.currentExportPlan();
    $('#export-meta').textContent = `${plan.title} · ${plan.stats.lines} line(s) · ${plan.stats.words} word(s)`;
    const notice = $('#export-notice');
    if (plan.fallbackNotice) {
      notice.textContent = `${plan.fallbackNotice} Showing plain preformatted source instead.`;
      notice.hidden = false;
    } else {
      notice.textContent = '';
      notice.hidden = true;
    }
    const preview = $('#export-preview');
    this.populateExportBody(preview, plan);
  }

  private populateExportBody(container: HTMLElement, plan: ExportDocumentPlan): void {
    container.replaceChildren();
    if (plan.nodes) {
      this.appendSafePreviewNodes(container, plan.nodes);
      return;
    }
    const pre = el('pre');
    pre.textContent = plan.plainText;
    container.append(pre);
  }

  private appendSafePreviewNodes(parent: HTMLElement, nodes: readonly PreviewNode[]): void {
    const allowed = new Set<string>(ALLOWED_PREVIEW_TAGS);
    for (const node of nodes) {
      if (node.type === 'text') {
        parent.append(document.createTextNode(node.text));
        continue;
      }
      if (!allowed.has(node.tag) || !Array.isArray(node.children)) continue;
      const element = document.createElement(node.tag);
      if (node.kind === 'link' && node.tag === 'span') {
        element.className = 'markdown-link';
        element.title = 'Links are inactive in exported preview';
      } else if (node.kind === 'image' && node.tag === 'span') {
        element.className = 'markdown-image';
      }
      if (
        node.tag === 'ol'
        && Number.isInteger(node.start)
        && (node.start as number) >= 0
        && (node.start as number) <= 999_999_999
      ) {
        element.setAttribute('start', String(node.start));
      }
      if (node.tag !== 'br' && node.tag !== 'hr') {
        this.appendSafePreviewNodes(element, node.children);
      }
      parent.append(element);
    }
  }

  private async exportHtmlFile(): Promise<void> {
    const doc = this.docs.find((item) => item.id === this.exportSourceDocId) || this.active;
    const markdown = $<HTMLInputElement>('#export-as-markdown').checked;
    const plan = this.exportTools.buildExportPlan({ name: doc.name, text: doc.state.doc.toString(), markdown });
    const target = await chooseSaveTarget(plan.filename);
    if (!target) return;
    const html = this.exportTools.buildSelfContainedHtml({ name: doc.name, text: doc.state.doc.toString(), markdown });
    const bytes = new TextEncoder().encode(html);
    try {
      await writeTo(target.ref, bytes, target.name, null);
      const status = target.ref.kind === 'download'
        ? `Exported ${target.name} via browser download.`
        : `Exported self-contained HTML to ${target.name}.`;
      $('#export-status').textContent = status;
      this.toast(status);
    } catch (error) {
      $('#export-status').textContent = `Could not export HTML: ${this.errorText(error)}`;
    }
  }

  private printDocument(): void {
    const plan = this.currentExportPlan();
    const sheet = $('#print-sheet');
    sheet.replaceChildren();
    const header = el('header', 'print-header');
    const title = document.createElement('h1');
    title.textContent = plan.title;
    const meta = document.createElement('p');
    meta.textContent = `${plan.stats.lines} line(s) · ${plan.stats.words} word(s) · Printed from Wrytrove`;
    header.append(title, meta);
    const body = el('article', plan.nodes ? 'markdown-content' : 'print-source');
    this.populateExportBody(body, plan);
    sheet.append(header, body);
    const dialog = $<HTMLDialogElement>('#export-dialog');
    if (dialog.open) dialog.close();
    window.print();
  }

  private openCompareDialog(preferredDocId?: string): void {
    this.compareSources = buildCompareSources(
      this.docs.map((doc) => ({
        id: doc.id,
        name: doc.name,
        text: doc.state.doc.toString(),
        savedText: (doc.ref || this.dirty(doc)) ? doc.savedDoc.toString() : null,
        dirty: this.dirty(doc),
      })),
    );
    const left = $<HTMLSelectElement>('#compare-left');
    const right = $<HTMLSelectElement>('#compare-right');
    left.replaceChildren();
    right.replaceChildren();
    for (const source of this.compareSources) {
      const optA = el('option'); optA.value = source.key; optA.textContent = source.label; left.append(optA);
      const optB = el('option'); optB.value = source.key; optB.textContent = source.label; right.append(optB);
    }
    const focusId = preferredDocId || this.activeId;
    const focusDoc = this.docs.find((doc) => doc.id === focusId) || this.active;
    const savedOption = this.compareSources.find((src) => src.key === `saved:${focusDoc.id}`);
    if (this.dirty(focusDoc) && savedOption) {
      left.value = savedOption.key;
      right.value = `tab:${focusDoc.id}`;
    } else if (this.docs.length >= 2) {
      const other = this.docs.find((doc) => doc.id !== focusDoc.id) || this.docs[0];
      left.value = `tab:${other.id}`;
      right.value = `tab:${focusDoc.id}`;
    } else if (this.compareSources.length) {
      left.value = this.compareSources[0].key;
      right.value = this.compareSources[0].key;
    }
    this.renderCompareView();
    this.showDialog('compare-dialog');
    left.focus();
  }

  private renderCompareView(): void {
    const leftKey = $<HTMLSelectElement>('#compare-left').value;
    const rightKey = $<HTMLSelectElement>('#compare-right').value;
    const left = this.compareSources.find((src) => src.key === leftKey);
    const right = this.compareSources.find((src) => src.key === rightKey);
    const diffBox = $('#compare-diff');
    diffBox.replaceChildren();
    if (!left || !right) {
      $('#compare-summary').textContent = 'Select two tabs or saved baselines to compare.';
      return;
    }
    const result = computeCompareView(left.text, right.text);
    if (result.identical) {
      $('#compare-summary').textContent = `Identical · ${result.summary.unchangedLines ?? 0} line(s)`;
    } else if (result.summary.addedLines === null) {
      $('#compare-summary').textContent = 'Diff preview unavailable for this file size/complexity.';
    } else {
      $('#compare-summary').textContent = `+${result.summary.addedLines} added / −${result.summary.removedLines} removed · ${result.summary.unchangedLines} unchanged line(s)`;
    }
    if (!result.diff) {
      diffBox.textContent = 'Files are too large for an inline line diff preview.';
      return;
    }
    let lines = 0;
    for (const change of result.diff) {
      const chunks = change.value.split(/(?<=\n)/u);
      for (const chunk of chunks) {
        if (!chunk) continue;
        if (lines++ >= 400) break;
        const span = el('span', change.added ? 'diff-added' : change.removed ? 'diff-removed' : 'diff-same');
        span.textContent = `${change.added ? '+' : change.removed ? '−' : ' '} ${chunk.replace(/\n$/u, '')}`;
        diffBox.append(span);
      }
      if (lines >= 400) break;
    }
    if (lines >= 400) {
      const note = el('span', 'diff-same');
      note.textContent = '… diff preview truncated at 400 lines';
      diffBox.append(note);
    }
  }

  private showFind(replace: boolean): void {
    this.findOpen = true; $('#find-panel').hidden = false; $('#replace-row').hidden = !replace;
    const range = this.view.state.selection.main;
    const selected = this.view.state.sliceDoc(range.from, range.to);
    if (selected && !selected.includes('\n')) $<HTMLInputElement>('#find-input').value = selected;
    openSearchPanel(this.view); this.updateSearchQuery();
    const input = $<HTMLInputElement>('#find-input'); input.focus(); input.select();
  }
  private closeFind(): void {
    this.findOpen = false; $('#find-panel').hidden = true; closeSearchPanel(this.view); this.view.focus();
  }
  private updateSearchQuery(): void {
    if (!this.view) return;
    const text = $<HTMLInputElement>('#find-input').value;
    const query = new SearchQuery({ search: text, replace: $<HTMLInputElement>('#replace-input').value, caseSensitive: this.findCase, regexp: this.findRegex, literal: !this.findRegex });
    this.view.dispatch({ effects: setSearchQuery.of(query) });
    const error = $('#find-error'); error.hidden = !text || query.valid; error.textContent = error.hidden ? '' : 'Invalid regular expression.';
    this.updateFindCount();
  }
  private updateFindCount(): void {
    if (!this.findOpen || !this.view) return;
    const text = $<HTMLInputElement>('#find-input').value;
    const query = new SearchQuery({ search: text, replace: $<HTMLInputElement>('#replace-input').value, caseSensitive: this.findCase, regexp: this.findRegex, literal: !this.findRegex });
    if (!query.valid) { $('#find-count').textContent = '0'; return; }
    try {
      const cursor = query.getCursor(this.view.state);
      let n = 0; while (n <= 1000 && !cursor.next().done) n++;
      $('#find-count').textContent = n > 1000 ? '1000+' : String(n);
    } catch { $('#find-count').textContent = '0'; }
  }

  private toggleAiPanel(): void {
    this.aiPanelOpen = !this.aiPanelOpen;
    $('#assistant-panel').hidden = !this.aiPanelOpen;
    $('#main').classList.toggle('assistant-open', this.aiPanelOpen);
    this.renderAiStatus();
    if (!this.aiPanelOpen) this.view.focus();
  }
  private renderAiStatus(message?: string, error = false): void {
    const status = $('#ai-status');
    const label = message || (!desktop ? 'Desktop app only in this preview' : this.settings.aiEnabled ? 'On · using Ollama' : 'Off · enable for this session');
    status.classList.toggle('on', this.settings.aiEnabled && !error);
    status.classList.toggle('error', error);
    status.replaceChildren(el('span', 'status-dot'), el('span'));
    status.lastElementChild!.textContent = label;
    $('#ai-toggle').setAttribute('aria-checked', String(this.settings.aiEnabled));
    const top = $('#ai-top-state'); top.textContent = this.settings.aiEnabled ? 'ON' : 'OFF'; top.classList.toggle('on', this.settings.aiEnabled);
  }
  private async toggleAi(): Promise<void> {
    if (!desktop) { this.toast('AI suggestions run in the Windows desktop app, not the browser preview.'); return; }
    if (this.settings.aiEnabled) {
      this.settings.aiEnabled = false; this.aiConsent.clear(); this.aiConsentEpoch++; this.cancelAi(); clearGhost(this.view); this.persistSettings(); this.renderAiStatus(); return;
    }
    const model = this.settings.model;
    const consentEpoch = this.aiConsentEpoch;
    try {
      previewAiPayload({ provider: 'ollama', capability: 'inline-completion', body: buildCompletionRequest('', 0, model), sourceRevision: null, sourceCodeUnits: 0, instructionCodeUnits: 0 });
    } catch (error) { this.toast(this.errorText(error)); return; }
    const choice = await this.confirm('Turn on AI suggestions?', `As you type, up to 3,500 characters before and 1,200 after your cursor are sent to ${AI_PROVIDERS.ollama.endpoint} using “${model}”. Ollama can route to cloud models, so a local address alone does not guarantee on-device processing. Verify your model and Ollama configuration. Suggestions turn off when Wrytrove restarts or the model changes.`, [
      { id: 'cancel', label: 'Not now' }, { id: 'enable', label: 'Enable suggestions', style: 'primary' },
    ], 'YOUR CHOICE');
    if (choice !== 'enable') return;
    if (model !== this.settings.model || consentEpoch !== this.aiConsentEpoch) { this.toast('The model changed. Review and enable suggestions again.'); return; }
    this.aiConsent.grant('ollama', model, 'inline-completion');
    this.settings.aiEnabled = true; this.persistSettings(); this.renderAiStatus('On · check that Ollama is running');
    await this.checkAi();
  }
  private async checkAi(): Promise<void> {
    if (!desktop) { this.renderAiStatus('Desktop app only in this preview'); this.toast('Install the Windows desktop app to connect to Ollama on your own PC.'); return; }
    this.renderAiStatus('Checking local Ollama…');
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8_000);
    try {
      const models = await listModels(controller.signal);
      const present = models.some((model) => model === this.settings.model || (model === `${this.settings.model}:latest`) || (`${model}:latest` === this.settings.model));
      this.renderAiStatus(present ? 'Connected · model found' : `Connected · model “${this.settings.model}” not found`, !present);
    } catch (error) { this.renderAiStatus('Ollama unavailable · check that it is running', true); this.toast(`Could not connect to local Ollama: ${this.errorText(error)}`); }
    finally { window.clearTimeout(timeout); }
  }
  private cancelAi(): void {
    this.aiGeneration++; window.clearTimeout(this.aiTimer); this.aiController?.abort(); this.aiController = null;
  }

  private showAiActions(): void {
    if (!this.aiPanelOpen) this.toggleAiPanel();
    $('#ai-actions-title').scrollIntoView({ block: 'center' });
    const first = document.querySelector<HTMLButtonElement>('[data-ai-action="improve"]');
    first?.focus();
    if (!desktop) this.renderAiActionStatus('AI actions run in the Windows desktop app, not this browser preview.', true);
    else this.renderAiActionStatus('Select text in the editor, choose an action, then run it.');
  }

  private selectAiAction(id: string): void {
    const action = getAiAction(id);
    if (!action) return;
    this.aiActionId = action.id;
    document.querySelectorAll<HTMLElement>('[data-ai-action]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.aiAction === action.id));
    });
    if (action.kind === 'replace') this.setAiActionResult(null);
    this.renderAiActionStatus(action.kind === 'answer'
      ? `${action.label}: the answer appears below. The document is not changed.`
      : `${action.label}: you will review a diff before anything changes.`);
    if (action.id === 'custom') $<HTMLInputElement>('#ai-action-instruction').focus();
  }

  private renderAiActionStatus(message: string, error = false): void {
    const status = $('#ai-action-status');
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  private setAiActionResult(text: string | null): void {
    const result = $('#ai-action-result');
    const output = $('#ai-action-output');
    output.textContent = text ?? '';
    result.hidden = !text;
  }

  private async copyAiDiagnostics(): Promise<void> {
    const output = $<HTMLTextAreaElement>('#ai-diagnostics-output');
    output.value = aiAttemptLedger.diagnostics(); output.hidden = false;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(output.value);
      $('#ai-diagnostics-status').textContent = 'Copied. Review before sharing; other apps may access the clipboard.';
    } catch {
      output.focus(); output.select();
      $('#ai-diagnostics-status').textContent = 'Clipboard unavailable. Review the selected diagnostics and press Ctrl+C to copy.';
    }
  }

  private cancelAiAction(): void {
    if (!this.aiActionBusy) return;
    this.aiActionController?.abort();
    this.renderAiActionStatus('Cancelling the AI action…');
  }

  private async copyAiActionAnswer(): Promise<void> {
    const text = $('#ai-action-output').textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this.renderAiActionStatus('Answer copied to the clipboard.');
    } catch {
      this.renderAiActionStatus('Could not copy automatically. Select the answer and press Ctrl+C.', true);
    }
  }

  /**
   * One explicit, cancellable request. Only the selected text and instruction
   * are sent. Replace actions always open the diff review; nothing is applied
   * or saved here.
   */
  private async refreshDocsAfterNoteMove(
    rootName: string,
    oldPath: string,
    newPath: string,
    updatedPaths: readonly string[],
  ): Promise<void> {
    const affected = new Set([oldPath, newPath, ...updatedPaths].map((p) => p.toLowerCase()));
    for (const doc of this.docs) {
      const rel = doc.displayPath;
      if (!rel || this.dirty(doc) || !affected.has(rel.toLowerCase())) continue;
      const targetRel = rel.toLowerCase() === oldPath.toLowerCase() ? newPath : rel;
      const entry = await this.workbench.findWorkspaceEntry(rootName, targetRel);
      if (!entry) continue;
      try {
        const opened = entry.kind === 'native'
          ? await this.loadNativeForOpen(entry.path, entry.relative)
          : await readWorkspaceFile(entry);
        if (!opened) continue;
        const decoded = decodeFile(opened.bytes);
        const hash = await sha256(opened.bytes);
        doc.name = entry.name;
        doc.ref = opened.ref;
        doc.displayPath = entry.relative;
        doc.encoding = decoded.encoding;
        doc.savedEncoding = decoded.encoding;
        doc.lineEnding = decoded.lineEnding;
        doc.savedLineEnding = decoded.lineEnding;
        doc.hash = hash;
        const cursor = Math.min(doc.state.selection.main.head, decoded.text.length);
        doc.state = createEditorState(decoded.text, this.settings, (update) => this.onEditorUpdate(update), cursor);
        doc.savedDoc = doc.state.doc;
        doc.revision++;
        this.docStore.open({ id: doc.id, path: refPath(doc.ref), content: decoded.text, baseHash: hash });
        if (this.lastStatsKey.startsWith(`${doc.id}:`)) this.lastStatsKey = '';
        if (this.minimapCache?.key.startsWith(`${doc.id}:`)) this.minimapCache = null;
        if (this.activeId === doc.id) {
          this.view.setState(doc.state);
          this.applyEditorPreferences();
          void this.applyLanguage();
        }
      } catch { /* Keep the existing tab buffer if reloading one refreshed file fails. */ }
    }
    this.renderAll();
  }

  private showAskDocument(): void {
    if (!this.aiPanelOpen) this.toggleAiPanel();
    const input = $<HTMLInputElement>('#ai-ask-question');
    $('#ai-ask-section').scrollIntoView({ block: 'nearest' });
    input.focus();
    if (!desktop) {
      this.renderAskStatus('Use Preview scope here, or install the desktop app to stream answers from Ollama or Arena.', true);
    }
  }

  private renderAskStatus(message: string, error = false): void {
    const status = $('#ai-ask-status');
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  private updateAskProviderUi(): void {
    const provider = ($<HTMLSelectElement>('#ai-ask-provider').value === 'arena' ? 'arena' : 'ollama') as AiProvider;
    $('#ai-ask-arena-fields').hidden = provider !== 'arena';
    const modelInput = $<HTMLInputElement>('#ai-ask-arena-model');
    if (!modelInput.value.trim()) modelInput.value = ARENA_DEFAULT_MODEL;
    this.renderAskScopePreview(null);
  }

  private renderAskScopePreview(lines: readonly string[] | null): void {
    const box = $('#ai-ask-scope-preview');
    const list = $('#ai-ask-scope-list');
    list.replaceChildren();
    if (!lines?.length) {
      box.hidden = true;
      return;
    }
    for (const line of lines) {
      const li = document.createElement('li');
      li.textContent = line;
      list.append(li);
    }
    box.hidden = false;
  }

  private renderAskResult(result: AskAnswerResult | null, workspaceMeta?: ReadonlyMap<string, WorkspacePassageMeta>): void {
    const box = $('#ai-ask-result');
    const outcome = $('#ai-ask-outcome');
    const answerEl = $('#ai-ask-answer');
    const list = $('#ai-ask-citations');
    list.replaceChildren();
    if (!result) {
      box.hidden = true;
      answerEl.textContent = '';
      outcome.textContent = '';
      return;
    }
    box.hidden = false;
    outcome.textContent = result.outcome === 'not-found' ? 'Not found in sent scope' : 'Verified scope answer';
    outcome.classList.toggle('not-found', result.outcome === 'not-found');
    answerEl.textContent = result.answer;
    for (const citation of result.citations) {
      const li = document.createElement('li');
      if (citation.verified && citation.lineStart !== null) {
        const meta = workspaceMeta?.get(citation.chunkId);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ask-citation-badge verified';
        const locationLabel = meta ? `${meta.relative} · ` : '';
        btn.textContent = `${citation.chunkId} · ${locationLabel}Lines ${citation.lineStart}–${citation.lineEnd ?? citation.lineStart} · verified`;
        btn.addEventListener('click', () => {
          void this.jumpToCitation(citation.lineStart!, meta);
        });
        li.append(btn);
      } else {
        const badge = document.createElement('span');
        badge.className = 'ask-citation-badge unverified';
        badge.textContent = `${citation.chunkId} · citation unavailable`;
        li.append(badge);
      }
      list.append(li);
    }
  }

  private async jumpToCitation(lineStart: number, meta?: WorkspacePassageMeta): Promise<void> {
    if (!meta) {
      this.goToLine(lineStart);
      return;
    }
    if (meta.rootName === 'open-tabs') {
      const openDoc = this.docs.find((doc) => doc.id === meta.relative);
      if (openDoc) {
        if (this.activeId !== openDoc.id) this.switchDoc(openDoc.id);
        this.goToLine(lineStart);
        return;
      }
    }
    const entry = await this.workbench.findWorkspaceEntry(meta.rootName, meta.relative);
    if (entry) {
      await this.openWorkspaceFile(entry, lineStart);
      return;
    }
    this.toast(`Could not locate ${meta.sourceId} in the current workspace.`);
  }

  private async collectWorkspaceAskNotes(): Promise<{ notes: WorkspaceAskNote[]; noteInfo: string }> {
    const byKey = new Map<string, WorkspaceAskNote>();
    let scanInfo = '';
    const scan = await this.workbench.indexableFiles();
    for (const file of scan.files) {
      const key = `${file.rootName}/${file.relative}`;
      byKey.set(key, {
        rootName: file.rootName,
        relative: file.relative,
        name: file.name,
        text: file.text,
      });
    }
    if (scan.truncated || scan.skipped) {
      scanInfo = ` (${scan.skipped} skipped${scan.truncated ? ', folder cap reached' : ''})`;
    }
    for (const doc of this.docs) {
      const text = doc.state.doc.toString();
      if (!text.trim()) continue;
      let matchedKey: string | null = null;
      if (doc.displayPath) {
        for (const key of byKey.keys()) {
          if (key.endsWith(`/${doc.displayPath}`) || key === doc.displayPath) {
            matchedKey = key;
            break;
          }
        }
      }
      if (matchedKey) {
        const existing = byKey.get(matchedKey)!;
        byKey.set(matchedKey, { ...existing, text, revision: doc.revision });
      } else {
        byKey.set(`open-tabs/${doc.id}`, {
          rootName: 'open-tabs',
          relative: doc.id,
          name: doc.name,
          text,
          revision: doc.revision,
        });
      }
    }
    return { notes: [...byKey.values()], noteInfo: scanInfo };
  }

  private async prepareAskRequest(): Promise<{
    request: AskProviderRequest;
    confirmation: ReturnType<typeof buildAskConfirmation>;
    scope: 'document' | 'workspace';
    docId: string;
    docRevision: number;
    workspaceMeta?: ReadonlyMap<string, WorkspacePassageMeta>;
    scanInfo: string;
  } | null> {
    const question = $<HTMLInputElement>('#ai-ask-question').value.trim();
    if (!question) {
      this.renderAskStatus('Enter a question first.', true);
      return null;
    }
    const scope = $<HTMLSelectElement>('#ai-ask-scope').value === 'workspace' ? 'workspace' : 'document';
    const provider = ($<HTMLSelectElement>('#ai-ask-provider').value === 'arena' ? 'arena' : 'ollama') as AiProvider;
    const model = provider === 'arena'
      ? ($<HTMLInputElement>('#ai-ask-arena-model').value.trim() || ARENA_DEFAULT_MODEL)
      : this.settings.model;
    const apiKey = provider === 'arena' ? $<HTMLInputElement>('#ai-ask-arena-key').value.trim() : undefined;

    const doc = this.active;
    const docRevision = doc.revision;
    let passages: AskProviderRequest['passages'];
    let workspaceMeta: ReadonlyMap<string, WorkspacePassageMeta> | undefined;
    let scopeLabel: string;
    let scanInfo = '';

    if (scope === 'workspace') {
      const collected = await this.collectWorkspaceAskNotes();
      scanInfo = collected.noteInfo;
      if (!collected.notes.length) {
        this.renderAskResult({ outcome: 'not-found', answer: 'Not found in the sent scope.', citations: [], unverifiableCount: 0 });
        this.renderAskStatus('No readable workspace notes or open tabs found; nothing was sent.');
        return null;
      }
      const wsResult = await retrieveWorkspacePassages(collected.notes, question);
      passages = wsResult.passages;
      workspaceMeta = wsResult.metadata;
      scopeLabel = `Workspace notes (${wsResult.searchedNotes} scanned${wsResult.truncated ? ', capped' : ''})`;
      if (!passages.length) {
        this.renderAskResult({ outcome: 'not-found', answer: 'Not found in the sent scope.', citations: [], unverifiableCount: 0 });
        this.renderAskStatus('No matching passages in workspace notes; nothing was sent.');
        return null;
      }
    } else {
      const text = doc.state.doc.toString();
      if (!text.trim()) {
        this.renderAskResult({ outcome: 'not-found', answer: 'Not found in the sent scope.', citations: [], unverifiableCount: 0 });
        this.renderAskStatus('The active document is empty; nothing was sent.');
        return null;
      }
      const chunks = await chunkDocument(text, { sourceId: doc.name || doc.id, sourceRevision: docRevision });
      const hits = retrievePassages(chunks, question);
      passages = hits.map((h) => h.chunk);
      scopeLabel = `Current document (${doc.name})`;
      if (!passages.length) {
        this.renderAskResult({ outcome: 'not-found', answer: 'Not found in the sent scope.', citations: [], unverifiableCount: 0 });
        this.renderAskStatus('No matching passages in this document; nothing was sent.');
        return null;
      }
    }

    const request: AskProviderRequest = {
      provider,
      model,
      question,
      passages,
      scopeLabel,
      sourceRevision: scope === 'document' ? docRevision : null,
      apiKey,
    };

    try {
      if (provider === 'ollama') buildAskDocumentRequest({ model, question, passages });
      const confirmation = buildAskConfirmation(request);
      this.renderAskScopePreview(confirmation.summaryLines);
      return { request, confirmation, scope, docId: doc.id, docRevision, workspaceMeta, scanInfo };
    } catch (error) {
      this.renderAskStatus(this.errorText(error), true);
      return null;
    }
  }

  private async previewAskScopeFlow(): Promise<void> {
    if (this.askBusy || this.askPreparing) return;
    this.askPreparing = true;
    try {
      const prepared = await this.prepareAskRequest();
      if (!prepared) return;
      this.renderAskStatus(`Preview ready — ${prepared.confirmation.preview.passages.length} excerpt(s), ~${prepared.confirmation.preview.payloadPreview.bodyBytes.toLocaleString()} UTF-8 bytes. Nothing was sent${prepared.scanInfo}.`);
    } finally {
      this.askPreparing = false;
    }
  }

  private async runAskDocumentFlow(): Promise<void> {
    if (this.askBusy || this.askPreparing) return;
    this.askPreparing = true;
    try { await this.executeAskDocumentRequest(); }
    finally { this.askPreparing = false; }
  }

  /**
   * The MCP tools the user has approved in this session, for the Ask flow.
   *
   * Only approved tools are listed, and only when a trusted workspace owns the server. An empty
   * list is not a degraded mode: it means Ask simply behaves as it always has.
   */
  private approvedMcpTools(): ToolCatalogEntry[] {
    const registry = this.workbench.mcpRegistryForTools();
    if (!registry) return [];
    const entries: ToolCatalogEntry[] = [];
    for (const server of this.settings.mcpServers) {
      for (const tool of registry.tools(server.id)) {
        if (registry.consent.has(server.id, tool.name)) {
          entries.push({ serverId: server.id, serverLabel: server.label, tool });
        }
      }
    }
    return entries;
  }

  /**
   * One tool turn, with a human in the middle.
   *
   * Returns the follow-up prompt when a tool ran, or `null` when there is nothing more to do. The
   * model never gets a second tool turn: `composeToolAnswer` says so and the result is final.
   */
  private async runToolTurn(input: {
    prepared: Awaited<ReturnType<WrytroveApp['prepareAskRequest']>> & object;
    answer: string;
    controller: AbortController;
  }): Promise<string | null> {
    const tools = this.approvedMcpTools();
    if (!tools.length) return null;
    const request = parseToolRequest(input.answer, tools);
    if (!request) return null;
    const entry = tools.find((item) => item.serverId === request.serverId && item.tool.name === request.toolName);
    const registry = this.workbench.mcpRegistryForTools();
    if (!entry || !registry) return null;
    const described = describeToolRequest(request, entry);
    const choice = await this.confirm(
      described.title,
      described.message,
      [{ id: 'cancel', label: 'Do not run it' }, { id: 'run', label: 'Run tool', style: 'primary' }],
      'TOOL APPROVAL',
    );
    if (choice !== 'run') {
      this.renderAskStatus('Tool request declined. Nothing was run.');
      return null;
    }
    this.renderAskStatus(`Running “${request.toolName}” on ${entry.serverLabel}…`);
    try {
      const workspaceId = this.workbench.trustedWorkspaceId();
      if (!workspaceId) throw new Error('No trusted workspace is open.');
      const result = await registry.callTool(workspaceId, request.serverId, request.toolName, request.args);
      return composeToolAnswer({ question: input.prepared.request.question, request, result: result.content });
    } catch (error) {
      this.renderAskStatus(`The tool did not run: ${this.errorText(error)}`, true);
      return null;
    }
  }

  private async executeAskDocumentRequest(): Promise<void> {
    const prepared = await this.prepareAskRequest();
    if (!prepared) return;
    const { request, confirmation, scope, docId, docRevision, workspaceMeta } = prepared;
    if (request.provider === 'arena' && !request.apiKey) {
      this.renderAskStatus('Paste your Arena API key first (kept in memory only for this request).', true);
      $<HTMLInputElement>('#ai-ask-arena-key').focus();
      return;
    }
    if (!desktop) {
      this.renderAskStatus('Streaming Ask runs in the Windows desktop app, not this browser preview. Use Preview scope to inspect what would be sent.', true);
      this.toast('Install the Windows desktop app to run live AI queries.');
      return;
    }

    const consentEpoch = this.aiConsentEpoch;
    const capabilityKey: AiCapability = 'ask-document';
    const isCloud = request.provider === 'arena' || confirmation.preview.route === 'cloud';
    const needsConsent = isCloud || !this.aiConsent.has(request.provider, request.model, capabilityKey);
    if (needsConsent) {
      const choice = await this.confirm(
        confirmation.title,
        confirmation.message,
        [{ id: 'cancel', label: 'Cancel' }, { id: 'send', label: isCloud ? 'Send to Arena API' : 'Send excerpts', style: 'primary' }],
        confirmation.eyebrow,
      );
      if (choice !== 'send') {
        this.renderAskStatus('Nothing was sent.');
        return;
      }
    }

    if (
      (scope === 'document' && (this.activeId !== docId || this.active.revision !== docRevision))
      || (request.provider === 'ollama' && this.settings.model !== request.model)
      || this.aiConsentEpoch !== consentEpoch
      || $<HTMLInputElement>('#ai-ask-question').value.trim() !== request.question
    ) {
      this.renderAskStatus('The document, model, or question changed while preparing. Nothing was sent.', true);
      return;
    }
    if (!isCloud && needsConsent) this.aiConsent.grant(request.provider, request.model, capabilityKey);

    const controller = new AbortController();
    this.askController = controller;
    this.askBusy = true;
    const runBtn = $<HTMLButtonElement>('#ai-ask-run');
    const answerEl = $('#ai-ask-answer');
    const resultBox = $('#ai-ask-result');
    const outcomeEl = $('#ai-ask-outcome');
    runBtn.disabled = true;
    $('#ai-ask-cancel').hidden = false;
    this.renderAskResult(null);
    resultBox.hidden = false;
    outcomeEl.textContent = 'Streaming (read-only)…';
    outcomeEl.classList.remove('not-found');
    this.renderAskStatus(`Streaming answer from ${request.passages.length} excerpt(s) via ${request.provider} (${request.model})…`);

    let timedOut = false;
    let partialStreamed = '';
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 60_000);
    try {
      aiAttemptLedger.record(confirmation.preview.payloadPreview);
      // Approved MCP tools are offered to the model as a catalog, not as an ability to act. The
      // model may answer with a single request; a person approves that request below.
      const tools = this.approvedMcpTools();
      const askRequest: AskProviderRequest = tools.length
        ? { ...request, question: `${request.question}\n\n${TOOL_REQUEST_INSTRUCTION}\n\nAvailable tools:\n${buildToolCatalog(tools)}` }
        : request;
      let result = await executeProviderAskStream(
        askRequest,
        (accumulated) => {
          partialStreamed = accumulated;
          if (!controller.signal.aborted) {
            answerEl.textContent = accumulated;
          }
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (scope === 'document' && (this.activeId !== docId || this.active.revision !== docRevision)) {
        this.renderAskStatus('The document changed while the model was working; stale answer discarded.', true);
        return;
      }
      // One tool turn, if the answer was a request rather than an answer.
      if (tools.length) {
        const followUp = await this.runToolTurn({ prepared, answer: result.answer, controller });
        if (followUp) {
          if (controller.signal.aborted) return;
          this.renderAskStatus('Tool finished. Asking the model to use what it returned…');
          try {
            result = await executeProviderAskStream(
              { ...askRequest, question: followUp },
              (accumulated) => {
                partialStreamed = accumulated;
                if (!controller.signal.aborted) answerEl.textContent = accumulated;
              },
              controller.signal,
            );
          } catch (error) {
            // A failed second hop must not hide the fact that the tool ran and its output exists.
            this.renderAskStatus(`The follow-up answer failed: ${this.errorText(error)}. The tool output was received but not summarised.`, true);
            return;
          }
        }
      }
      this.renderAskResult(result, workspaceMeta);
      const verifiedCount = result.citations.filter((c) => c.verified).length;
      const unavailableCount = result.citations.length - verifiedCount;
      this.renderAskStatus(
        result.outcome === 'not-found'
          ? 'Not found in the sent excerpts.'
          : `Ready · ${verifiedCount} verified citation(s)${unavailableCount ? ` · ${unavailableCount} unavailable` : ''}.`,
      );
    } catch (error) {
      if (controller.signal.aborted && !timedOut) {
        if (partialStreamed) {
          outcomeEl.textContent = 'Cancelled (partial · read-only)';
        } else {
          resultBox.hidden = true;
        }
        this.renderAskStatus('Ask cancelled.');
        return;
      }
      this.renderAskStatus(timedOut ? 'Ask timed out.' : `Ask failed: ${this.errorText(error)}`, true);
    } finally {
      window.clearTimeout(timeout);
      if (this.askController === controller) this.askController = null;
      this.askBusy = false;
      runBtn.disabled = false;
      $('#ai-ask-cancel').hidden = true;
    }
  }

  private async runAiAction(): Promise<void> {
    if (this.aiActionBusy || this.aiActionPreparing) return;
    this.aiActionPreparing = true;
    try { await this.runAiActionRequest(); }
    finally { this.aiActionPreparing = false; }
  }

  private async runAiActionRequest(): Promise<void> {
    const action = getAiAction(this.aiActionId);
    if (!action) return;
    if (!desktop) {
      this.renderAiActionStatus('AI actions run in the Windows desktop app, not this browser preview.', true);
      this.toast('Install the Windows desktop app to use AI actions with Ollama.');
      return;
    }
    let target: ReviewTarget;
    try { target = this.captureReviewSelection(); }
    catch (error) { this.renderAiActionStatus(this.errorText(error), true); return; }
    if (target.original.length > MAX_ACTION_SELECTION) {
      this.renderAiActionStatus(`Select at most ${MAX_ACTION_SELECTION.toLocaleString()} characters for an AI action.`, true);
      return;
    }
    const model = this.settings.model;
    const instruction = $<HTMLInputElement>('#ai-action-instruction').value.trim();
    const consentEpoch = this.aiConsentEpoch;
    const capability: AiCapability = action.kind === 'answer' ? 'selection-answer' : 'selection-edit';
    let preview: ReturnType<typeof previewAiPayload>;
    try {
      const body = buildActionRequest({ selection: target.original, action: action.id, instruction, model });
      preview = previewAiPayload({ provider: 'ollama', capability, body, sourceRevision: target.revision, sourceCodeUnits: target.original.length, instructionCodeUnits: instruction.length });
    } catch (error) { this.renderAiActionStatus(this.errorText(error), true); return; }

    const needsConsent = !this.aiConsent.has('ollama', model, capability);
    if (needsConsent) {
      const choice = await this.confirm('Send this selection to Ollama?', `“${action.label}” sends ${preview.sourceCodeUnits.toLocaleString()} selected UTF-16 code units and ${preview.instructionCodeUnits.toLocaleString()} user-instruction code units to ${preview.destination} using “${preview.model}”. The JSON body is ${preview.bodyBytes.toLocaleString()} UTF-8 bytes including fixed task instructions and formatting. ${AI_PROVIDERS.ollama.warning} Inline suggestions are a separate capability. Nothing is applied automatically. Wrytrove asks once per session for this model and capability.`, [
        { id: 'cancel', label: 'Cancel' },
        { id: 'send', label: 'Send and review', style: 'primary' },
      ], 'YOUR CHOICE');
      if (choice !== 'send') { this.renderAiActionStatus('Nothing was sent.'); return; }
    }

    if (!this.reviewIsCurrent(target) || this.settings.model !== model || this.aiConsentEpoch !== consentEpoch || this.aiActionId !== action.id
      || $<HTMLInputElement>('#ai-action-instruction').value.trim() !== instruction) {
      this.renderAiActionStatus('The selection or request changed while preparing it. Nothing was sent; review it again.', true);
      return;
    }
    if (needsConsent) this.aiConsent.grant('ollama', model, capability);

    const controller = new AbortController();
    this.aiActionController = controller;
    this.aiActionBusy = true;
    const runButton = $<HTMLButtonElement>('#ai-action-run');
    runButton.disabled = true;
    $('#ai-action-cancel').hidden = false;
    if (action.kind === 'answer') this.setAiActionResult(null);
    this.renderAiActionStatus(`Sending ${target.original.length.toLocaleString()} selected characters to ${model}…`);
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 60_000);
    try {
      aiAttemptLedger.record(preview);
      const output = await runAction({ selection: target.original, action: action.id, instruction, model }, controller.signal);
      if (controller.signal.aborted) return;
      if (!output) { this.renderAiActionStatus('The model returned no usable text. Try again or choose another action.', true); return; }
      if (action.kind === 'answer') {
        this.setAiActionResult(output);
        this.renderAiActionStatus(`Answer ready · ${output.length.toLocaleString()} characters · the document was not changed.`);
        return;
      }
      if (!this.reviewIsCurrent(target)) {
        this.renderAiActionStatus('The selection changed while the model was working. Nothing was applied; select the text again.', true);
        return;
      }
      if (output.replace(/\r\n?/gu, '\n') === target.original.replace(/\r\n?/gu, '\n')) {
        this.renderAiActionStatus('The model returned the same text. There is nothing to review.');
        return;
      }
      this.workbench.previewChange(target, output);
      this.renderAiActionStatus('Suggestion ready · review the diff, then apply or reject it.');
    } catch (error) {
      if (controller.signal.aborted && !timedOut) { this.renderAiActionStatus('AI action cancelled. Nothing was applied.'); return; }
      this.renderAiActionStatus(timedOut ? 'The model took too long and the request was cancelled. Nothing was applied.' : `AI action failed: ${this.errorText(error)}`, true);
    } finally {
      window.clearTimeout(timeout);
      if (this.aiActionController === controller) this.aiActionController = null;
      this.aiActionBusy = false;
      runButton.disabled = false;
      $('#ai-action-cancel').hidden = true;
    }
  }
  private scheduleAi(): void {
    if (!desktop || !this.settings.aiEnabled || !this.aiConsent.has('ollama', this.settings.model, 'inline-completion') || Date.now() < this.aiCooldownUntil) return;
    window.clearTimeout(this.aiTimer);
    this.aiTimer = window.setTimeout(() => { void this.requestAi(false); }, 1000);
  }
  private async requestAi(manual: boolean): Promise<void> {
    if (!desktop) { if (manual) this.toast('AI suggestions are available in the Windows desktop app.'); return; }
    if (!this.settings.aiEnabled || !this.aiConsent.has('ollama', this.settings.model, 'inline-completion')) { if (manual) { if (!this.aiPanelOpen) this.toggleAiPanel(); this.toast('Turn on AI suggestions to request a completion.'); } return; }
    const doc = this.active; const range = doc.state.selection.main;
    if (!range.empty || doc.state.selection.ranges.length !== 1) return;
    this.cancelAi();
    const generation = this.aiGeneration, revision = doc.revision, pos = range.head;
    const prefix = doc.state.doc.sliceString(Math.max(0, pos - 3500), pos);
    const suffix = doc.state.doc.sliceString(pos, Math.min(doc.state.doc.length, pos + 1200));
    if (!prefix.trim() && !manual) return;
    const controller = new AbortController();
    this.aiController = controller;
    const signal = controller.signal;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, 30_000);
    this.renderAiStatus('Thinking via Ollama…');
    try {
      const model = this.settings.model;
      const body = buildCompletionRequest(prefix + suffix, prefix.length, model);
      const preview = previewAiPayload({ provider: 'ollama', capability: 'inline-completion', body, sourceRevision: revision, sourceCodeUnits: body.prompt.length + (body.suffix === '\n' && !suffix.startsWith('\n') ? 0 : body.suffix.length), instructionCodeUnits: 0 });
      if (signal.aborted || !this.aiConsent.has('ollama', model, 'inline-completion')) return;
      aiAttemptLedger.record(preview);
      const suggestion = await complete(prefix + suffix, prefix.length, model, signal);
      if (signal.aborted || generation !== this.aiGeneration || this.activeId !== doc.id || doc.revision !== revision || this.view.state.selection.main.head !== pos) return;
      if (suggestion) { showGhost(this.view, pos, suggestion); this.renderAiStatus('Suggestion ready · Tab to accept'); }
      else { this.renderAiStatus('No suggestion this time'); if (manual) this.toast('No suggestion this time.'); }
    } catch (error) {
      if ((!timedOut && signal.aborted) || generation !== this.aiGeneration) return;
      this.aiCooldownUntil = Date.now() + 5000;
      this.renderAiStatus(timedOut ? 'Suggestion timed out · check Ollama' : 'Could not get a suggestion · check Ollama', true);
      if (manual) this.toast(timedOut ? 'AI suggestion timed out.' : `AI suggestion unavailable: ${this.errorText(error)}`);
    } finally {
      window.clearTimeout(timeout);
      if (this.aiController === controller) this.aiController = null;
    }
  }

  private bindUi(): void {
    document.addEventListener('click', (event) => {
      const target = event.target as HTMLElement;
      const menu = target.closest<HTMLElement>('[data-menu]');
      if (menu) {
        const name = menu.dataset.menu; const wasOpen = menu.getAttribute('aria-expanded') === 'true'; this.closeMenus();
        if (!wasOpen) { menu.setAttribute('aria-expanded', 'true'); const panel = document.querySelector<HTMLElement>(`[data-menu-panel="${name}"]`); if (panel) panel.hidden = false; }
        return;
      }
      const aiAction = target.closest<HTMLElement>('[data-ai-action]');
      if (aiAction) { this.selectAiAction(aiAction.dataset.aiAction || ''); return; }
      const action = target.closest<HTMLElement>('[data-action]');
      if (action) { void this.handleAction(action.dataset.action || ''); return; }
      const close = target.closest<HTMLElement>('[data-close-dialog]');
      if (close) { const dialog = document.getElementById(close.dataset.closeDialog || '') as HTMLDialogElement | null; dialog?.close(); this.view?.focus(); return; }
      const tabAction = target.closest<HTMLButtonElement>('#tab-context-menu [data-tab-action]');
      if (tabAction) { void this.handleTabMenuAction(tabAction.dataset.tabAction || ''); return; }
      if (!target.closest('[data-menu-panel]')) this.closeMenus();
      if (!target.closest('#tab-context-menu')) this.closeTabContextMenu();
    });
    document.addEventListener('keydown', (event) => this.onKey(event), true);
    $('#compare-left').addEventListener('change', () => this.renderCompareView());
    $('#compare-right').addEventListener('change', () => this.renderCompareView());
    $('#compare-swap').addEventListener('click', () => {
      const left = $<HTMLSelectElement>('#compare-left');
      const right = $<HTMLSelectElement>('#compare-right');
      const prevLeft = left.value;
      left.value = right.value;
      right.value = prevLeft;
      this.renderCompareView();
    });
    $('#compare-dialog').addEventListener('close', () => this.view?.focus());
    $('#split-doc-select').addEventListener('change', (event) => {
      const value = (event.target as HTMLSelectElement).value;
      if (!value) return;
      this.splitDocId = value;
      this.syncSplitViewToDoc(true);
      this.splitView?.focus();
    });
    $('#export-as-markdown').addEventListener('change', () => this.renderExportDialog());
    $('#export-html-btn').addEventListener('click', () => { void this.exportHtmlFile(); });
    $('#export-print-btn').addEventListener('click', () => this.printDocument());
    $('#export-dialog').addEventListener('close', () => this.view?.focus());
    window.addEventListener('afterprint', () => {
      const sheet = document.getElementById('print-sheet');
      sheet?.replaceChildren();
    });

    $('#language').addEventListener('change', (event) => {
      const value = (event.target as HTMLSelectElement).value;
      this.active.override = value === '__auto__' ? null : value;
      this.updateStatus(); void this.applyLanguage(); if (this.splitOpen && this.splitDocId === this.activeId) void this.applySplitLanguage(); this.scheduleRecovery(); this.view.focus();
    });
    $('#encoding').addEventListener('change', (event) => {
      this.active.encoding = (event.target as HTMLSelectElement).value as TextEncoding;
      this.renderAll(); this.scheduleRecovery();
    });
    $('#line-ending').addEventListener('change', (event) => {
      this.active.lineEnding = (event.target as HTMLSelectElement).value as LineEnding;
      this.renderAll(); this.scheduleRecovery();
    });
    $('#tab-size').addEventListener('change', (event) => {
      this.settings.tabSize = Number((event.target as HTMLSelectElement).value) as 2 | 4 | 8;
      this.persistSettings(); this.view.focus();
    });
    $('#setting-theme').addEventListener('change', (event) => { this.settings.theme = (event.target as HTMLSelectElement).value as 'dark' | 'light'; this.persistSettings(); });
    $('#setting-locale').addEventListener('change', (event) => {
      this.settings.locale = resolveLocale((event.target as HTMLSelectElement).value);
      this.persistSettings();
      const rtl = getDirection(this.settings.locale) === 'rtl';
      // Say what actually changed: translated strings turn RTL, the surrounding interface does not.
      this.toast(rtl ? `Language: ${localeName(this.settings.locale)} · translated text runs right-to-left` : `Language: ${localeName(this.settings.locale)}`);
    });
    $('#setting-keybindings-reset').addEventListener('click', () => {
      this.settings.keybindings = resetKeybindings();
      this.persistSettings();
      this.toast('Custom shortcuts reset to defaults.');
    });
    $('#setting-font').addEventListener('change', (event) => { this.settings.fontSize = Number((event.target as HTMLSelectElement).value); this.persistSettings(); });
    $('#setting-wrap').addEventListener('click', () => this.toggleWrap());
    $('#setting-recent').addEventListener('click', () => {
      if (this.settingsReadFailed) return;
      this.settings.rememberRecent = !this.settings.rememberRecent;
      if (!this.settings.rememberRecent) this.settings.recentFiles = [];
      const saved = this.persistSettings();
      if (!saved && !this.settings.rememberRecent) { this.recentClearFailed = true; this.renderStorageWarning(); }
    });
    $('#clear-recent').addEventListener('click', () => {
      this.settings.recentFiles = [];
      if (this.persistSettings()) this.toast('Recent file paths cleared.');
      else { this.recentClearFailed = true; this.renderStorageWarning(); this.toast('Could not clear stored recent file paths.'); }
    });
    $('#setting-recovery').addEventListener('click', () => { void this.toggleRecovery(); });
    $('#setting-recovery-encryption').addEventListener('click', () => { void this.toggleRecoveryEncryption(); });
    $('#retry-recovery-cleanup').addEventListener('click', () => { void this.retryRecoveryCleanup(); });
    $('#disk-change-reload').addEventListener('click', () => { void this.reloadActiveFromDisk(); });
    $('#save-metadata-dismiss').addEventListener('click', () => { $('#save-metadata-warning').hidden = true; });
    $('#draft-review-compare').addEventListener('click', () => {
      const entry = this.reviewTarget();
      if (entry) void this.compareDraft(entry);
    });
    $('#draft-review-keep').addEventListener('click', () => {
      const entry = this.reviewTarget();
      if (entry) void this.keepFileVersion(entry);
    });
    window.addEventListener('focus', () => { this.checkVisibleDisks(); });
    // Synchronous pane tracking: CodeMirror's focusChanged listener updates are debounced
    // (~10ms) and can be coalesced away when closeMenus() focuses the primary editor and a
    // command immediately refocuses the split pane in the same handler. DOM focusin fires
    // synchronously with .focus(), so the last-typed pane is always current at command time.
    $('#editor').addEventListener('focusin', () => { this.editorFocusPane = 'primary'; });
    $('#split-editor').addEventListener('focusin', () => { this.editorFocusPane = 'secondary'; });
    $('#capture-submit').addEventListener('click', () => { void this.submitCapture(); });
    $<HTMLTextAreaElement>('#capture-text').addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter' && ((event as KeyboardEvent).ctrlKey || (event as KeyboardEvent).metaKey)) {
        event.preventDefault(); void this.submitCapture();
      }
    });
    $('#note-create').addEventListener('click', () => { void this.submitNoteDialog(); });
    $('#goal-save').addEventListener('click', () => {
      const value = Number($<HTMLInputElement>('#goal-input').value);
      if (!Number.isFinite(value) || value < 0 || value > 100_000) { $('#goal-status').textContent = 'Enter a whole number between 0 and 100,000.'; return; }
      this.setGoal(Math.trunc(value));
      $<HTMLDialogElement>('#goal-dialog').close();
    });
    $('#setting-goal').addEventListener('click', () => this.openGoalDialog());
    $('#goal-chip').addEventListener('click', () => this.openGoalDialog());
    $('#focus-chip').addEventListener('click', () => { this.settings.focus = { ...this.settings.focus, focus: false, typewriter: false, zen: false }; this.persistSettings(); this.applyFocusModes(true); });
    $('#notes-chip').addEventListener('click', () => this.toggleNotesPanel());
    for (const tab of ['outline', 'tags', 'links'] as const) {
      $(`#notes-tab-${tab}`).addEventListener('click', () => this.selectNotesTab(tab));
    }
    $('#index-notes-button').addEventListener('click', () => { void this.buildNoteIndex(true); });
    $('#setting-focus').addEventListener('click', () => this.toggleFocus('focus'));
    $('#setting-typewriter').addEventListener('click', () => this.toggleFocus('typewriter'));
    $('#setting-focus-scope').addEventListener('click', () => {
      this.settings.focus = { ...this.settings.focus, scope: this.settings.focus.scope === 'sentence' ? 'paragraph' : 'sentence' };
      this.persistSettings(); this.applyFocusModes();
    });
    $('#setting-smart').addEventListener('click', () => { this.settings.smart = !this.settings.smart; this.persistSettings(); });
    $('#setting-spellcheck').addEventListener('click', () => { this.settings.spellcheck = !this.settings.spellcheck; this.persistSettings(); this.toast(`Spell-check ${this.settings.spellcheck ? 'on' : 'off'}.`); });
    $('#setting-minimap').addEventListener('click', () => { this.settings.minimap = !this.settings.minimap; this.persistSettings(); this.drawMinimap(); });
    $('#setting-autosave').addEventListener('click', () => {
      this.settings.autosave = !this.settings.autosave;
      this.persistSettings();
      if (!this.settings.autosave) { window.clearTimeout(this.autosaveTimer); this.autosavePendingDocs.clear(); }
      else this.scheduleAutosave();
      this.toast(this.settings.autosave
        ? 'Autosave on. Files with a location are saved two seconds after you stop typing.'
        : 'Autosave off. Use Ctrl+S when you want to write to disk.');
    });
    $('#setting-font-family').addEventListener('change', (event) => { this.settings.fontFamily = (event.target as HTMLSelectElement).value as Settings['fontFamily']; this.persistSettings(); });
    $('#setting-ruler').addEventListener('change', (event) => { this.settings.maxLineLength = Number((event.target as HTMLSelectElement).value); this.persistSettings(); });
    $('#setting-daily-folder').addEventListener('change', (event) => {
      const value = (event.target as HTMLInputElement).value.trim();
      if (value && !isSafeRelativePath(value)) { this.toast('That folder path is not valid; keeping the previous value.'); (event.target as HTMLInputElement).value = this.settings.daily.folder; return; }
      this.settings.daily.folder = value; this.persistSettings();
    });
    // ── Dictation settings ──
    $('#setting-dictation').addEventListener('click', () => {
      const enabled = !this.settings.dictation.enabled;
      this.settings.dictation.enabled = enabled;
      this.persistSettings();
      this.renderDictationStatus();
      this.toast(enabled
        ? 'Dictation is on for this session only. It is never remembered, and no audio leaves this computer.'
        : 'Dictation is off. The microphone is closed.');
      if (!enabled) this.stopDictation();
    });
    $('#setting-speech-server').addEventListener('change', (event) => {
      const select = event.target as HTMLSelectElement;
      const entry = LOCAL_SPEECH_ENDPOINTS.find((candidate) => candidate.id === select.value);
      if (!entry) { select.value = this.settings.dictation.endpoint; return; }
      if (this.dictation?.getStatus() === 'listening') this.stopDictation();
      this.settings.dictation.endpoint = entry.id;
      this.persistSettings();
      this.renderDictationSettings();
    });
    $('#setting-dictation-chunk').addEventListener('change', (event) => {
      const value = Number((event.target as HTMLSelectElement).value);
      this.settings.dictation.chunkMs = normalizeChunkMs(value);
      (event.target as HTMLSelectElement).value = String(this.settings.dictation.chunkMs);
      this.persistSettings();
    });
    $('#setting-dictation-language').addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const language = normalizeSpeechLanguage(input.value);
      input.value = language;
      this.settings.dictation.language = language;
      this.persistSettings();
    });
    // The toolbar button already carries data-action="dictate", which the document-level click
    // delegation routes to handleAction. A second listener here would fire toggleDictation twice
    // and cancel the session it just started. The status chip is the same command.
    $('#dictation-chip').addEventListener('click', () => this.toggleDictation());
    $('#ai-toggle').addEventListener('click', () => { void this.toggleAi(); });
    $('#ai-action-run').addEventListener('click', () => { void this.runAiAction(); });
    $('#ai-action-cancel').addEventListener('click', () => this.cancelAiAction());
    $('#ai-action-copy').addEventListener('click', () => { void this.copyAiActionAnswer(); });
    $('#ai-ask-provider').addEventListener('change', () => this.updateAskProviderUi());
    $('#ai-ask-scope').addEventListener('change', () => this.renderAskScopePreview(null));
    $('#ai-ask-preview-btn').addEventListener('click', () => { void this.previewAskScopeFlow(); });
    $('#ai-ask-run').addEventListener('click', () => { void this.runAskDocumentFlow(); });
    $('#ai-ask-cancel').addEventListener('click', () => this.askController?.abort());
    $('#ai-ask-question').addEventListener('keydown', (event) => {
      if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); void this.runAskDocumentFlow(); }
    });
    $('#ai-diagnostics-copy').addEventListener('click', () => { void this.copyAiDiagnostics(); });
    $('#ai-diagnostics-clear').addEventListener('click', () => { aiAttemptLedger.clear(); const output = $<HTMLTextAreaElement>('#ai-diagnostics-output'); output.value = ''; output.hidden = true; $('#ai-diagnostics-status').textContent = 'Session diagnostics cleared; clipboard contents are unchanged.'; });
    $('#test-ai').addEventListener('click', () => { void this.checkAi(); });
    $('#model-name').addEventListener('change', (event) => {
      const input = event.target as HTMLInputElement;
      const model = input.value.trim().slice(0, 120) || DEFAULT_MODEL;
      input.value = model;
      if (model === this.settings.model) return;
      this.settings.model = model;
      this.aiConsent.clear(); this.aiConsentEpoch++;
      const wasEnabled = this.settings.aiEnabled;
      this.settings.aiEnabled = false;
      this.cancelAi(); this.aiActionController?.abort(); clearGhost(this.view); this.persistSettings(); this.renderAiStatus();
      if (wasEnabled) this.toast('Model changed. Enable suggestions again after reviewing the new model.');
    });
    for (const id of ['#find-input', '#replace-input']) $(id).addEventListener('input', () => this.updateSearchQuery());
    $('#find-case').addEventListener('click', () => { this.findCase = !this.findCase; $('#find-case').setAttribute('aria-pressed', String(this.findCase)); this.updateSearchQuery(); });
    $('#find-regex').addEventListener('click', () => { this.findRegex = !this.findRegex; $('#find-regex').setAttribute('aria-pressed', String(this.findRegex)); this.updateSearchQuery(); });
    $('#find-next').addEventListener('click', () => { findNext(this.view); });
    $('#find-prev').addEventListener('click', () => { findPrevious(this.view); });
    $('#find-close').addEventListener('click', () => this.closeFind());
    $('#replace-one').addEventListener('click', () => { this.updateSearchQuery(); replaceNext(this.view); this.updateFindCount(); });
    $('#replace-all').addEventListener('click', () => { this.updateSearchQuery(); replaceAll(this.view); this.updateFindCount(); });
    $('#find-input').addEventListener('keydown', (event) => {
      const keyboard = event as KeyboardEvent;
      if (keyboard.key === 'Enter') { keyboard.preventDefault(); keyboard.shiftKey ? findPrevious(this.view) : findNext(this.view); }
    });
    window.addEventListener('beforeunload', (event) => {
      // Desktop close has its own per-document confirmation; avoid a second WebView prompt.
      if (!desktop && this.hasUnjournaledChanges()) { event.preventDefault(); event.returnValue = ''; }
      // A recording must not outlive the window, and consent must not survive a reload.
      this.resetDictationConsent();
    });
  }

  private async removeRecoveryCopy(): Promise<boolean> {
    try {
      const result = await saveSession(null);
      if (!result.saved) throw new Error('Could not remove recovery data.');
      await clearAllDrafts();
      this.recovery.clearSlots();
      this.pendingReview.clear();
      for (const doc of this.docs) {
        doc.journalKey = null; doc.journalCursor = null;
        doc.liveJournalId = null; doc.liveKey = null; doc.liveCursor = null; doc.liveSeq = -1;
      }
      this.sessionKey = '';
      this.recoveryCleanupFailed = false;
      this.recoveryBlocked = false;
      this.partialRecovery = false;
      this.recoveryFailed = false;
      return true;
    } catch {
      this.recoveryCleanupFailed = true;
      return false;
    } finally { this.renderRecoveryStatus(); this.renderStorageWarning(); }
  }

  private async toggleRecoveryEncryption(): Promise<void> {
    if (!desktop || this.recoveryOperationBusy || this.settingsReadFailed) return;
    this.recoveryOperationBusy = true;
    this.renderStorageWarning();
    try {
      const next = !this.settings.recoveryEncryption;
      if (next) {
        const ring = await this.ensureJournalKey();
        if (!ring) {
          this.toast('Could not load the Windows DPAPI sealing key. Recovery encryption was not enabled.');
          return;
        }
      }
      this.settings.recoveryEncryption = next;
      const persisted = this.persistSettings();
      // Force all dirty tabs to rewrite in the new encryption mode cleanly.
      for (const doc of this.docs) { doc.journalKey = null; doc.journalCursor = null; doc.liveKey = null; doc.liveCursor = null; }
      this.sessionKey = '';
      if (this.settings.recovery && !this.recoveryBlocked) {
        const ok = await this.flushRecovery();
        if (!ok) {
          this.toast('Could not rewrite recovery copies under the updated encryption setting.');
          return;
        }
      }
      this.toast(next
        ? (persisted ? 'Recovery drafts are now sealed with your Windows DPAPI key.' : 'Recovery encryption is on for this session.')
        : 'Recovery draft encryption turned off.');
    } finally {
      this.recoveryOperationBusy = false;
      this.applySettings();
    }
  }

  private async retryRecoveryCleanup(): Promise<void> {
    if (this.recoveryOperationBusy || this.settings.recovery || this.settingsReadFailed || !this.recoveryCleanupFailed) return;
    this.recoveryOperationBusy = true;
    this.renderStorageWarning();
    try {
      if (await this.removeRecoveryCopy()) {
        this.toast(this.settingsSaveFailed ? 'The recovery copy was removed, but the off setting may not persist.' : 'The old recovery copy was removed.');
      } else this.toast('Could not remove the old recovery copy. It may still contain text.');
    } finally { this.recoveryOperationBusy = false; this.renderStorageWarning(); }
  }

  private async toggleRecovery(): Promise<void> {
    if (this.recoveryOperationBusy || this.settingsReadFailed || (!this.settings.recovery && this.recoveryCleanupFailed)) return;
    this.recoveryOperationBusy = true;
    this.renderStorageWarning();
    try {
      if (this.settings.recovery && this.recoveryBlocked) {
        const choice = await this.confirm('Remove the old recovery copy?', 'Recovery is paused to protect stored data. Turning recovery off will try to delete the recovery copies, which may contain unsaved work. Save your current files first.', [
          { id: 'cancel', label: 'Cancel' }, { id: 'remove', label: 'Turn off and remove', style: 'danger' },
        ], 'RECOVERY NEEDS ATTENTION');
        if (choice !== 'remove') return;
      }
      this.settings.recovery = !this.settings.recovery;
      if (!this.settings.recovery) window.clearTimeout(this.recoveryTimer);
      const persisted = this.persistSettings();
      if (!this.settings.recovery) {
        if (await this.removeRecoveryCopy()) {
          this.toast(persisted ? 'Local recovery is off and the saved session was removed.' : 'Recovery is off for this session, but the off setting may not persist.');
        } else this.toast('Could not remove the old recovery copy. It may still contain text.');
      } else {
        const saved = await this.flushRecovery();
        if (saved && !persisted) this.toast('Recovery is on for this session, but the setting could not be saved.');
      }
    } finally {
      this.recoveryOperationBusy = false;
      this.applySettings();
    }
  }

  private onKey(event: KeyboardEvent): void {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const openTabMenu = $('#tab-context-menu');
    if (!openTabMenu.hidden && !document.querySelector('dialog[open]')) {
      const items = Array.from(openTabMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
      if (event.key === 'Escape') { event.preventDefault(); this.closeTabContextMenu(true); return; }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && items.length) {
        event.preventDefault();
        const next = menuMove(event.key, items.indexOf(document.activeElement as HTMLButtonElement), items.length);
        if (next !== null) items[next].focus();
        return;
      }
    }
    const openMenu = document.querySelector<HTMLElement>('[data-menu-panel]:not([hidden])');
    if (openMenu && !document.querySelector('dialog[open]')) {
      const name = openMenu.dataset.menuPanel;
      const trigger = document.querySelector<HTMLElement>(`[data-menu="${name}"]`);
      const items = Array.from(openMenu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
      if (event.key === 'Escape') { event.preventDefault(); this.closeMenus(); trigger?.focus(); return; }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) && items.length) {
        event.preventDefault();
        const next = menuMove(event.key, items.indexOf(document.activeElement as HTMLButtonElement), items.length);
        if (next !== null) items[next].focus();
        return;
      }
    }
    if (event.key === 'Escape') {
      if (document.querySelector('dialog[open]')) return;
      if (this.findOpen) { event.preventDefault(); this.closeFind(); return; }
      if (this.view && hasGhost(this.view)) { event.preventDefault(); clearGhost(this.view); this.renderAiStatus(); return; }
      if (this.settings.focus.zen) { event.preventDefault(); this.toggleFocus('zen'); return; }
      this.closeMenus(); this.closeTabContextMenu(); return;
    }
    if (document.querySelector('dialog[open]')) return;
    if (mod && event.shiftKey && event.code === 'Space') { event.preventDefault(); void this.requestAi(true); return; }
    if (mod && key === 'tab') {
      event.preventDefault(); const index = this.docs.findIndex((doc) => doc.id === this.activeId);
      const direction = event.shiftKey ? -1 : 1; this.switchDoc(this.docs[(index + direction + this.docs.length) % this.docs.length].id); return;
    }
    if (event.key === 'F8' && !mod) { event.preventDefault(); this.toggleFocus('focus'); return; }
    if (event.key === 'F9' && !mod) { event.preventDefault(); this.toggleFocus('typewriter'); return; }
    if (event.key === 'F11' && !mod) { event.preventDefault(); this.toggleFocus('zen'); return; }
    if (mod && event.altKey && key === 'n') { event.preventDefault(); event.stopPropagation(); this.openCapture(); return; }
    if (mod && event.altKey && key === 'd') { event.preventDefault(); event.stopPropagation(); this.openDailyNote(); return; }
    if (mod && event.altKey && key === 'b') { event.preventDefault(); event.stopPropagation(); this.toggleNotesPanel(); return; }
    if (mod && !event.altKey && (key === '+' || key === '=' || key === '-' || key === '_' || key === '0')) {
      event.preventDefault(); event.stopPropagation();
      this.zoom(key === '0' ? 'reset' : (key === '-' || key === '_') ? -(event.shiftKey ? 2 : 1) : event.shiftKey ? 2 : 1);
      return;
    }
    if (mod && event.shiftKey && event.code === 'KeyO') { event.preventDefault(); event.stopPropagation(); this.showTabOutline(); return; }
    if (mod && event.shiftKey && event.code === 'KeyM' && !event.altKey) { event.preventDefault(); event.stopPropagation(); this.toggleDictation(); return; }
    if (mod && event.shiftKey && /^Digit[1-6]$/u.test(event.code)) {
      event.preventDefault(); event.stopPropagation();
      this.runFormat(`heading-${event.code.slice(-1)}`);
      return;
    }
    if (mod && event.shiftKey && event.code === 'KeyQ') { event.preventDefault(); event.stopPropagation(); this.runFormat('quote'); return; }
    if (mod && event.shiftKey && event.code === 'KeyU') { event.preventDefault(); event.stopPropagation(); this.runFormat('bullets'); return; }
    if (mod && event.shiftKey && event.code === 'KeyD' && !event.altKey) { event.preventDefault(); event.stopPropagation(); this.runFormat('line-duplicate'); return; }
    if (mod && event.shiftKey && event.code === 'KeyK' && !event.altKey) { event.preventDefault(); event.stopPropagation(); this.runFormat('line-delete'); return; }
    if (event.altKey && !mod && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault(); event.stopPropagation();
      this.runFormat(event.key === 'ArrowUp' ? 'line-move-up' : 'line-move-down');
      return;
    }
    if (event.key === 'F3' && this.findOpen) { event.preventDefault(); event.shiftKey ? findPrevious(this.view) : findNext(this.view); return; }
    if (event.altKey && !mod && key === 'z') { event.preventDefault(); this.toggleWrap(); return; }
    if (!mod || event.altKey) return;
    const resolution = resolveEditorShortcut(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        // Ctrl+B means "bold" only where bold can exist: a Markdown note with a real selection.
        // Everywhere else it keeps its documented "toggle sidebar" behaviour.
        markdownBuffer: isMarkdownName(this.commandDoc(this.focusedPane()).name),
        hasSelection: (() => { const v = this.commandView(this.focusedPane()); return !!v && v.state.selection.main.from !== v.state.selection.main.to; })(),
      },
      this.settings.keybindings,
    );
    if (!resolution.shortcut) return;
    event.preventDefault(); event.stopPropagation();
    if (resolution.conflict) {
      const winnerLabel = COMMAND_ACTIONS[resolution.conflict.commands[0]].label;
      this.toast(this.tr('keybindings.conflict', { chord: resolution.conflict.chord, command: winnerLabel }));
    } else if (resolution.reservedConflict) {
      this.toast(`Built-in navigation kept for ${resolution.reservedConflict}.`);
    }
    if (resolution.shortcut.kind === 'format') this.runFormat(resolution.shortcut.format);
    // handleAction resolves the focused pane before closeMenus can move focus, so save/undo/
    // format shortcuts behave the same from the keyboard, toolbar and menus.
    else void this.handleAction(resolution.shortcut.action);
  }

  private bindBrowserDrop(): void {
    const overlay = $('#drop-overlay');
    window.addEventListener('dragover', (event) => {
      if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); overlay.hidden = false; }
    });
    window.addEventListener('dragleave', (event) => { if (!event.relatedTarget) overlay.hidden = true; });
    window.addEventListener('drop', (event) => {
      if (!event.dataTransfer?.files.length) return;
      event.preventDefault(); overlay.hidden = true;
      void (async () => {
        const failures: OpenFailure[] = [];
        for (const file of Array.from(event.dataTransfer!.files)) {
          try {
            if (file.size > MAX_FILE_BYTES) throw new Error(`This file is larger than the ${MAX_FILE_MIB} MiB safety limit.`);
            await this.addOpened({ name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), ref: { kind: 'download' } });
          } catch (error) { failures.push({ name: file.name, message: this.errorText(error) }); }
        }
        this.reportOpenFailures(failures);
      })();
    });
  }

  private async bindDesktop(): Promise<void> {
    const window = getCurrentWindow();
    await window.onCloseRequested(async (event) => {
      event.preventDefault(); // Must happen synchronously, before the first await.
      if (this.closing) return;
      if (this.recoveryOperationBusy) { this.toast('Please wait for the recovery setting to finish updating.'); return; }
      this.closing = true;
      try {
        if (this.settings.recovery && await this.flushRecovery() && !this.hasUnjournaledChanges()) { await window.destroy(); return; }
        for (const doc of [...this.docs]) {
          if (this.dirty(doc)) { this.switchDoc(doc.id); if (!(await this.confirmClose(doc))) return; }
        }
        await window.destroy();
      } catch (error) { this.toast(`Could not close the window: ${this.errorText(error)}`); }
      finally { this.closing = false; }
    });
    await getCurrentWebview().onDragDropEvent((event) => {
      const overlay = $('#drop-overlay');
      if (event.payload.type === 'enter') overlay.hidden = false;
      if (event.payload.type === 'leave') overlay.hidden = true;
      if (event.payload.type === 'drop') { overlay.hidden = true; void this.openNativePaths(event.payload.paths); }
    });
    await listen('wrytrove-open-files', () => { void this.openLaunchFiles(); });
    await this.openLaunchFiles();
  }
  private async openLaunchFiles(): Promise<void> {
    try { const paths = await invoke<string[]>('take_launch_files'); await this.openNativePaths(paths); }
    catch (error) { this.toast(`Could not open launch files: ${this.errorText(error)}`); }
  }
  private async openNativePaths(paths: string[]): Promise<void> {
    const failures: OpenFailure[] = [];
    for (const path of paths) {
      try { const file = await this.loadNativeForOpen(path); if (file) await this.addOpened(file); }
      catch (error) { failures.push({ name: path, message: this.errorText(error) }); }
    }
    this.reportOpenFailures(failures);
  }
}

const app = new WrytroveApp();
void app.start().catch((error) => {
  console.error(error);
  const message = `Wrytrove couldn't start: ${error instanceof Error ? error.message : String(error)}`;
  $('#startup-status').textContent = message;
  const toast = $('#toast'); toast.textContent = message; toast.hidden = false;
});
