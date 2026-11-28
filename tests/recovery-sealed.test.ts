import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { generateJournalKey, type JournalKeyRing } from '../src/recovery-crypto';
import { chooseRestoreText } from '../src/recovery-journal';
import { clearAllDrafts, commitDraft, readRecoveryDrafts } from '../src/recovery-journal-store';
import { decideRestore } from '../src/recovery-review';
import { isValidSession } from '../src/storage';

afterEach(async () => {
  await clearAllDrafts();
});

describe('sealed recovery encryption round-trip', () => {
  it('stores sealed draft text while redacting plaintext from the snapshot', async () => {
    const keyRing: JournalKeyRing = {
      activeKeyId: 'k-1',
      keys: new Map([['k-1', await generateJournalKey()]]),
    };
    const result = await commitDraft({
      docId: 'doc-secret',
      pathToken: null,
      baseHash: null,
      sequence: 1,
      timestamp: 1000,
      encoding: 'UTF-8',
      lineEnding: 'LF',
      cursor: 5,
      text: 'TOP SECRET RECOVERY TEXT',
    }, keyRing);
    expect(result.saved).toBe(true);

    const snapshot = {
      version: 1 as const,
      activeId: 'doc-secret',
      documents: [{
        id: 'doc-secret', name: 'notes.md', path: 'C:\\notes.md',
        text: '', savedText: null, textRedacted: true,
        encoding: 'UTF-8' as const, savedEncoding: 'UTF-8' as const,
        lineEnding: 'LF' as const, savedLineEnding: 'LF' as const,
        mixedLineEndings: false, hash: null, selection: 0,
        languageOverride: null, sample: false, wasBrowserFile: false,
      }],
    };
    expect(isValidSession(snapshot)).toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain('TOP SECRET RECOVERY TEXT');

    // Without the DPAPI key ring, the sealed draft stays locked and refuses silent downgrade.
    const lockedRead = await readRecoveryDrafts(null);
    expect(lockedRead.locked).toHaveLength(1);
    expect(lockedRead.drafts).toHaveLength(0);

    // With the DPAPI key ring, the draft decrypts and overrides the redacted snapshot.
    const unlockedRead = await readRecoveryDrafts(keyRing);
    expect(unlockedRead.locked).toHaveLength(0);
    expect(unlockedRead.drafts).toHaveLength(1);
    expect(unlockedRead.drafts[0].text).toBe('TOP SECRET RECOVERY TEXT');
    expect(decideRestore(true, true, 'draft-newer')).toBe('draft');
    // Even if a redacted user deleted all text (`draft.text === ''`), `saved.textRedacted` flags differs=true.
    expect(chooseRestoreText('', { text: '' })).toBe('snapshot');
  });
});
