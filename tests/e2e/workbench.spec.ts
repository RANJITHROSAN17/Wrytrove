import { expect, test, type Page } from '@playwright/test';

async function freshProject(page: Page, multiRoot = false, inbox = false) {
  await page.addInitScript(({ multi, inbox }) => {
    type Handle = { kind: 'file' | 'directory'; name: string; [key: string]: unknown };
    const win = window as Window & { __projectWrites?: number; __projectCreates?: number; __inboxText?: () => string; __holdWrite?: boolean; __releaseWrite?: () => void; __failReadAfterWrite?: boolean; __createInboxAfterListing?: boolean; __holdIndexRead?: boolean; __releaseIndexRead?: () => void; __failIndexRead?: boolean; __setInboxText?: (text: string) => void; __directoryReads?: number; __fileReads?: Record<string, number> };
    win.__projectWrites = 0; win.__projectCreates = 0; win.__directoryReads = 0; win.__fileReads = {};
    const file = (name: string, initial: string): Handle => {
      let text = initial;
      if (name === 'Inbox.md') { win.__inboxText = () => text; win.__setInboxText = (value) => { text = value; }; }
      const handle: Handle = {
        kind: 'file', name,
        getFile: async () => { win.__fileReads![name] = (win.__fileReads![name] || 0) + 1; if (name === 'Inbox.md' && win.__holdIndexRead) await new Promise<void>((resolve) => { win.__releaseIndexRead = resolve; }); if (name === 'Inbox.md' && (win.__failIndexRead || (win.__failReadAfterWrite && win.__projectWrites))) throw new Error('Read blocked'); return new File([text], name); },
        isSameEntry: async (other: unknown) => other === handle,
        createWritable: async () => {
          let next = '';
          return { write: async (value: Uint8Array) => { next = new TextDecoder().decode(value); }, close: async () => { if (name === 'Inbox.md' && win.__holdWrite) await new Promise<void>((resolve) => { win.__releaseWrite = resolve; }); text = next; win.__projectWrites = (win.__projectWrites || 0) + 1; }, abort: async () => {} };
        },
      };
      return handle;
    };
    const dir = (name: string, entries: Handle[]): Handle => {
      const handle: Handle = {
        kind: 'directory', name,
        values: async function* () {
          win.__directoryReads!++;
          for (const entry of entries) yield entry;
          if (name === 'demo-project' && win.__createInboxAfterListing) {
            win.__createInboxAfterListing = false;
            entries.push(file('Inbox.md', 'Created by another writer'));
          }
        },
        isSameEntry: async (other: unknown) => other === handle,
        getFileHandle: async (child: string, options?: { create?: boolean }) => {
          const found = entries.find((entry) => entry.name === child);
          if (found && found.kind !== 'file') throw new DOMException('Wrong type', 'TypeMismatchError');
          if (found) return found;
          if (!options?.create) throw new DOMException('Not found', 'NotFoundError');
          const created = file(child, ''); entries.push(created); win.__projectCreates!++; return created;
        },
        getDirectoryHandle: async (child: string, options?: { create?: boolean }) => {
          const found = entries.find((entry) => entry.name === child);
          if (found && found.kind !== 'directory') throw new DOMException('Wrong type', 'TypeMismatchError');
          if (found) return found;
          if (!options?.create) throw new DOMException('Not found', 'NotFoundError');
          const created = dir(child, []); entries.push(created); win.__projectCreates!++; return created;
        },
        removeEntry: async (child: string) => {
          const idx = entries.findIndex((entry) => entry.name === child);
          if (idx < 0) throw new DOMException('Not found', 'NotFoundError');
          entries.splice(idx, 1);
        },
        resolve: async (target: Handle) => {
          const find = (node: Handle, path: string[]): string[] | null => {
            if (node === target) return path;
            const children = node.__entries as Handle[] | undefined;
            if (!children) return null;
            for (const child of children) { const result = find(child, [...path, child.name]); if (result) return result; }
            return null;
          };
          return find(handle, []);
        },
        __entries: entries,
      };
      return handle;
    };
    const root = dir('demo-project', [
      dir('src', [file('one.ts', 'first line\nNeedle first\nlast line'), file('two.ts', 'something\nneedle second'), file('shared.txt', 'source copy')]),
      dir('docs', [file('readme.md', 'needle in docs'), file('shared.txt', 'docs copy')]),
      dir('node_modules', [file('skip.ts', 'needle in dependencies')]),
      file('top.txt', 'some note'),
      ...(inbox ? [file('Inbox.md', 'Existing note')] : []),
    ]);
    const second = dir('docs-project', [file('guide.md', 'Needle from the other project'), dir('notes', [file('ideas.txt', 'other notes')])]);
    let pick = 0;
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => multi && pick++ === 1 ? second : root });
  }, { multi: multiRoot, inbox });
  await page.goto('/');
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
}

