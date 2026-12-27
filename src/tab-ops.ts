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
