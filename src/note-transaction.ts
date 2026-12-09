export interface NoteFileSnapshot {
  readonly path: string;
  readonly content: string;
  readonly sha256: string;
  readonly readable?: boolean;
  readonly skipReason?: string;
}

export interface PlannedLinkEdit {
  /** Stable identity: `path:line:offset`, also used as the UI key. */
  readonly id: string;
  readonly sourcePath: string;
  /** 1-based line number, for the review list. */
  readonly line: number;
  /** Code-unit offset of the whole link token inside the file, so the executor never guesses. */
  readonly offset: number;
  readonly originalLink: string;
  readonly proposedLink: string;
  readonly expectedSha256: string;
  readonly ambiguous: boolean;
  accepted: boolean;
}

export interface SkippedNoteFile {
  readonly path: string;
  readonly reason: string;
}

export interface NoteMovePlan {
  readonly oldPath: string;
  readonly newPath: string;
  readonly sourceExpectedSha256: string;
  readonly sourceContent: string;
  readonly affectedLinks: PlannedLinkEdit[];
  readonly ambiguousLinks: PlannedLinkEdit[];
  readonly skippedFiles: SkippedNoteFile[];
}

function stemOf(path: string): string {
  const base = path.split('/').pop() ?? path;
  return base.replace(/\.md$/iu, '');
}

function dirOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut < 0 ? '' : path.slice(0, cut);
}

const NOTE_EXT = /\.(?:md|markdown|mdx|txt)$/iu;

function stripExt(path: string): string {
  return path.replace(NOTE_EXT, '');
}

/** Normalise `a/./b/../c` without touching the file system. */
function normalizePath(path: string): string {
  const absolute = path.startsWith('/');
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return (absolute ? '/' : '') + out.join('/');
}

function relativeFrom(fromDir: string, target: string): string {
  const from = fromDir ? fromDir.split('/') : [];
  const to = target.split('/');
  let shared = 0;
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared += 1;
  return [...from.slice(shared).map(() => '..'), ...to.slice(shared)].join('/') || target;
}

/**
 * Every link form that can point at a note, with the substring that has to change.
 *
 * A move used to rewrite only `[[wiki links]]`, so Markdown inline links (`[a](b.md)`), `note:`
 * links and reference definitions silently rotted: the note moved and the links became dead.
 */
interface LinkMatch {
  readonly start: number;
  readonly end: number;
  readonly target: string;
  readonly kind: 'wiki' | 'note' | 'path';
  readonly reference?: boolean;
}

const WIKI_LINK = /\[\[([^\]\n]{1,200})\]\]/gu;
const NOTE_LINK = /\]\(\s*<?note:([^)\s>]+)>?\s*(?:"[^"]*")?\s*\)/gu;
const PATH_LINK = /\]\(\s*<?([^)\s>]+?\.(?:md|markdown|mdx|txt))>?\s*(?:"[^"]*")?\s*\)/gu;
const REF_DEFINITION = /^(\s{0,3}\[[^\]\n]+\]:\s*)(<?)([^\s>]+\.(?:md|markdown|mdx|txt))(>?)\s*$/gmu;

/** Offset of the `[` that opens the inline link whose `](` sits at `closed`. */
function labelStart(content: string, closed: number): number {
  let depth = 0;
  for (let i = closed - 1; i >= 0; i -= 1) {
    const ch = content[i];
    if (ch === '\n') break;
    if (ch === ']') depth += 1;
    else if (ch === '[') {
      if (depth === 0) {
        // `![alt](…)` is an image; its label starts after the bang.
        return content[i - 1] === '!' ? i - 1 : i;
      }
      depth -= 1;
    }
  }
  return closed;
}