async function openFolder(page: Page) {
  await page.locator('#sidebar [data-action="open-folder"]').click();
  await expect(page.getByRole('heading', { name: 'Choose a folder?' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await expect(page.locator('#workspace-name')).toHaveText('demo-project');
  await expect(page.getByRole('button', { name: 'Expand folder src' })).toBeVisible();
}
async function openOne(page: Page) {
  await page.getByRole('button', { name: 'Expand folder src' }).click();
  await page.getByRole('button', { name: 'Open src/one.ts' }).click();
  await expect(page.locator('#breadcrumb-file')).toHaveText('one.ts');
}
async function reviewFromMenu(page: Page) {
  await page.locator('[data-menu="edit"]').click();
  await page.locator('[data-menu-panel="edit"] [data-action="review-change"]').click();
  await expect(page.getByRole('heading', { name: 'Preview a change' })).toBeVisible();
}

test('folder tree opens one tab per file, searches saved files and navigates to a result', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  await freshProject(page); await openFolder(page); await openOne(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('\nUnsaved addition');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
  await page.getByRole('button', { name: 'Open src/one.ts' }).click();
  await expect(page.locator('#file-count')).toHaveText('3');
  await expect(page.locator('.cm-content')).toContainText('Unsaved addition');

  await page.keyboard.press('Control+Shift+f');
  await expect(page.getByRole('heading', { name: 'Find in files' })).toBeVisible();
  await page.locator('#workspace-query').fill('needle');
  await page.locator('#workspace-filter').fill('.ts');
  await page.getByRole('button', { name: 'Search folder' }).click();
  await expect(page.locator('#workspace-search-status')).toContainText('Finished');
  await expect(page.locator('#workspace-search-results')).toContainText('src/one.ts:2:1');
  await expect(page.locator('#workspace-search-results')).toContainText('src/two.ts:2:1');
  await expect(page.locator('#workspace-search-results')).not.toContainText('node_modules');
  await expect(page.locator('#workspace-search-results')).not.toContainText('readme.md');
  await page.locator('#workspace-search-results button').filter({ hasText: 'src/one.ts' }).click();
  await expect(page.locator('#position')).toHaveText('Ln 2, Col 1');
  await expect(page.locator('#toast')).toContainText('saved file');
  await expect(page.locator('.cm-content')).toContainText('Unsaved addition');
  expect(errors).toEqual([]);
});

test('same-named files in different folders remain distinct and show their paths', async ({ page }) => {
  await freshProject(page); await openFolder(page);
  await page.getByRole('button', { name: 'Expand folder src' }).click();
  await page.getByRole('button', { name: 'Open src/shared.txt' }).click();
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' edited');
  await page.getByRole('button', { name: 'Expand folder docs' }).click();
  await page.getByRole('button', { name: 'Open docs/shared.txt' }).click();
  await expect(page.locator('.cm-content')).toContainText('docs copy');
  await expect(page.locator('#tabs')).toContainText('shared.txt · demo-project/src');
  await expect(page.locator('#tabs')).toContainText('shared.txt · demo-project/docs');
  await page.getByRole('button', { name: 'Open src/shared.txt' }).click();
  await expect(page.locator('.cm-content')).toContainText('source copy edited');
});

test('quick capture creates and appends exactly once while its first write is in flight', async ({ page }) => {
  await freshProject(page); await openFolder(page);
  await page.locator('[data-menu="notes"]').click();
  await page.locator('[data-menu-panel="notes"] [data-action="quick-capture"]').click();
  await page.locator('#capture-text').fill('A single captured thought');
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('#capture-submit')!;
    const event = new MouseEvent('click', { bubbles: true });
    button.dispatchEvent(event);
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect(page.locator('#toast')).toContainText('Captured to a new Inbox.md.');
  expect(await page.evaluate(() => (window as Window & { __projectCreates?: number }).__projectCreates)).toBe(1);
  expect(await page.evaluate(() => (window as Window & { __projectWrites?: number }).__projectWrites)).toBe(1);
});

async function startCapture(page: Page, text: string) {
  await page.locator('[data-menu="notes"]').click();
  await page.locator('[data-menu-panel="notes"] [data-action="quick-capture"]').click();
  await page.locator('#capture-text').fill(text);
  await page.locator('#capture-submit').click();
}

test('capture appends when the destination appears between the two lookups', async ({ page }) => {
  await freshProject(page); await openFolder(page);
  await page.evaluate(() => { (window as unknown as { __createInboxAfterListing: boolean }).__createInboxAfterListing = true; });
  await startCapture(page, 'One raced capture');
  await expect(page.locator('#capture-dialog')).not.toHaveAttribute('open', '');
  await expect(page.locator('#toast')).toHaveText('Captured to Inbox.md.');
  const text = await page.evaluate(() => (window as unknown as { __inboxText: () => string }).__inboxText());
  expect(text).toContain('Created by another writer');
  expect(text.match(/One raced capture/g)).toHaveLength(1);
  expect(await page.evaluate(() => (window as unknown as { __projectCreates: number }).__projectCreates)).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { __projectWrites: number }).__projectWrites)).toBe(1);
});

test('capture keeps an open browser draft and the next save detects the disk conflict', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.getByRole('button', { name: 'Open Inbox.md' }).click();
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' local draft');
  await startCapture(page, 'Captured thought');
  await expect(page.locator('#capture-dialog')).not.toHaveAttribute('open', '');
  await expect(page.locator('#toast')).toContainText('open tab was not updated');
  await expect(page.locator('.cm-content')).toContainText('Existing note local draft');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __inboxText: () => string }).__inboxText())).toContain('Captured thought');
  await page.keyboard.press('Control+s');
  await expect(page.getByRole('heading', { name: 'File changed on disk' })).toBeVisible();
  await page.locator('#confirm-actions').getByRole('button', { name: 'Cancel' }).click();
  expect(await page.evaluate(() => (window as unknown as { __inboxText: () => string }).__inboxText())).toContain('Captured thought');
});

