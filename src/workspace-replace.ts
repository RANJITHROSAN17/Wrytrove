import type { Change } from 'diff';
import { reviewDiff, summarizeReviewDiff } from './change-review';
import { decodeFile, encodeFile, sha256, type LineEnding, type TextEncoding } from './encoding';
import {
  MAX_SEARCH_FILE_BYTES,
  compileSearchMatcher,
  matchesFileFilters,
  parseFileFilters,
  readWorkspaceFile,
  replaceInText,
  walkWorkspace,
  type OpenSearchDocument,
  type SearchScope,
  type WalkProgress,
  type WorkspaceDirectory,
  type WorkspaceFile,
} from './workspace';

export const MAX_REPLACE_FILES = 100;

export interface PlannedFileReplace {
  key: string;
  kind: 'open' | 'file';
  label: string;
  docId?: string;
  revision?: number;
  root?: WorkspaceDirectory;
  file?: WorkspaceFile;
  originalText: string;
  nextText: string;
  expectedHash?: string;
  encoding?: TextEncoding;
  lineEnding?: LineEnding;
  replacements: number;
  diff: Change[] | null;
  diffSummary: { addedLines: number | null; removedLines: number | null; unchangedLines: number | null };
}

export interface WorkspaceReplacePlan {
  query: string;
  replacement: string;
  regex: boolean;
  caseSensitive: boolean;
  scope: SearchScope;
  items: PlannedFileReplace[];
  totalReplacements: number;
  skippedIssues: string[];
  filesConsidered: number;
  truncated: boolean;
  cancelled: boolean;
}

export interface PlanWorkspaceReplaceOptions {
  query: string;
  replacement: string;
  caseSensitive: boolean;
  regex?: boolean;
  extensions: string;
  scope: SearchScope;
  roots: readonly WorkspaceDirectory[];
  openDocs: readonly OpenSearchDocument[];
  /** Identify whether a workspace disk entry matches an open tab (`'dirty' | 'clean' | 'none'`). */
  openTabStateForFile?: (entry: WorkspaceFile) => Promise<'dirty' | 'clean' | 'none'> | 'dirty' | 'clean' | 'none';
  signal?: AbortSignal;
  onProgress?: (status: { considered: number; matchedFiles: number }) => void;
}