function findLinks(content: string): LinkMatch[] {
  const found: LinkMatch[] = [];
  for (const match of content.matchAll(WIKI_LINK)) {
    const inner = match[1];
    const pipe = inner.indexOf('|');
    const beforeAlias = pipe >= 0 ? inner.slice(0, pipe) : inner;
    const hash = beforeAlias.indexOf('#');
    const target = (hash >= 0 ? beforeAlias.slice(0, hash) : beforeAlias).trim();
    if (!target) continue;
    found.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length, target, kind: 'wiki' });
  }
  for (const match of content.matchAll(NOTE_LINK)) {
    const at = match.index ?? 0;
    const closed = content.lastIndexOf('](', at);
    if (closed < 0) continue;
    found.push({ start: labelStart(content, closed), end: at + match[0].length, target: match[1], kind: 'note' });
  }
  for (const match of content.matchAll(PATH_LINK)) {
    const at = match.index ?? 0;
    const closed = content.lastIndexOf('](', at);
    if (closed < 0) continue;
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) continue; // http:, mailto:, tag:, …
    found.push({ start: labelStart(content, closed), end: at + match[0].length, target, kind: 'path' });
  }
  for (const match of content.matchAll(REF_DEFINITION)) {
    const start = (match.index ?? 0) + match[1].length + (match[2] ? 1 : 0);
    const target = match[3];
    if (/^[a-z][a-z0-9+.-]*:/iu.test(target)) continue;
    found.push({ start, end: start + target.length, target, kind: 'path', reference: true });
  }
  return found.sort((a, b) => a.start - b.start);
}

function decodeTarget(target: string): string {
  try {
    return decodeURI(target);
  } catch {
    return target;
  }
}

/**
 * Does `target` (as written in `sourcePath`) point at `notePath`?
 *
 * Three spellings resolve to the same note and all of them have to be caught, because a move that
 * repairs only one of them leaves the others dead:
 *  - a wiki stem: `[[alpha]]`, `[[notes/alpha]]`, `[[notes/alpha.md]]`
 *  - a relative path from the linking file: `[x](../notes/alpha.md)`
 *  - a workspace-root path: `[x](/notes/alpha.md)`
 */
function resolvesTo(sourcePath: string, target: string, notePath: string, kind: 'wiki' | 'note' | 'path'): boolean {
  const decoded = decodeTarget(target).trim();
  if (!decoded) return false;
  if (kind === 'wiki') {
    const bare = stripExt(decoded);
    if (bare === stripExt(notePath)) return true;
    if (!bare.includes('/')) return bare === stripExt(notePath.split('/').pop() ?? '');
    return false;
  }
  if (kind === 'note') {
    // `note:` targets are produced from wiki links, so they keep wiki spelling.
    const bare = stripExt(decoded);
    const noteBare = stripExt(notePath);
    return bare === noteBare || (!bare.includes('/') && bare === (noteBare.split('/').pop() ?? ''));
  }
  if (decoded.startsWith('/')) return normalizePath(decoded.slice(1)) === notePath;
  const base = dirOf(sourcePath);
  return normalizePath(base ? `${base}/${decoded}` : decoded) === notePath;
}

/**
 * How the new location is spelled back into the linking file. A link that used the bare stem stays
 * a bare stem (`[[alpha]]` → `[[beta]]`); one that used a path keeps a path, so moving
 * `notes/alpha.md` to `archive/beta.md` rewrites `[[notes/alpha]]` to `[[archive/beta]]`.
 */
function replacementFor(kind: 'wiki' | 'note' | 'path', sourcePath: string, newPath: string, target: string): string {
  if (kind === 'wiki') {
    const bare = stripExt(newPath);
    return target.includes('/') || stripExt(target) !== (stripExt(target).split('/').pop() ?? '') ? bare : (bare.split('/').pop() ?? bare);
  }
  // `note:` links that came from `[[wiki]]` source keep the stem form so they stay readable.
  if (kind === 'note') return stripExt(newPath);
  // A root-absolute link stays root-absolute; only its path changes.
  if (target.startsWith('/')) return `/${newPath}`;
  const relative = relativeFrom(dirOf(sourcePath), newPath);
  // Keep the `./` the author wrote: `./alpha.md` becomes `./beta.md`, not `beta.md`.
  return target.startsWith('./') && !relative.startsWith('../') ? `./${relative}` : relative;
}