test('capture preserves edits made while the append is in flight', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.getByRole('button', { name: 'Open Inbox.md' }).click();
  await page.evaluate(() => { (window as unknown as { __holdWrite: boolean }).__holdWrite = true; });
  await startCapture(page, 'Captured while editing');
  await expect.poll(() => page.evaluate(() => typeof (window as Window & { __releaseWrite?: () => void }).__releaseWrite)).toBe('function');
  await page.evaluate(() => document.querySelector<HTMLDialogElement>('#capture-dialog')!.close());
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' later draft');
  await page.evaluate(() => { (window as unknown as { __releaseWrite: () => void }).__releaseWrite(); });
  await expect(page.locator('#toast')).toContainText('open tab was not updated');
  await expect(page.locator('.cm-content')).toContainText('Existing note later draft');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __inboxText: () => string }).__inboxText())).toContain('Captured while editing');
});

test('a post-commit read failure does not offer an accidental capture retry', async ({ page }) => {
  await freshProject(page); await openFolder(page);
  await page.evaluate(() => { (window as unknown as { __failReadAfterWrite: boolean }).__failReadAfterWrite = true; });
  await startCapture(page, 'Saved despite read failure');
  await expect(page.locator('#capture-dialog')).not.toHaveAttribute('open', '');
  await expect(page.locator('#toast')).toContainText('Could not open or update the note view');
  expect(await page.evaluate(() => (window as unknown as { __projectWrites: number }).__projectWrites)).toBe(1);
  expect(await page.evaluate(() => (window as unknown as { __inboxText: () => string }).__inboxText())).toContain('Saved despite read failure');
});

test('quick open, go to line and the command palette work with keyboard shortcuts', async ({ page }) => {
  await freshProject(page); await openFolder(page);
  await page.keyboard.press('Control+p');
  await expect(page.getByRole('heading', { name: 'Quick open' })).toBeVisible();
  await expect(page.locator('#quick-status')).toContainText('indexed');
  await page.locator('#quick-input').fill('two.ts');
  await page.keyboard.press('Enter');
  await expect(page.locator('#breadcrumb-file')).toHaveText('two.ts');
  await page.keyboard.press('Control+g');
  await expect(page.getByRole('heading', { name: 'Go to line' })).toBeVisible();
  await page.locator('#goto-input').fill('2'); await page.keyboard.press('Enter');
  await expect(page.locator('#position')).toHaveText('Ln 2, Col 1');
  await page.keyboard.press('Control+Shift+p');
  await expect(page.getByRole('heading', { name: 'Command palette' })).toBeVisible();
  await page.locator('#command-input').fill('word wrap'); await page.keyboard.press('Enter');
  await expect(page.locator('#wrap-button')).toHaveAttribute('aria-pressed', 'true');
});

test('pasted changes require acceptance, do not save automatically, and undo as one isolated step', async ({ page }) => {
  await freshProject(page); await openFolder(page); await openOne(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('!');
  await page.keyboard.press('Control+a'); await reviewFromMenu(page);
  await page.locator('#review-after').fill('rejected replacement');
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.locator('.cm-content')).toContainText('Needle first');
  await expect(page.locator('.cm-content')).not.toContainText('rejected replacement');
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+a'); await reviewFromMenu(page);
  await page.locator('#review-after').fill('```ts\nreplacement\n```');
  await expect(page.locator('#review-status')).toContainText('fence');
  await page.getByRole('button', { name: 'Apply to selection' }).click();
  await expect(page.locator('.cm-content')).toContainText('```ts');
  await expect(page.locator('.cm-content')).toContainText('replacement');
  expect(await page.evaluate(() => (window as Window & { __projectWrites?: number }).__projectWrites)).toBe(0);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-content')).toContainText('Needle first');
  await expect(page.locator('.cm-content')).toContainText('last line!');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-content')).not.toContainText('last line!');
  expect(await page.evaluate(() => (window as Window & { __projectWrites?: number }).__projectWrites)).toBe(0);
});

test('a background edit invalidates a captured preview, even when selected text is unchanged', async ({ page }) => {
  await freshProject(page); await openFolder(page); await openOne(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End'); await reviewFromMenu(page);
  await page.locator('#review-after').fill('replacement line');
  await expect(page.locator('#review-apply')).toBeEnabled();
  // Simulate an external asynchronous editor transaction while the modal is open.
  await page.evaluate(() => {
    type TestView = { state: { doc: { length: number } }; dispatch: (transaction: { changes: { from: number; insert: string } }) => void };
    const content = document.querySelector('.cm-content') as HTMLElement & { cmTile: { root: { view: TestView } } };
    const view = content.cmTile.root.view;
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\nbackground edit' } });
  });
  await page.locator('#review-apply').click();
  await expect(page.locator('#review-status')).toContainText('changed or was closed');
  await expect(page.locator('#review-apply')).toBeDisabled();
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page.locator('.cm-content')).toContainText('first line');
  await expect(page.locator('.cm-content')).toContainText('background edit');
  await expect(page.locator('.cm-content')).not.toContainText('replacement line');
});

test('Arena browser workflow requires an explicit click, and API keys are not persisted or sent by the preview', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (req) => { if (req.url().includes('arena.ai')) external.push(req.url()); });
  await page.addInitScript(() => {
    const win = window as Window & { __openedArena?: string };
    window.open = ((url: string | URL | undefined) => { win.__openedArena = String(url); return {} as Window; }) as typeof window.open;
  });
  await freshProject(page); await openFolder(page); await openOne(page);
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+a');
  await page.locator('[data-menu="edit"]').click(); await page.locator('[data-menu-panel="edit"] [data-action="arena"]').click();
  await expect(page.getByRole('heading', { name: 'Arena & change review' })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __openedArena?: string }).__openedArena)).toBeUndefined();
  await page.getByRole('button', { name: 'Open Arena in browser' }).click();
  expect(await page.evaluate(() => (window as Window & { __openedArena?: string }).__openedArena)).toBe('https://arena.ai/agent');
  await page.getByRole('button', { name: /API key Optional desktop integration/ }).click();
  await page.locator('#arena-key').fill('private-test-key');
  await page.locator('#arena-instruction').fill('Improve this');
  await page.getByRole('button', { name: 'Capture selection' }).click();
  await expect(page.locator('#arena-selection')).toHaveValue('first line\nNeedle first\nlast line');
  await page.getByRole('button', { name: 'Send to Arena', exact: true }).click();
  await expect(page.locator('#arena-status')).toContainText('desktop app');
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  expect(stored).not.toContain('private-test-key');
  await page.getByRole('button', { name: 'Close Arena tools' }).click();
  await expect(page.locator('#arena-key')).toHaveValue('');
  expect(external).toEqual([]);
});