export async function planWorkspaceReplace(options: PlanWorkspaceReplaceOptions): Promise<WorkspaceReplacePlan> {
  const regex = !!options.regex;
  const matcher = compileSearchMatcher(options.query, { caseSensitive: options.caseSensitive, regex });
  const filters = parseFileFilters(options.extensions);
  if (options.replacement.includes('\0')) throw new Error('Replacement text cannot contain NUL characters.');
  if (options.replacement.length > 50_000) throw new Error('Replacement text exceeds 50,000 characters.');

  const items: PlannedFileReplace[] = [];
  const skippedIssues: string[] = [];
  let totalReplacements = 0;
  let filesConsidered = 0;
  let truncated = false;

  const pushIssue = (message: string): void => {
    if (skippedIssues.length < 30) skippedIssues.push(message);
  };

  if (options.scope === 'open' || options.scope === 'both') {
    for (const doc of options.openDocs) {
      if (options.signal?.aborted) break;
      // In "both" mode, clean disk-backed tabs are handled through the disk file pass so a file is never
      // planned twice; dirty or unsaved tabs are always replaced in memory without clobbering disk.
      if (options.scope === 'both' && !doc.dirty && doc.path) continue;
      if (!matchesFileFilters(doc.name, filters)) continue;
      if (doc.text.length > MAX_SEARCH_FILE_BYTES) {
        pushIssue(`${doc.displayPath || doc.name}: skipped because it exceeds the ${Math.round(MAX_SEARCH_FILE_BYTES / 1024 / 1024)} MiB limit.`);
        continue;
      }
      filesConsidered++;
      const { nextText, replacements } = replaceInText(doc.text, matcher, options.replacement);
      if (!replacements || nextText === doc.text) continue;
      if (items.length >= MAX_REPLACE_FILES) {
        truncated = true;
        pushIssue(`Stopped after ${MAX_REPLACE_FILES} matching files (safety limit).`);
        break;
      }
      const diff = reviewDiff(doc.text, nextText);
      items.push({
        key: `open:${doc.id}`,
        kind: 'open',
        label: doc.displayPath || doc.name,
        docId: doc.id,
        revision: doc.revision,
        originalText: doc.text,
        nextText,
        replacements,
        diff,
        diffSummary: summarizeReviewDiff(diff),
      });
      totalReplacements += replacements;
      options.onProgress?.({ considered: filesConsidered, matchedFiles: items.length });
    }
  }

  if (!truncated && !options.signal?.aborted && (options.scope === 'files' || options.scope === 'both') && options.roots.length > 0) {
    const progress: WalkProgress = await walkWorkspace(options.roots, async (entry, _state, sourceRoot) => {
      if (options.signal?.aborted) return false;
      if (!matchesFileFilters(entry.name, filters)) return;
      filesConsidered++;
      const tabState = options.openTabStateForFile ? await options.openTabStateForFile(entry) : 'none';
      if (tabState === 'dirty') {
        pushIssue(options.scope === 'both'
          ? `${entry.relative}: open tab has unsaved edits; disk file was skipped (open tab planned instead).`
          : `${entry.relative}: skipped on disk because unsaved edits are open in a tab.`);
        return;
      }
      try {
        const opened = await readWorkspaceFile(entry, MAX_SEARCH_FILE_BYTES);
        if (options.signal?.aborted) return false;
        const decoded = decodeFile(opened.bytes);
        const { nextText, replacements } = replaceInText(decoded.text, matcher, options.replacement);
        if (!replacements || nextText === decoded.text) return;
        if (items.length >= MAX_REPLACE_FILES) {
          truncated = true;
          pushIssue(`Stopped after ${MAX_REPLACE_FILES} matching files (safety limit).`);
          return false;
        }
        const rootIndex = options.roots.indexOf(sourceRoot);
        const expectedHash = await sha256(opened.bytes);
        const diff = reviewDiff(decoded.text, nextText);
        items.push({
          key: `file:${entry.kind === 'native' ? entry.path : `${rootIndex}:${sourceRoot.name}/${entry.relative}`}`,
          kind: 'file',
          label: options.roots.length > 1 ? `${sourceRoot.name}/${entry.relative}` : entry.relative,
          root: sourceRoot,
          file: entry,
          originalText: decoded.text,
          nextText,
          expectedHash,
          encoding: decoded.encoding,
          lineEnding: decoded.lineEnding,
          replacements,
          diff,
          diffSummary: summarizeReviewDiff(diff),
        });
        totalReplacements += replacements;
        options.onProgress?.({ considered: filesConsidered, matchedFiles: items.length });
      } catch (error) {
        pushIssue(`${entry.relative}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }, {
      signal: options.signal,
      onProgress: () => options.onProgress?.({ considered: filesConsidered, matchedFiles: items.length }),
    });
    if (progress.truncated) truncated = true;
    for (const issue of progress.issues) pushIssue(issue);
  }

  return {
    query: options.query,
    replacement: options.replacement,
    regex,
    caseSensitive: options.caseSensitive,
    scope: options.scope,
    items,
    totalReplacements,
    skippedIssues,
    filesConsidered,
    truncated,
    cancelled: !!options.signal?.aborted,
  };
}

export interface ApplyReplaceDeps {
  applyOpenReplace: (docId: string, expectedRevision: number, nextText: string) => Promise<void> | void;
  writeDiskReplace: (item: PlannedFileReplace, encodedBytes: Uint8Array) => Promise<void>;
  syncCleanOpenFile?: (item: PlannedFileReplace, encodedBytes: Uint8Array, nextText: string) => Promise<void> | void;
}

export interface ApplyReplaceOutcome {
  appliedFiles: number;
  appliedReplacements: number;
  wroteDiskFiles: boolean;
  failed: string[];
}

export async function applyWorkspaceReplacePlan(
  plan: WorkspaceReplacePlan,
  selectedKeys: ReadonlySet<string>,
  deps: ApplyReplaceDeps,
): Promise<ApplyReplaceOutcome> {
  let appliedFiles = 0;
  let appliedReplacements = 0;
  let wroteDiskFiles = false;
  const failed: string[] = [];

  for (const item of plan.items) {
    if (!selectedKeys.has(item.key)) continue;
    try {
      if (item.kind === 'open') {
        if (!item.docId || item.revision === undefined) throw new Error('Missing open tab reference.');
        await deps.applyOpenReplace(item.docId, item.revision, item.nextText);
      } else {
        const bytes = encodeFile(item.nextText, item.encoding ?? 'UTF-8', item.lineEnding ?? 'LF');
        await deps.writeDiskReplace(item, bytes);
        wroteDiskFiles = true;
        if (deps.syncCleanOpenFile) await deps.syncCleanOpenFile(item, bytes, item.nextText);
      }
      appliedFiles++;
      appliedReplacements += item.replacements;
    } catch (error) {
      failed.push(`${item.label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return { appliedFiles, appliedReplacements, wroteDiskFiles, failed };
}
