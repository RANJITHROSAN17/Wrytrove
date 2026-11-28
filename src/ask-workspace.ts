import {
  ASK_MAX_DOCUMENT_BYTES,
  ASK_MAX_PASSAGES,
  chunkDocument,
  retrievePassages,
  type DocumentChunk,
} from './ask-document';

export const ASK_WORKSPACE_MAX_NOTES = 200;
export const ASK_WORKSPACE_MAX_TOTAL_BYTES = 2 * 1024 * 1024; // 2 MiB

export interface WorkspaceAskNote {
  readonly rootName: string;
  readonly relative: string;
  readonly name: string;
  readonly text: string;
  readonly revision?: number | null;
}

export interface WorkspacePassageMeta {
  readonly chunkId: string;
  readonly sourceId: string;
  readonly rootName: string;
  readonly relative: string;
  readonly name: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly sha256: string;
}

export interface WorkspaceRetrievalResult {
  readonly passages: readonly DocumentChunk[];
  readonly metadata: ReadonlyMap<string, WorkspacePassageMeta>;
  readonly searchedNotes: number;
  readonly skippedNotes: number;
  readonly truncated: boolean;
  readonly filesIncluded: readonly string[];
}

const encoder = new TextEncoder();

export async function retrieveWorkspacePassages(
  notes: readonly WorkspaceAskNote[],
  question: string,
  limit = ASK_MAX_PASSAGES,
): Promise<WorkspaceRetrievalResult> {
  const sorted = [...notes].sort(
    (a, b) => a.rootName.localeCompare(b.rootName) || a.relative.localeCompare(b.relative),
  );

  const candidateChunks: DocumentChunk[] = [];
  const rawMetaBySourceKey = new Map<string, Omit<WorkspacePassageMeta, 'chunkId'>>();
  let searchedNotes = 0;
  let skippedNotes = 0;
  let totalBytes = 0;
  let truncated = false;

  for (const note of sorted) {
    if (!note.text.trim()) continue;
    if (searchedNotes >= ASK_WORKSPACE_MAX_NOTES) {
      truncated = true;
      skippedNotes += 1;
      continue;
    }
    const noteBytes = encoder.encode(note.text).length;
    if (noteBytes > ASK_MAX_DOCUMENT_BYTES || totalBytes + noteBytes > ASK_WORKSPACE_MAX_TOTAL_BYTES) {
      skippedNotes += 1;
      if (totalBytes + noteBytes > ASK_WORKSPACE_MAX_TOTAL_BYTES) truncated = true;
      continue;
    }

    const sourceId = `${note.rootName}/${note.relative}`;
    let noteChunks: DocumentChunk[];
    try {
      noteChunks = await chunkDocument(note.text, {
        sourceId,
        sourceRevision: note.revision ?? null,
      });
    } catch {
      skippedNotes += 1;
      continue;
    }

    searchedNotes += 1;
    totalBytes += noteBytes;
    for (const chunk of noteChunks) {
      const globalKey = `${sourceId}#${chunk.chunkId}`;
      candidateChunks.push({ ...chunk, chunkId: globalKey });
      rawMetaBySourceKey.set(globalKey, {
        sourceId,
        rootName: note.rootName,
        relative: note.relative,
        name: note.name,
        lineStart: chunk.lineStart,
        lineEnd: chunk.lineEnd,
        sha256: chunk.sha256,
      });
    }
  }

  const hits = retrievePassages(candidateChunks, question, limit);
  const passages: DocumentChunk[] = [];
  const metadata = new Map<string, WorkspacePassageMeta>();
  const filesSet = new Set<string>();

  hits.forEach((hit, index) => {
    const chunkId = `chunk-${index + 1}`;
    const rawMeta = rawMetaBySourceKey.get(hit.chunk.chunkId);
    passages.push({ ...hit.chunk, chunkId });
    if (rawMeta) {
      metadata.set(chunkId, { ...rawMeta, chunkId });
      filesSet.add(rawMeta.sourceId);
    }
  });

  return {
    passages,
    metadata,
    searchedNotes,
    skippedNotes,
    truncated,
    filesIncluded: [...filesSet],
  };
}