test('a failed recent-path opt-out is visible and can be cleared after storage recovers', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('wrytrove.settings.v1', JSON.stringify({ rememberRecent: true, recentFiles: ['C:\\private\\note.txt'] }));
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'wrytrove.settings.v1' && (window as Window & { __failPreferences?: boolean }).__failPreferences) throw new DOMException('Storage full', 'QuotaExceededError');
      return write.call(this, key, value);
    };
  });
  await page.goto('/');
  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Remember recent files' })).toHaveAttribute('aria-checked', 'true');
  await page.evaluate(() => { (window as Window & { __failPreferences?: boolean }).__failPreferences = true; });
  await page.getByRole('switch', { name: 'Remember recent files' }).click();
  await expect(page.locator('#settings-storage-message')).toContainText('Recent file paths could not be cleared');
  expect(await page.evaluate(() => localStorage.getItem('wrytrove.settings.v1'))).toContain('private');
  await page.evaluate(() => { (window as Window & { __failPreferences?: boolean }).__failPreferences = false; });
  await page.getByRole('button', { name: 'Clear recent files' }).click();
  await expect(page.locator('#settings-storage-message')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('wrytrove.settings.v1'))).not.toContain('private');
});

test('multi-folder workspace adds and removes roots without deleting files and searches across roots', async ({ page }) => {
  await freshProject(page, true); await openFolder(page);
  await page.getByRole('button', { name: 'Add folder to workspace' }).click();
  await expect(page.getByRole('heading', { name: 'Add a folder?' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await expect(page.locator('#workspace-name')).toHaveText('WORKSPACE · 2 FOLDERS');
  await expect(page.getByRole('button', { name: 'Collapse project folder demo-project' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse project folder docs-project' })).toBeVisible();
  await page.keyboard.press('Control+Shift+f');
  await page.locator('#workspace-query').fill('needle');
  await page.getByRole('button', { name: 'Search folder' }).click();
  await expect(page.locator('#workspace-search-status')).toContainText('Finished');
  await expect(page.locator('#workspace-search-results')).toContainText('demo-project/src/one.ts');
  await expect(page.locator('#workspace-search-results')).toContainText('docs-project/guide.md');
  await page.locator('#workspace-query').fill('something else');
  await expect(page.locator('#workspace-search-results button')).toHaveCount(0);
  await expect(page.locator('#workspace-search-status')).toContainText('Search changed');
  await page.getByRole('button', { name: 'Close folder search' }).click();
  await page.keyboard.press('Control+p');
  await page.locator('#quick-input').fill('docs-project/guide');
  await expect(page.locator('#quick-results')).toContainText('docs-project/guide.md');
  await page.locator('#quick-results button').first().click();
  await expect(page.locator('.cm-content')).toContainText('Needle from the other project');
  await page.getByRole('button', { name: 'Remove folder docs-project from workspace' }).click();
  await expect(page.locator('#workspace-name')).toHaveText('demo-project');
  await expect(page.locator('.cm-content')).toContainText('Needle from the other project');
  expect(await page.evaluate(() => (window as Window & { __projectWrites?: number }).__projectWrites)).toBe(0);
  await page.getByRole('button', { name: 'Add folder to workspace' }).click();
  await page.getByRole('button', { name: 'Choose folder', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('already in the workspace');
  await expect(page.locator('#workspace-name')).toHaveText('demo-project');
});

test('create file and folder explicitly inside a selected directory, with collisions and unsafe names refused', async ({ page }) => {
  await freshProject(page); await openFolder(page);
  await page.getByRole('button', { name: 'Expand folder src' }).click();
  await page.getByRole('button', { name: 'Create a file or folder in src' }).click();
  await expect(page.getByRole('heading', { name: 'Create an item' })).toBeVisible();
  await page.locator('#workspace-create-name').fill('../escape.ts');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#workspace-create-status')).toContainText('valid filename');
  expect(await page.evaluate(() => (window as Window & { __projectCreates?: number }).__projectCreates)).toBe(0);
  await page.locator('#workspace-create-name').fill('new.ts');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#breadcrumb-file')).toHaveText('new.ts');
  await expect(page.getByRole('button', { name: 'Open src/new.ts' })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __projectCreates?: number }).__projectCreates)).toBe(1);
  await page.getByRole('button', { name: 'Create a file or folder in demo-project' }).click();
  await page.locator('#workspace-create-kind').selectOption('directory');
  await page.locator('#workspace-create-name').fill('lib');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand folder lib' })).toBeVisible();
  await page.getByRole('button', { name: 'Create a file or folder in demo-project' }).click();
  await page.locator('#workspace-create-name').fill('top.txt');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(page.locator('#workspace-create-status')).toContainText('already exists');
  expect(await page.evaluate(() => (window as Window & { __projectCreates?: number }).__projectCreates)).toBe(2);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Open top.txt' }).click();
  await expect(page.locator('.cm-content')).toContainText('some note');
});

test('compact workspace keeps tree and open-file headings separate and scrollable', async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 500 });
  await freshProject(page); await openFolder(page);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+n');
  const boxes = await page.evaluate(() => {
    const rect = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: r.height }; };
    return { add: rect('.new-primary'), section: rect('#workspace-section'), tree: rect('#workspace-tree'), heading: rect('.open-files-heading'), list: rect('#file-list') };
  });
  expect(boxes.add.height).toBeGreaterThanOrEqual(35);
  expect(boxes.tree.height).toBeGreaterThanOrEqual(80);
  expect(boxes.section.bottom).toBeLessThanOrEqual(boxes.heading.top + 1);
  expect(boxes.heading.bottom).toBeLessThanOrEqual(boxes.list.top + 1);
  expect(boxes.list.height).toBeGreaterThanOrEqual(38);
  await page.locator('#file-list').scrollIntoViewIfNeeded();
  await expect(page.locator('#file-list')).toBeVisible();
});