function lineOf(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i += 1) if (content[i] === '\n') line += 1;
  return line;
}

export function planNoteMoveTransaction(input: {
  oldPath: string;
  newPath: string;
  files: readonly NoteFileSnapshot[];
}): NoteMovePlan {
  const sourceFile = input.files.find((f) => f.path === input.oldPath);
  if (!sourceFile) {
    throw new Error(`Source note not found: ${input.oldPath}`);
  }
  if (input.oldPath === input.newPath) {
    throw new Error('Destination path must differ from source path.');
  }

  const oldStem = stemOf(input.oldPath);

  // Detect duplicate stems across readable files to flag ambiguous wikilinks.
  const stemCounts = new Map<string, number>();
  for (const f of input.files) {
    if (f.readable === false) continue;
    const s = stemOf(f.path).toLowerCase();
    stemCounts.set(s, (stemCounts.get(s) ?? 0) + 1);
  }
  const isStemAmbiguous = (stemCounts.get(oldStem.toLowerCase()) ?? 0) > 1;

  const affectedLinks: PlannedLinkEdit[] = [];
  const ambiguousLinks: PlannedLinkEdit[] = [];
  const skippedFiles: SkippedNoteFile[] = [];

  for (const file of input.files) {
    if (file.readable === false) {
      skippedFiles.push({ path: file.path, reason: file.skipReason ?? 'unreadable' });
      continue;
    }
    if (file.path === input.oldPath) continue;

    for (const link of findLinks(file.content)) {
      const pointsHere = resolvesTo(file.path, link.target, input.oldPath, link.kind);
      // A bare stem in a wiki link is ambiguous when several notes share it; those stay unchecked
      // unless the user opts in, because rewriting the wrong note's links is worse than none.
      const stemOnly = link.kind === 'wiki' && !link.target.includes('/');
      const isAmbiguous = stemOnly && isStemAmbiguous && pointsHere;
      if (!pointsHere) continue;
      const proposedTarget = replacementFor(link.kind, file.path, input.newPath, link.target);
      const original = file.content.slice(link.start, link.end);
      // Replace only the target substring, never the whole token: `[[a|Alias]]` must keep its alias
      // and `[text](../a.md "title")` must keep its label and title.
      const at = original.indexOf(link.target);
      const proposed = at < 0
        ? original
        : original.slice(0, at) + proposedTarget + original.slice(at + link.target.length);
      if (proposed === original) continue;
      const edit: PlannedLinkEdit = {
        id: `${file.path}:${lineOf(file.content, link.start)}:${link.start}`,
        sourcePath: file.path,
        line: lineOf(file.content, link.start),
        offset: link.start,
        originalLink: original,
        proposedLink: proposed,
        expectedSha256: file.sha256,
        ambiguous: isAmbiguous,
        accepted: !isAmbiguous,
      };
      affectedLinks.push(edit);
      if (edit.ambiguous) ambiguousLinks.push(edit);
    }
  }

  return {
    oldPath: input.oldPath,
    newPath: input.newPath,
    sourceExpectedSha256: sourceFile.sha256,
    sourceContent: sourceFile.content,
    affectedLinks,
    ambiguousLinks,
    skippedFiles,
  };
}

export const planNoteMove = planNoteMoveTransaction;

export interface NoteTransactionFs {
  readHash(path: string): Promise<string | null>;
  readContent(path: string): Promise<string | null>;
  stageWrite(path: string, content: string, expectedHash: string | null): Promise<void>;
  removeFile(path: string, expectedHash: string): Promise<void>;
  rebuildIndex(): Promise<void>;
}

export interface NoteTransactionResult {
  readonly status: 'committed' | 'aborted' | 'partial';
  readonly updatedFiles: readonly string[];
  readonly skippedAmbiguousCount: number;
  readonly reason?: string;
  readonly manualCopyPath?: string;
}

