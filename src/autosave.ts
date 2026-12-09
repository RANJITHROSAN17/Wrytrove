/**
 * When a background save is legitimate.
 *
 * Autosave is the one feature that writes to the user's disk without being asked, so the decision is
 * separated from the writing and kept deliberately narrow: only a file that already exists, that the
 * user has already chosen a destination for, and that does not need a question answered first.
 * Anything else keeps the old behaviour — the tab stays dirty until an explicit save.
 */

/** Idle time after the last edit before a background save is attempted. */
export const AUTOSAVE_DELAY_MS = 2_000;

/**
 * Largest buffer autosave will write. A background save must stay a few milliseconds of work; a
 * large file written on a timer is exactly when an editor is most likely to feel like it froze.
 */
export const AUTOSAVE_MAX_CHARS = 512 * 1_024;

/**
 * Why a background save would ask the user something.
 *
 * `saveDoc` is written for an explicit save: it confirms mixed line endings and offers a choice when
 * the file changed underneath. A timer must never open either — a modal appearing while someone
 * types steals their input, and the file-changed prompt is only honest when the document is in front
 * of the reader. These cases are therefore skipped, not answered.
 */
export type AutosaveNeedsInput = 'file-changed-on-disk';

export interface AutosaveDocState {
  /** Where the document would be written. `null` means it has never been saved anywhere. */
  readonly refKind: 'native' | 'browser' | 'download' | null;
  readonly dirty: boolean;
  readonly saving: boolean;
  /** A mixed-line-ending file needs the user to confirm normalization before it can be written. */
  readonly mixedLineEndings: boolean;
  readonly chars: number;
  /**
   * The tab already knows the file changed on disk (checked before the timer fires). Optional so
   * callers that cannot know yet are not forced to guess.
   */
  readonly diskChanged?: boolean;
}

export type AutosaveSkipReason =
  | 'clean'
  | 'saving'
  | 'unsaved-buffer'
  | 'download-only'
  | 'mixed-line-endings'
  | 'too-large'
  | 'file-changed-on-disk';

export interface AutosaveDecision {
  readonly save: boolean;
  /** Why autosave declined, or `null` when it may proceed. */
  readonly reason: AutosaveSkipReason | null;
}

const SAVE: AutosaveDecision = { save: true, reason: null };
const skip = (reason: AutosaveSkipReason): AutosaveDecision => ({ save: false, reason });

/**
 * Decide whether this document may be written in the background right now.
 *
 * Order matters only for the message the caller shows: the first blocking reason is the one a user
 * would want to read. `download` is excluded because writing a "copy" silently would create files
 * the user never asked for; an unsaved buffer is excluded because it has no destination.
 */
export function shouldAutosave(state: AutosaveDocState): AutosaveDecision {
  if (!state.dirty) return skip('clean');
  if (state.saving) return skip('saving');
  if (state.refKind === null) return skip('unsaved-buffer');
  if (state.refKind === 'download') return skip('download-only');
  if (state.mixedLineEndings) return skip('mixed-line-endings');
  // A background save cannot answer "the file changed on disk — overwrite, save a copy, or cancel?".
  // Skipping keeps the tab dirty and leaves that decision to an explicit save.
  if (state.diskChanged) return skip('file-changed-on-disk');
  if (state.chars > AUTOSAVE_MAX_CHARS) return skip('too-large');
  return SAVE;
}

/**
 * True when a document has never had a destination, so autosave can never help it and the user
 * should instead be nudged to choose one.
 */
export function autosaveNeedsDestination(state: AutosaveDocState): boolean {
  return state.dirty && state.refKind === null;
}