test('partial note scans retain known records and warn in both tags and links', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.evaluate(() => (window as any).__setInboxText('#remember [[readme]]'));
  await page.locator('#notes-chip').click();
  await page.locator('#notes-tab-tags').click();
  await expect(page.locator('#all-tags')).toContainText('#remember');
  await page.evaluate(() => { (window as any).__failIndexRead = true; });
  await page.locator('#workspace-refresh').click();
  await expect(page.locator('#index-status')).toContainText('Inbox.md: Read blocked');
  await expect(page.locator('#all-tags')).toContainText('#remember');
  await page.locator('#notes-tab-links').click();
  await expect(page.locator('#links-index-status')).toContainText('incomplete or out of date');
});

test('clearing or closing a workspace prevents an in-flight scan from publishing', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.evaluate(() => { (window as any).__holdIndexRead = true; });
  await page.locator('#notes-chip').click();
  await page.locator('#notes-tab-tags').click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseIndexRead)).toBe('function');
  await page.locator('[data-menu="notes"]').click();
  await page.locator('[data-menu-panel="notes"] [data-action="clear-index"]').click();
  await page.evaluate(() => { (window as any).__holdIndexRead = false; (window as any).__releaseIndexRead(); });
  await expect(page.locator('#index-status')).toContainText('Index cleared');
  await expect(page.locator('#all-tags')).toBeEmpty();
  await page.locator('#index-notes-button').click();
  await expect(page.locator('#index-status')).toContainText('indexed');
  await page.evaluate(() => { (window as any).__holdIndexRead = true; (window as any).__releaseIndexRead = undefined; });
  await page.locator('#workspace-refresh').click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseIndexRead)).toBe('function');
  await page.locator('#workspace-close').click();
  await page.evaluate(() => { (window as any).__holdIndexRead = false; (window as any).__releaseIndexRead(); });
  await expect(page.locator('#index-status')).toContainText('Open a folder first');
  await expect(page.locator('#all-tags')).toBeEmpty();
});


test('saving an indexed note updates tags and backlinks without walking other files', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.evaluate(() => (window as any).__setInboxText('#old'));
  await page.getByRole('button', { name: 'Open Inbox.md' }).click();
  await page.locator('#notes-chip').click(); await page.locator('#notes-tab-tags').click();
  await expect(page.locator('#all-tags')).toContainText('#old');
  const before = await page.evaluate(() => ({ dirs: (window as any).__directoryReads, readme: (window as any).__fileReads['readme.md'] }));
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' #new [[readme]]');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#all-tags')).toContainText('#new');
  const after = await page.evaluate(() => ({ dirs: (window as any).__directoryReads, readme: (window as any).__fileReads['readme.md'] }));
  expect(after).toEqual(before);
  await page.getByRole('button', { name: 'Expand folder docs' }).click();
  await page.getByRole('button', { name: 'Open docs/readme.md' }).click();
  await page.locator('#notes-tab-links').click();
  await expect(page.locator('#backlink-list')).toContainText('Inbox.md');
});

test('a failed incremental read retains the old note and reports its path until retry', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.evaluate(() => (window as any).__setInboxText('#old'));
  await page.getByRole('button', { name: 'Open Inbox.md' }).click();
  await page.locator('#notes-chip').click(); await page.locator('#notes-tab-tags').click();
  await expect(page.locator('#all-tags')).toContainText('#old');
  await page.evaluate(() => { (window as any).__failReadAfterWrite = true; });
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' #new');
  await page.keyboard.press('Control+s');
  await expect(page.locator('#index-status')).toContainText('Inbox.md: Read blocked');
  await expect(page.locator('#all-tags')).toContainText('#old');
  await expect(page.locator('#all-tags')).not.toContainText('#new');
  await page.evaluate(() => { (window as any).__failReadAfterWrite = false; });
  await page.locator('#index-notes-button').click();
  await expect(page.locator('#all-tags')).toContainText('#new');
});

test('closing a workspace while an incremental update is reading cannot repopulate it', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.getByRole('button', { name: 'Open Inbox.md' }).click();
  await page.locator('#notes-chip').click(); await page.locator('#notes-tab-tags').click();
  await expect(page.locator('#index-status')).toContainText('indexed');
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' #new');
  await page.evaluate(() => { (window as any).__holdWrite = true; });
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseWrite)).toBe('function');
  await page.evaluate(() => { (window as any).__holdIndexRead = true; (window as any).__releaseIndexRead = undefined; (window as any).__holdWrite = false; (window as any).__releaseWrite(); });
  await expect(page.locator('#toast')).toContainText('Saved Inbox.md');
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseIndexRead)).toBe('function');
  await page.locator('#workspace-close').click();
  await page.evaluate(() => { (window as any).__holdIndexRead = false; (window as any).__releaseIndexRead(); });
  await expect(page.locator('#index-status')).toContainText('Open a folder first');
  await expect(page.locator('#all-tags')).toBeEmpty();
});