export async function executeNoteMoveTransaction(
  plan: NoteMovePlan,
  fs: NoteTransactionFs,
): Promise<NoteTransactionResult> {
  // 1. Pre-flight conflict checks before any mutation.
  const currentSourceHash = await fs.readHash(plan.oldPath);
  if (currentSourceHash !== plan.sourceExpectedSha256) {
    return {
      status: 'aborted',
      updatedFiles: [],
      skippedAmbiguousCount: plan.ambiguousLinks.filter((l) => !l.accepted).length,
      reason: 'Source note changed externally before transaction.',
      manualCopyPath: plan.oldPath,
    };
  }

  const destHash = await fs.readHash(plan.newPath);
  if (destHash !== null) {
    return {
      status: 'aborted',
      updatedFiles: [],
      skippedAmbiguousCount: plan.ambiguousLinks.filter((l) => !l.accepted).length,
      reason: `Destination already exists: ${plan.newPath}`,
      manualCopyPath: plan.oldPath,
    };
  }

  const acceptedEdits = plan.affectedLinks.filter((e) => e.accepted);
  const editsByFile = new Map<string, PlannedLinkEdit[]>();
  for (const edit of acceptedEdits) {
    const list = editsByFile.get(edit.sourcePath) ?? [];
    list.push(edit);
    editsByFile.set(edit.sourcePath, list);
  }

  for (const [sourcePath, edits] of editsByFile.entries()) {
    const actualHash = await fs.readHash(sourcePath);
    if (actualHash !== edits[0].expectedSha256) {
      return {
        status: 'aborted',
        updatedFiles: [],
        skippedAmbiguousCount: plan.ambiguousLinks.filter((l) => !l.accepted).length,
        reason: `Linked file changed externally: ${sourcePath}`,
        manualCopyPath: plan.oldPath,
      };
    }
  }

  // 2. Stage new path.
  await fs.stageWrite(plan.newPath, plan.sourceContent, null);
  const updatedFiles: string[] = [plan.newPath];

  // 3. Apply accepted link repairs.
  try {
    for (const [sourcePath, edits] of editsByFile.entries()) {
      const content = await fs.readContent(sourcePath);
      if (content === null) {
        throw new Error(`Unable to read ${sourcePath} during commit.`);
      }
      // Apply from the end of the file backwards so an earlier edit cannot shift the offsets of a
      // later one. Each edit is verified against the text it claims to replace; a mismatch aborts
      // instead of falling back to a whole-document string replace, which used to repair the *first*
      // occurrence of a link and silently leave the reviewed one alone.
      const sorted = [...edits].sort((a, b) => b.offset - a.offset);
      let next = content;
      for (const edit of sorted) {
        if (next.slice(edit.offset, edit.offset + edit.originalLink.length) !== edit.originalLink) {
          throw new Error(`Link moved while committing: ${edit.sourcePath}:${edit.line} (${edit.originalLink}).`);
        }
        next = next.slice(0, edit.offset) + edit.proposedLink + next.slice(edit.offset + edit.originalLink.length);
      }
      await fs.stageWrite(sourcePath, next, edits[0].expectedSha256);
      updatedFiles.push(sourcePath);
    }

    // 4. Remove old path only after all writes succeed.
    await fs.removeFile(plan.oldPath, plan.sourceExpectedSha256);

    // 5. Rebuild index only after commit.
    await fs.rebuildIndex();

    return {
      status: 'committed',
      updatedFiles,
      skippedAmbiguousCount: plan.ambiguousLinks.filter((l) => !l.accepted).length,
    };
  } catch (err) {
    return {
      status: 'partial',
      updatedFiles,
      skippedAmbiguousCount: plan.ambiguousLinks.filter((l) => !l.accepted).length,
      reason: err instanceof Error ? err.message : 'Transaction failed during link repair.',
      manualCopyPath: plan.oldPath,
    };
  }
}
