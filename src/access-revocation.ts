// AUD-03: revocable folder access. These wrappers call the native commands that record a revoked
// folder and refuse native reads, writes and listings under it. Revoking a folder that an open
// document still uses must be deferred by the caller until the document closes.
import { invoke } from '@tauri-apps/api/core';

export const ACCESS_REVOKED = 'ACCESS_REVOKED';

/** Revoke a folder's access. Refused for paths that are relative or contain “..”. */
export function revokeFolderAccess(path: string): Promise<void> {
  return invoke<void>('access_revoke', { path });
}

/** Restore a folder's access after the user reopens it. */
export function restoreFolderAccess(path: string): Promise<void> {
  return invoke<void>('access_restore', { path });
}

/** Folders whose access is currently revoked. */
export function listRevokedFolders(): Promise<string[]> {
  return invoke<string[]>('access_revoked_list');
}

/**
 * True when a native error means access was refused because the folder was revoked.
 *
 * The marker can arrive as the whole message, as the prefix of a longer message, or wrapped in a
 * `cause` by a caller that re-threw. Matching only `startsWith` on the top-level string turned a
 * revoked folder into a generic "something failed" in the Move flow and the Access panel.
 */
export function isAccessRevokedError(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    const text = current instanceof Error ? current.message : typeof current === 'string' ? current : '';
    if (text.includes(ACCESS_REVOKED)) return true;
    current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : undefined;
  }
  return false;
}