test('an external edit during incremental verification is reported instead of publishing an older save', async ({ page }) => {
  await freshProject(page, false, true); await openFolder(page);
  await page.evaluate(() => (window as any).__setInboxText('#old'));
  await page.getByRole('button', { name: 'Open Inbox.md' }).click();
  await page.locator('#notes-chip').click(); await page.locator('#notes-tab-tags').click();
  await expect(page.locator('#all-tags')).toContainText('#old');
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' #saved');
  await page.evaluate(() => { (window as any).__holdWrite = true; });
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseWrite)).toBe('function');
  await page.evaluate(() => { (window as any).__holdIndexRead = true; (window as any).__releaseIndexRead = undefined; (window as any).__holdWrite = false; (window as any).__releaseWrite(); });
  await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseIndexRead)).toBe('function');
  await page.evaluate(() => { (window as any).__setInboxText('#external'); (window as any).__holdIndexRead = false; (window as any).__releaseIndexRead(); });
  await expect(page.locator('#index-status')).toContainText('Inbox.md: File changed again after the save');
  await expect(page.locator('#all-tags')).toContainText('#old');
  await expect(page.locator('#all-tags')).not.toContainText('#saved');
  await page.locator('#index-notes-button').click();
  await expect(page.locator('#all-tags')).toContainText('#external');
});

