import type { Change } from 'diff';
import { reviewDiff, summarizeReviewDiff } from './change-review';

export function reorderTabs<T extends { id: string }>(docs: readonly T[], fromId: string, toIndex: number): T[] {
  const fromIndex = docs.findIndex((item) => item.id === fromId);
  if (fromIndex < 0) return [...docs];
  const clamped = Math.max(0, Math.min(docs.length - 1, Math.trunc(toIndex)));
  if (fromIndex === clamped) return [...docs];
  const next = [...docs];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(clamped, 0, moved);
  return next;
}

export function moveTabStep<T extends { id: string }>(docs: readonly T[], id: string, delta: -1 | 1): T[] {
  const index = docs.findIndex((item) => item.id === id);
  if (index < 0) return [...docs];
  return reorderTabs(docs, id, index + delta);
}

export function tabsToCloseOthers<T extends { id: string }>(docs: readonly T[], keepId: string): T[] {
  if (!docs.some((item) => item.id === keepId)) return [];
  return docs.filter((item) => item.id !== keepId);
}

export function tabsToCloseRight<T extends { id: string }>(docs: readonly T[], pivotId: string): T[] {
  const index = docs.findIndex((item) => item.id === pivotId);
  if (index < 0) return [];
  return docs.slice(index + 1);
}

export function chooseSplitDocId<T extends { id: string }>(
  docs: readonly T[],
  activeId: string,
  preferredId?: string | null,
): string | null {
  if (!docs.length) return null;
  if (preferredId && docs.some((doc) => doc.id === preferredId)) return preferredId;
  const activeIndex = docs.findIndex((doc) => doc.id === activeId);
  if (docs.length >= 2) {
    const fallbackIndex = activeIndex >= 0 ? (activeIndex + 1) % docs.length : 0;
    return docs[fallbackIndex].id;
  }
  return docs[0].id;
}

/**
 * Batch 2 (Phase 2): which editor pane a command should act on. Toolbar and menu clicks move
 * real keyboard focus to the button, so the live `hasFocus` flags alone cannot answer this for
 * those commands — the last pane that held editor focus is the fallback. Keyboard shortcuts
 * resolve through the same rule, where the live flags normally decide.
 */
export type EditorPane = 'primary' | 'secondary';

export interface CommandPaneInput {
  splitOpen: boolean;
  primaryHasFocus: boolean;
  splitHasFocus: boolean;
  lastPane: EditorPane;
}

export function resolveCommandPane(input: CommandPaneInput): EditorPane {
  if (input.splitOpen && input.splitHasFocus) return 'secondary';
  if (input.primaryHasFocus) return 'primary';
  // Neither pane holds focus (a toolbar/menu click is in progress): keep the pane the user was
  // last typing in, unless the split has since closed.
  return input.splitOpen ? input.lastPane : 'primary';
}

/** The document a pane-targeted command acts on: the split document for the secondary pane. */
export function resolveCommandDocId<T extends { id: string }>(
  docs: readonly T[],
  activeId: string,
  splitDocId: string | null,
  pane: EditorPane,
): string {
  if (pane === 'secondary' && splitDocId && docs.some((doc) => doc.id === splitDocId)) return splitDocId;
  return activeId;
}

/**
 * Batch 2: how a tab's unsaved work is currently protected, for tab/split indicators. `saved`
 * means the tab matches disk; `held-in-recovery` means a recovery draft for the current text
 * exists locally; `recovery-unavailable` means recovery should be holding the edits but cannot
 * (blocked or failed); plain `unsaved` covers recovery being off or the debounce not yet run.
 */
export type DocPersistence = 'saved' | 'held-in-recovery' | 'unsaved' | 'recovery-unavailable';

export interface DocPersistenceInput {
  dirty: boolean;
  recoveryEnabled: boolean;
  recoveryBlocked: boolean;
  recoveryFailed: boolean;
  /** A recovery draft matching the tab's current text/format is stored. */
  journaled: boolean;
}

export function describeDocPersistence(input: DocPersistenceInput): DocPersistence {
  if (!input.dirty) return 'saved';
  if (!input.recoveryEnabled) return 'unsaved';
  if (input.recoveryBlocked || input.recoveryFailed) return 'recovery-unavailable';
  return input.journaled ? 'held-in-recovery' : 'unsaved';
}

export const DOC_PERSISTENCE_LABELS: Record<DocPersistence, string> = {
  saved: 'Saved',
  'held-in-recovery': 'Held in local recovery',
  unsaved: 'Unsaved changes',
  'recovery-unavailable': 'Recovery unavailable — save your work',
};

export interface CompareSourceInput {
  id: string;
  name: string;
  dirty: boolean;
  text: string;
  savedText: string | null;
}

export interface CompareSourceOption {
  key: string;
  label: string;
  text: string;
}

export function buildCompareSources(docs: readonly CompareSourceInput[]): CompareSourceOption[] {
  const options: CompareSourceOption[] = [];
  for (const doc of docs) {
    options.push({
      key: `tab:${doc.id}`,
      label: doc.dirty ? `${doc.name} (unsaved tab)` : `${doc.name} (tab)`,
      text: doc.text,
    });
    if (doc.savedText !== null) {
      options.push({
        key: `saved:${doc.id}`,
        label: `${doc.name} (saved version)`,
        text: doc.savedText,
      });
    }
  }
  return options;
}

export interface CompareResult {
  identical: boolean;
  diff: Change[] | null;
  summary: { addedLines: number | null; removedLines: number | null; unchangedLines: number | null };
}

export function computeCompareView(leftText: string, rightText: string): CompareResult {
  const normalizedLeft = leftText.replace(/\r\n?/gu, '\n');
  const normalizedRight = rightText.replace(/\r\n?/gu, '\n');
  if (normalizedLeft === normalizedRight) {
    const lineCount = normalizedLeft ? normalizedLeft.split('\n').length : 0;
    return {
      identical: true,
      diff: [{ value: normalizedLeft, count: lineCount, added: false, removed: false }],
      summary: { addedLines: 0, removedLines: 0, unchangedLines: lineCount },
    };
  }
  const diff = reviewDiff(normalizedLeft, normalizedRight);
  return {
    identical: false,
    diff,
    summary: summarizeReviewDiff(diff),
  };
}
