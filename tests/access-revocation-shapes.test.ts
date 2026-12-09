import { describe, expect, it } from 'vitest';

/**
 * The access-revocation denial can arrive as a Tauri string, a JS Error, or a wrapped Error. The
 * panel and the Move flow branch on this predicate, so a false negative turns "this folder is
 * revoked, restore it in Settings" into "something failed, try again".
 */
describe('access revocation errors are recognised in every shape', () => {
  it('matches the native prefix in a string, an Error and a cause chain', async () => {
    const { isAccessRevokedError, ACCESS_REVOKED } = await import('../src/access-revocation');
    expect(isAccessRevokedError(`${ACCESS_REVOKED} C:\\notes`)).toBe(true);
    expect(isAccessRevokedError(new Error(`${ACCESS_REVOKED} C:\\notes`))).toBe(true);
    expect(isAccessRevokedError(new Error('wrapped', { cause: `${ACCESS_REVOKED} C:\\notes` }))).toBe(true);
    expect(isAccessRevokedError('disk full')).toBe(false);
    expect(isAccessRevokedError(null)).toBe(false);
    expect(isAccessRevokedError({})).toBe(false);
  });
});