test('custom keybindings, locale RTL switching, ask-document zero-match, and reviewable note move', async ({ page }) => {
  await freshProject(page, false, true);
  // 1. Settings: locale switching (en -> ar RTL -> reload -> en LTR) and keybinding conflict/reset
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+,');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.locator('#setting-locale').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const saveInput = page.getByLabel('Save shortcut');
  await saveInput.fill('Ctrl+Shift+P');
  await saveInput.dispatchEvent('change');
  await expect(page.locator('#setting-keybindings-status')).toContainText('Ctrl+Shift+P');
  // A chord this app can never resolve is refused at the input instead of being stored inert.
  await saveInput.fill('F5');
  await saveInput.dispatchEvent('change');
  await expect(page.locator('#setting-keybindings-status')).toContainText('starts with Ctrl');
  await expect(page.getByLabel('Save shortcut')).toHaveValue('Ctrl+Shift+P');
  // Editing one row rebuilds the list; the field being edited must keep focus and its caret so the
  // next keystroke lands in it instead of vanishing into <body>.
  await saveInput.focus();
  await page.keyboard.type('Ctrl+Shift+J');
  await saveInput.dispatchEvent('change');
  await expect(page.getByLabel('Save shortcut')).toHaveValue('Ctrl+Shift+J');
  await expect(page.getByLabel('Save shortcut')).toBeFocused();
  await page.locator('#setting-keybindings-reset').click();
  await expect(page.getByLabel('Save shortcut')).toHaveValue('Ctrl+S');
  // Formerly built-in chords now have editable rows of their own.
  await expect(page.getByLabel('Close Tab shortcut')).toHaveValue('Ctrl+W');
  await expect(page.getByLabel('Quick Open shortcut')).toHaveValue('Ctrl+P');
  await page.locator('#setting-locale').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await page.getByRole('button', { name: 'Close settings' }).click();

  // 1b. Autosave writes a file that already has a location, and says so when it cannot.
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+,');
  await page.getByRole('switch', { name: 'Autosave' }).click();
  await expect(page.getByRole('switch', { name: 'Autosave' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.keyboard.press('Control+n');
  await page.keyboard.insertText('never saved anywhere');
  // An unsaved page has no destination, so autosave must explain itself rather than invent one.
  await expect(page.locator('#toast')).toContainText('Autosave needs a location', { timeout: 6000 });
  await page.keyboard.press('Control+,');
  await page.getByRole('switch', { name: 'Autosave' }).click();
  await expect(page.getByRole('switch', { name: 'Autosave' })).toHaveAttribute('aria-checked', 'false');
  await page.getByRole('button', { name: 'Close settings' }).click();

  // 2. Ask this document handles zero-match query locally without network requests
  await page.locator('[data-menu="edit"]').click();
  await page.locator('[data-menu-panel="edit"] [data-action="ai-ask"]').click();
  await page.locator('#ai-ask-question').fill('zzzznonexistentterm');
  await page.locator('#ai-ask-run').click();
  await expect(page.locator('#ai-ask-result')).toBeVisible();
  await expect(page.locator('#ai-ask-answer')).toHaveText('Not found in the sent scope.');

  // 3. Reviewable Move/Rename note previews and commits inside workspace
  await openFolder(page);
  await page.locator('[data-menu="notes"]').click();
  await page.locator('[data-menu-panel="notes"] [data-action="move-note"]').click();
  await expect(page.getByRole('heading', { name: 'Move or rename note' })).toBeVisible();
  await page.locator('#move-note-source').selectOption({ label: 'docs/readme.md' });
  await page.locator('#move-note-dest').fill('docs/moved-readme.md');
  await page.locator('#move-note-preview').click();
  await expect(page.locator('#move-note-plan')).toBeVisible();
  await page.locator('#move-note-commit').click();
  await expect(page.locator('#toast')).toContainText('docs/moved-readme.md');
});

test('workspace roots default to untrusted and surface explicit trust controls per root', async ({ page }) => {
  await freshProject(page);
  await openFolder(page);

  const badge = page.getByRole('button', { name: 'Workspace trust for demo-project: untrusted' });
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('Untrusted');

  await badge.click();
  await expect(page.getByRole('heading', { name: 'Workspace trust & external tools' })).toBeVisible();
  await expect(page.locator('#workspace-trust-list')).toContainText('demo-project · Untrusted');

  await page.getByRole('button', { name: 'Trust folder demo-project' }).click();
  await expect(page.getByRole('heading', { name: 'Trust folder “demo-project”?' })).toBeVisible();
  await page.locator('#confirm-actions').getByRole('button', { name: 'Trust folder', exact: true }).click();

  await expect(page.locator('#workspace-trust-list')).toContainText('demo-project · Trusted');
  await expect(page.getByRole('button', { name: 'Workspace trust for demo-project: trusted' })).toHaveText('Trusted');

  await page.getByRole('button', { name: 'Mark untrusted and revoke demo-project' }).click();
  await expect(page.locator('#workspace-trust-list')).toContainText('demo-project · Untrusted');
  await expect(page.getByRole('button', { name: 'Workspace trust for demo-project: untrusted' })).toHaveText('Untrusted');
  await page.locator('#workspace-trust-dialog .modal-actions button').click();

  // Removing and reopening the folder starts untrusted again.
  await page.getByRole('button', { name: 'Remove folder demo-project from workspace' }).click();
  await openFolder(page);
  await expect(page.getByRole('button', { name: 'Workspace trust for demo-project: untrusted' })).toBeVisible();
});

test('searches open tabs with regex without an open folder and jumps to matching tab and line', async ({ page }) => {
  await freshProject(page);
  await page.getByRole('tab', { name: /quick-notes\.md/ }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\ntoken_742 in draft note');

  await page.getByRole('tab', { name: /welcome\.py/ }).click();
  await expect(page.locator('#breadcrumb-file')).toHaveText('welcome.py');

  await page.locator('[data-menu="edit"]').click();
  await page.locator('[data-menu-panel="edit"] [data-action="find-all"]').click();
  await expect(page.getByRole('heading', { name: 'Find in files' })).toBeVisible();
  await expect(page.locator('#workspace-scope-open')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#workspace-regex').check();
  await page.locator('#workspace-query').fill('token_\\d{3}');
  await page.getByRole('button', { name: 'Search open tabs' }).click();

  await expect(page.locator('#workspace-search-results')).toContainText('quick-notes.md');
  await expect(page.locator('#workspace-search-results')).toContainText('Unsaved tab');
  await page.locator('#workspace-search-results button').filter({ hasText: 'quick-notes.md' }).click();
  await expect(page.locator('#breadcrumb-file')).toHaveText('quick-notes.md');
  await expect(page.locator('.cm-content')).toContainText('token_742 in draft note');
});

test('workspace find and replace previews diffs, updates open tabs undoably and writes saved folder files', async ({ page }) => {
  await freshProject(page);
  await openFolder(page);
  await openOne(page);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\nextra needle draft');

  await page.keyboard.press('Control+Shift+f');
  await expect(page.getByRole('heading', { name: 'Find in files' })).toBeVisible();
  await page.locator('#workspace-scope-both').click();
  await page.locator('#workspace-query').fill('needle');
  await page.locator('#workspace-replace').fill('target');
  await page.locator('#workspace-filter').fill('.ts');
  await page.locator('#workspace-replace-preview').click();

  await expect(page.locator('#workspace-replace-review')).toBeVisible();
  await expect(page.locator('#workspace-replace-summary')).toContainText('3 replacement(s) across 2 file(s)');
  await expect(page.locator('#workspace-replace-list')).toContainText('one.ts');
  await expect(page.locator('#workspace-replace-list')).toContainText('src/two.ts');
  await expect(page.locator('#workspace-replace-list')).not.toContainText('docs/readme.md');

  // Toggling per-file selection updates the apply action count live.
  const diskBox = page.locator('#workspace-replace-list .replace-card').filter({ hasText: 'src/two.ts' }).locator('input[type="checkbox"]');
  await diskBox.uncheck();
  await expect(page.locator('#workspace-replace-apply')).toHaveText('Apply to 1 file(s)');
  await diskBox.check();
  await expect(page.locator('#workspace-replace-apply')).toHaveText('Apply to 2 file(s)');

  await page.locator('#workspace-replace-apply').click();
  await expect(page.locator('#workspace-search-status')).toContainText('Applied 3 replacement(s) across 2 file(s)');
  await page.getByRole('button', { name: 'Close folder search' }).click();

  await expect(page.locator('.cm-content')).toContainText('target first');
  await expect(page.locator('.cm-content')).toContainText('extra target draft');

  // Open-tab replacement is a single undoable editor step.
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-content')).toContainText('Needle first');

  // Saved disk replacement persisted to src/two.ts.
  await page.keyboard.press('Control+Shift+f');
  await page.locator('#workspace-scope-files').click();
  await page.locator('#workspace-query').fill('target');
  await page.locator('#workspace-filter').fill('.ts');
  await page.getByRole('button', { name: 'Search folder' }).click();
  await expect(page.locator('#workspace-search-results')).toContainText('src/two.ts:2:1');
});

test('tab context menu reorders tabs, middle-click closes tabs, and compare dialog diffs baselines and tabs', async ({ page }) => {
  await freshProject(page);
  await page.keyboard.press('Control+n');
  await page.locator('.cm-content').click();
  await page.keyboard.insertText('scratch comparison text');
  await expect(page.locator('#file-count')).toHaveText('3');

  const firstTab = page.locator('#tabs [role="tab"]').nth(0);
  await expect(firstTab).toContainText('welcome.py');
  await firstTab.focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.locator('#tab-context-menu')).toBeVisible();
  await page.locator('#tab-context-menu [data-tab-action="move-right"]').click();
  await expect(page.locator('#tabs [role="tab"]').nth(1)).toContainText('welcome.py');

  // Middle-click closes a tab cleanly with dirty prompt when edited.
  await page.locator('#tabs [role="tab"]').filter({ hasText: 'Untitled' }).click({ button: 'middle' });
  await expect(page.getByRole('heading', { name: 'Save your changes?' })).toBeVisible();
  await page.locator('#confirm-actions').getByRole('button', { name: 'Don’t save' }).click();
  await expect(page.locator('#file-count')).toHaveText('2');

  // Modify welcome.py and compare against its saved baseline, then swap with quick-notes.md.
  await page.getByRole('tab', { name: /welcome\.py/ }).click();
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n# compare line');

  await page.locator('[data-menu="edit"]').click();
  await page.locator('[data-menu-panel="edit"] [data-action="compare-files"]').click();
  await expect(page.getByRole('heading', { name: 'Compare tabs or saved version' })).toBeVisible();
  await expect(page.locator('#compare-summary')).toContainText('+1 added');
  await expect(page.locator('#compare-diff')).toContainText('# compare line');

  const welcomeValue = await page.locator('#compare-right').inputValue();
  const notesValue = await page.locator('#compare-left option').filter({ hasText: 'quick-notes.md (tab)' }).getAttribute('value');
  await page.locator('#compare-left').selectOption(notesValue!);
  await page.locator('#compare-swap').click();
  await expect(page.locator('#compare-left')).toHaveValue(welcomeValue);
  await expect(page.locator('#compare-right')).toHaveValue(notesValue!);
});

test('split editor syncs same-tab and cross-tab edits and preserves focus on close', async ({ page }) => {
  await freshProject(page);
  await page.getByRole('button', { name: 'Toggle split editor' }).click();
  await expect(page.locator('#split-pane')).toBeVisible();
  await expect(page.locator('#split-button')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#split-editor .cm-content')).toContainText('A little space for big ideas');

  // Switch split pane to the same document (welcome.py) and edit in secondary pane.
  const activeTabOpt = await page.locator('#split-doc-select option').filter({ hasText: 'welcome.py' }).getAttribute('value');
  await page.locator('#split-doc-select').selectOption(activeTabOpt!);
  await page.locator('#split-editor .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n# split synced edit');
  await expect(page.locator('#editor .cm-content')).toContainText('# split synced edit');
  await expect(page.locator('#split-dirty')).toBeVisible();

  // Close split pane via toolbar button and confirm primary editor receives focus cleanly.
  await page.locator('#split-close').click();
  await expect(page.locator('#split-pane')).toBeHidden();
  await expect(page.locator('#editor .cm-content')).toBeFocused();
});

test('print and HTML export dialog previews safely with external resources disabled', async ({ page }) => {
  await freshProject(page);
  await page.getByRole('tab', { name: /quick-notes\.md/ }).click();
  await page.locator('#editor .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('\n\n[Unsafe](https://evil.example) <script>bad()</script>');

  await page.locator('[data-menu="file"]').click();
  await page.locator('[data-menu-panel="file"] [data-action="print-export"]').click();
  await expect(page.getByRole('heading', { name: 'Print / Export HTML' })).toBeVisible();
  await expect(page.locator('#export-preview')).toContainText('Unsafe');
  await expect(page.locator('#export-preview a')).toHaveCount(0);
  await expect(page.locator('#export-preview script')).toHaveCount(0);

  await page.locator('#export-as-markdown').uncheck();
  await expect(page.locator('#export-preview pre')).toContainText('[Unsafe](https://evil.example)');
  await page.locator('#export-dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('#export-dialog')).not.toHaveAttribute('open', '');
  await expect(page.locator('#editor .cm-content')).toBeFocused();
});

test('Ask your notes previews workspace scope and cloud provider cost details without sending', async ({ page }) => {
  await freshProject(page);
  await openFolder(page);
  await page.locator('.ai-top-button[data-action="ai"]').click();
  await expect(page.locator('#assistant-panel')).toBeVisible();

  await page.locator('#ai-ask-scope').selectOption('workspace');
  await page.locator('#ai-ask-provider').selectOption('arena');
  await expect(page.locator('#ai-ask-arena-fields')).toBeVisible();
  await page.locator('#ai-ask-question').fill('Where is the needle in docs?');

  await page.locator('#ai-ask-preview-btn').click();
  await expect(page.locator('#ai-ask-scope-preview')).toBeVisible();
  await expect(page.locator('#ai-ask-scope-list')).toContainText('Workspace notes');
  await expect(page.locator('#ai-ask-scope-list')).toContainText('https://api.arena.ai/v1/chat/completions');
  await expect(page.locator('#ai-ask-scope-list')).toContainText('UTF-8 bytes');
  await expect(page.locator('#ai-ask-scope-list')).toContainText('demo-project/docs/readme.md');
  await expect(page.locator('#ai-ask-status')).toContainText('Nothing was sent');

  await page.locator('#ai-ask-provider').selectOption('ollama');
  await expect(page.locator('#ai-ask-arena-fields')).toBeHidden();
  await expect(page.locator('#ai-ask-scope-preview')).toBeHidden();
});
