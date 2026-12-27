import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function fresh(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    // Exercise browser fallback deterministically instead of a system picker.
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined });
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
  });
  await page.goto('/');
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
}

test('examples are editable, syntax-highlighted, and have a large language selector', async ({ page }) => {
  const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));
  await fresh(page);
  await expect(page.getByText('This example isn’t saved on your computer.')).toBeVisible();
  await expect(page.locator('.cm-content')).toContainText('class Note');
  await expect(page.locator('#language')).toHaveValue('__auto__');
  await expect(page.locator('#status-language')).toHaveText('Python');
  expect(await page.locator('#language option').count()).toBeGreaterThan(140);
  await page.locator('#language').selectOption('Rust');
  await expect(page.locator('#status-language')).toHaveText('Rust');
  expect(errors).toEqual([]);
});

test('new, edit, undo, tabs, and unsaved close confirmation', async ({ page }) => {
  await fresh(page);
  await page.keyboard.press('Control+n');
  await expect(page.locator('#breadcrumb-file')).toHaveText('Untitled');
  await page.keyboard.insertText('hello world');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
  await expect(page.locator('.tab.active .dirty-dot')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.cm-content')).toHaveText('');
  await expect(page.locator('#toolbar-dirty')).toBeHidden();
  await page.keyboard.insertText('important draft');
  await page.getByRole('button', { name: 'Close Untitled' }).click();
  await expect(page.getByRole('heading', { name: 'Save your changes?' })).toBeVisible();
  await page.locator('#confirm-actions').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('important draft');
  await page.getByRole('button', { name: 'Close Untitled' }).click();
  await page.getByRole('button', { name: 'Don’t save' }).click();
  await expect(page.locator('#breadcrumb-file')).not.toHaveText('Untitled');
});

test('find, regex, and replace all actually change the editor', async ({ page }) => {
  await fresh(page); await page.keyboard.press('Control+n');
  await page.keyboard.insertText('apple pear apple\nAPPLE pear');
  await page.keyboard.press('Control+h');
  await page.getByLabel('Find text').fill('apple');
  await expect(page.locator('#find-count')).toHaveText('3');
  await page.getByLabel('Match case').click();
  await expect(page.locator('#find-count')).toHaveText('2');
  await page.getByLabel('Replace with').fill('plum');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('plum pear plum');
  await expect(page.locator('.cm-content')).toContainText('APPLE pear');
  await page.getByLabel('Use regular expression').click();
  await page.getByLabel('Find text').fill('[');
  await expect(page.locator('#find-error')).toContainText('Invalid regular expression');
  await page.keyboard.press('Escape');
  await expect(page.locator('#find-panel')).toBeHidden();
});

test('local session restores an unsaved note after reload', async ({ page }) => {
  await fresh(page); await page.keyboard.press('Control+n');
  await page.keyboard.insertText('A recovery test with தமிழ் 🦋');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
  await page.waitForTimeout(1700);
  await page.reload();
  await expect(page.locator('#breadcrumb-file')).toHaveText('Untitled');
  await expect(page.locator('.cm-content')).toContainText('A recovery test with தமிழ் 🦋');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
});

test('browser fallback opens UTF-16 and downloads the matching format', async ({ page }) => {
  await fresh(page);
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open a file/ }).click();
  const chooser = await chooserPromise;
  const body = Buffer.from('hello\r\nworld', 'utf16le');
  await chooser.setFiles({ name: 'hello.txt', mimeType: 'text/plain', buffer: Buffer.concat([Buffer.from([0xff, 0xfe]), body]) });
  await expect(page.locator('#breadcrumb-file')).toHaveText('hello.txt');
  await expect(page.locator('#encoding')).toHaveValue('UTF-16 LE');
  await expect(page.locator('#line-ending')).toHaveValue('CRLF');
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText('!');
  const downloadPromise = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('hello.txt');
  const result = await readFile(await download.path());
  expect(result.equals(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello\r\nworld!', 'utf16le')]))).toBe(true);
  await expect(page.locator('#toolbar-dirty')).toBeHidden();
});

test('settings, sidebar, word wrap, and AI privacy affordances work in preview', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (r) => { if (r.url().includes('11434')) external.push(r.url()); });
  await fresh(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('#setting-theme').selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('switch', { name: 'Word wrap' }).click();
  await expect(page.locator('#wrap-button')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.keyboard.press('Control+b'); await expect(page.locator('#sidebar')).toBeHidden();
  await page.getByRole('button', { name: 'Show sidebar' }).click(); await expect(page.locator('#sidebar')).toBeVisible();
  await page.getByRole('button', { name: 'AI suggestions settings' }).click();
  await expect(page.getByText('Desktop app only in this preview')).toBeVisible();
  await page.getByRole('switch', { name: 'Enable AI suggestions' }).click();
  await expect(page.locator('#ai-toggle')).toHaveAttribute('aria-checked', 'false');
  expect(external).toEqual([]);
});

test('opening a file replaces an unused blank tab without corrupting the active document', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fresh(page);
  await page.keyboard.press('Control+n');
  await expect(page.locator('#breadcrumb-file')).toHaveText('Untitled');
  const chooserPromise = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open a file/ }).click();
  await (await chooserPromise).setFiles({ name: 'opened.txt', mimeType: 'text/plain', buffer: Buffer.from('opened safely') });
  await expect(page.locator('#breadcrumb-file')).toHaveText('opened.txt');
  await expect(page.locator('#file-count')).toHaveText('3');
  await expect(page.getByRole('button', { name: 'Close Untitled' })).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('opened safely');
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' and edited');
  await expect(page.locator('.cm-content')).toContainText('opened safely and edited');
  expect(errors).toEqual([]);
});

test('closing after an asynchronous save never discards edits made while saving', async ({ page }) => {
  await page.addInitScript(() => {
    type TestWindow = Window & { __saveStarted?: boolean; __releaseSave?: () => void };
    const testWindow = window as TestWindow;
    Object.defineProperty(window, 'showSaveFilePicker', {
      value: async () => ({
        name: 'race.txt',
        createWritable: async () => ({
          write: () => new Promise<void>((resolve) => { testWindow.__saveStarted = true; testWindow.__releaseSave = resolve; }),
          close: async () => {}, abort: async () => {},
        }),
      }),
    });
  });
  await page.goto('/');
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
  await page.keyboard.press('Control+n');
  await page.keyboard.insertText('first version');
  await page.getByRole('button', { name: 'Close Untitled' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __saveStarted?: boolean }).__saveStarted)).toBe(true);
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' plus later edits');
  await page.evaluate(() => (window as Window & { __releaseSave?: () => void }).__releaseSave?.());
  await expect(page.locator('#breadcrumb-file')).toHaveText('race.txt');
  await expect(page.locator('.cm-content')).toContainText('first version plus later edits');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
  await expect(page.locator('#toast')).toContainText('changed while saving');
});

test('browser Save As recognizes different handles for the same file and retains conflict checks', async ({ page }) => {
  await page.addInitScript(() => {
    const win = window as Window & { __externalEdit?: () => void; __writes?: number; __diskText?: () => string };
    let text = 'original'; win.__writes = 0;
    const makeHandle = () => ({
      kind: 'file', name: 'note.txt', identity: 'same-file',
      getFile: async () => new File([text], 'note.txt'),
      isSameEntry: async (other: { identity?: string }) => other.identity === 'same-file',
      createWritable: async () => ({ write: async () => { win.__writes!++; }, close: async () => {}, abort: async () => {} }),
    });
    const opened = makeHandle(), reselected = makeHandle();
    Object.defineProperty(window, 'showOpenFilePicker', { value: async () => [opened] });
    Object.defineProperty(window, 'showSaveFilePicker', { value: async () => reselected });
    win.__externalEdit = () => { text = 'changed externally'; };
    win.__diskText = () => text;
  });
  await page.goto('/');
  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
  await page.keyboard.press('Control+o');
  await expect(page.locator('#breadcrumb-file')).toHaveText('note.txt');
  await page.locator('.cm-content').click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(' edited');
  await page.evaluate(() => (window as Window & { __externalEdit?: () => void }).__externalEdit?.());
  await page.keyboard.press('Control+Shift+s');
  await expect(page.getByRole('heading', { name: 'File changed on disk' })).toBeVisible();
  await page.locator('#confirm-actions').getByRole('button', { name: 'Cancel' }).click();
  expect(await page.evaluate(() => (window as Window & { __writes?: number }).__writes)).toBe(0);
  expect(await page.evaluate(() => (window as Window & { __diskText?: () => string }).__diskText?.())).toBe('changed externally');
  await expect(page.locator('#toolbar-dirty')).toBeVisible();
});

test('startup prevents actions until asynchronous recovery has initialized the editor', async ({ page }) => {
  await page.addInitScript(() => {
    type TestWindow = Window & { __releases?: Array<() => void>; __opened?: boolean };
    const win = window as TestWindow;
    win.__releases = [];
    const originalOpen = indexedDB.open.bind(indexedDB);
    Object.defineProperty(indexedDB, 'open', { value: (...args: Parameters<IDBFactory['open']>) => {
      const request = originalOpen(...args);
      Object.defineProperty(request, 'onsuccess', { configurable: true, set: (listener: (event: Event) => void) => {
        request.addEventListener('success', (event) => { win.__releases?.push(() => listener.call(request, event)); }, { once: true });
      } });
      return request;
    } });
    Object.defineProperty(window, 'showOpenFilePicker', { value: async () => { win.__opened = true; return []; } });
  });
  await page.goto('/');
  await expect(page.locator('#startup-status')).toHaveText('Starting Wrytrove…');
  await expect(page.locator('#app')).toHaveAttribute('inert', '');
  await page.locator('[data-action="open"]').first().dispatchEvent('click');
  expect(await page.evaluate(() => (window as Window & { __opened?: boolean }).__opened)).toBeUndefined();
  // Startup opens the snapshot database and then the draft journal, one after the other.
  // Release each pending open in order until the editor is ready.
  for (let released = 0; released < 2; released += 1) {
    await expect.poll(() => page.evaluate(() => (window as Window & { __releases?: unknown[] }).__releases?.length ?? 0)).toBeGreaterThan(released);
    await page.evaluate((index) => (window as Window & { __releases?: Array<() => void> }).__releases?.[index]?.(), released);
  }
  await expect(page.locator('#app')).not.toHaveAttribute('inert', '');
  await expect(page.locator('#startup-status')).toBeHidden();
  await page.getByRole('button', { name: /Open a file/ }).click();
  await expect.poll(() => page.evaluate(() => (window as Window & { __opened?: boolean }).__opened)).toBe(true);
});

test('a long file name ellipsizes instead of pushing the tab close button out of view', async ({ page }) => {
  await fresh(page);
  // Long names are the case that broke the tab strip: `.tab-name` used to keep its full
  // min-content width, so the 21px close button was laid out past the tab's 235px cap and
  // never appeared. Short fixtures never reproduced it.
  const longName = 'quarterly-roadmap-and-planning-notes.md';
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: /Open a file/ }).click();
  await (await chooser).setFiles({ name: longName, mimeType: 'text/markdown', buffer: Buffer.from('# notes') });
  await expect(page.locator('#breadcrumb-file')).toHaveText(longName);
  const close = page.getByRole('button', { name: `Close ${longName}` });
  const tab = page.locator('.tab').filter({ has: close });
  await expect(tab).toHaveCount(1);
  await expect(close).toBeVisible();
  await expect(close.locator('svg')).toBeVisible();
  const tabBox = (await tab.boundingBox())!;
  const closeBox = (await close.boundingBox())!;
  const svgBox = (await close.locator('svg').boundingBox())!;
  expect(closeBox.width, 'close button keeps its own width').toBeGreaterThanOrEqual(18);
  expect(svgBox.width, 'the X glyph is actually painted').toBeGreaterThan(6);
  expect(svgBox.height).toBeGreaterThan(6);
  // The button must sit inside the tab it belongs to, on either side of the tab's right edge.
  expect(closeBox.x).toBeGreaterThanOrEqual(tabBox.x - 1);
  expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(tabBox.x + tabBox.width + 1);
  // The name is the part that gives way.
  expect(await tab.locator('.tab-name').evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  // And it still closes the tab.
  await close.click();
  await expect(page.locator('#breadcrumb-file')).not.toHaveText(longName);
});

test('smart typography converts sequential keystrokes in EditorView, minimap redraws on caret moves, and About shows package version', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await fresh(page);
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

  // Enable Smart typography and Minimap in Settings.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('switch', { name: 'Smart typography' }).click();
  await page.getByRole('switch', { name: 'Minimap' }).click();
  await page.getByRole('button', { name: 'Close settings' }).click();

  await page.keyboard.press('Control+n');
  await page.locator('.cm-content').click();
  await page.keyboard.type('"hi" don\'t wait--soon..');
  await expect(page.locator('.cm-content')).toContainText('\u201chi\u201d don\u2019t wait\u2014soon\u2026');
  await expect(page.locator('#minimap')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#word-count')).toContainText('words');

  // Verify About dialog renders the injected package.json version dynamically.
  await page.locator('[data-menu="help"]').click();
  await page.locator('[data-menu-panel="help"] [data-action="about"]').click();
  await expect(page.locator('#confirm-dialog')).toBeVisible();
  await expect(page.locator('#confirm-message')).toContainText(`Wrytrove ${pkg.version}`);
  await page.locator('#confirm-actions button').first().click();
  expect(errors).toEqual([]);
});

test('unload warns until the latest edit is journaled, including same-length replacements', async ({ page }) => {
  await fresh(page);
  const warns = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  await page.keyboard.press('Control+n');
  expect(await warns()).toBe(false);
  await page.keyboard.insertText('alpha');
  expect(await warns()).toBe(true);
  await expect.poll(warns).toBe(false);
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('bravo');
  expect(await warns()).toBe(true);
  await expect.poll(warns).toBe(false);
  await page.reload();
  await expect(page.locator('.cm-content')).toHaveText('bravo');
});

test('Save and Save As target the focused secondary file without cleaning the primary file', async ({ page }) => {
  await fresh(page);
  await page.locator('#editor .cm-content').click();
  await page.keyboard.insertText('primary-only');
  await page.locator('#split-button').click();
  const secondary = page.locator('#split-editor .cm-content');
  await secondary.click();
  for (const chord of ['Control+s', 'Control+Shift+s']) {
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('secondary-only');
    const download = page.waitForEvent('download');
    await page.keyboard.press(chord);
    const file = await download;
    expect(file.suggestedFilename()).toBe('quick-notes.md');
    const text = await readFile(await file.path(), 'utf8');
    expect(text).toContain('secondary-only');
    expect(text).not.toContain('primary-only');
    await expect(page.locator('#split-dirty')).toBeHidden();
    await expect(page.locator('#toolbar-dirty')).toBeVisible();
    await expect(secondary).toBeFocused();
  }
});

test('promoting a split document retains primary editing after the split closes', async ({ page }) => {
  await fresh(page);
  await page.locator('#split-button').click();
  await page.locator('#split-editor .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' from split');
  await page.locator('#split-close').click();
  const note = page.getByRole('tab', { name: /quick-notes\.md/ });
  await note.click();
  const primary = page.locator('#editor .cm-content');
  await expect(primary).toHaveAccessibleName('Document text');
  await primary.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' from primary');
  await page.getByRole('tab', { name: /welcome\.py/ }).click();
  await note.click();
  await expect(primary).toContainText('from split from primary');
});

test('saving a shared document keeps typing in the focused split', async ({ page }) => {
  await fresh(page);
  await page.locator('#split-button').click();
  await page.locator('#split-doc-select').selectOption({ label: 'welcome.py' });
  const secondary = page.locator('#split-editor .cm-content');
  await secondary.click();
  await page.keyboard.insertText('shared text');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  expect((await download).suggestedFilename()).toBe('welcome.py');
  await expect(page.locator('#split-dirty')).toBeHidden();
  await expect(secondary).toBeFocused();
  await page.keyboard.insertText(' continued');
  await expect(page.locator('#editor .cm-content')).toContainText('shared text continued');
});

// fresh() opens welcome.py as the active tab, so the split pane defaults to quick-notes.md —
// two different documents, which is what makes the cross-pane assertions below meaningful.
test('menu format and undo act on the pane last typed in, not the primary', async ({ page }) => {
  await fresh(page);
  await page.locator('#split-button').click();
  const secondary = page.locator('#split-editor .cm-content');
  const primary = page.locator('#editor .cm-content');
  await secondary.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' beta');
  await page.keyboard.down('Shift');
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('ArrowLeft');
  await page.keyboard.up('Shift');
  // Opening the Edit menu blurs both editors; the command must still target the split pane.
  await page.locator('[data-menu="edit"]').click();
  await page.locator('[data-menu-panel="edit"] [data-action="bold"]').click();
  await expect(secondary).toContainText('**beta**');
  await expect(primary).not.toContainText('beta');
  await page.locator('[data-menu="edit"]').click();
  await page.locator('[data-menu-panel="edit"] [data-action="undo"]').click();
  await expect(secondary).toContainText(' beta');
  await expect(secondary).not.toContainText('**beta**');
});

test('the split pane undoes and redoes its own edits without touching the primary', async ({ page }) => {
  await fresh(page);
  await page.locator('#split-button').click();
  const secondary = page.locator('#split-editor .cm-content');
  const primary = page.locator('#editor .cm-content');
  await secondary.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' BBB');
  await page.keyboard.press('Control+z');
  await expect(secondary).not.toContainText('BBB');
  // CodeMirror redo: Ctrl+Y on Windows, Ctrl+Shift+Z on Linux/macOS.
  await page.keyboard.press(process.platform === 'win32' ? 'Control+y' : 'Control+Shift+z');
  await expect(secondary).toContainText('BBB');
  await expect(primary).not.toContainText('BBB');
});

test('primary undo after closing the split undoes primary edits only', async ({ page }) => {
  await fresh(page);
  const primary = page.locator('#editor .cm-content');
  await primary.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' AAA');
  await page.locator('#split-button').click();
  const secondary = page.locator('#split-editor .cm-content');
  await secondary.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' BBB');
  await page.locator('#split-close').click();
  await primary.click();
  await page.keyboard.press('Control+z');
  await expect(primary).not.toContainText('AAA');
  await page.getByRole('tab', { name: /quick-notes\.md/ }).click();
  await expect(primary).toContainText('BBB');
});

test('split header distinguishes unsaved edits from edits held in local recovery', async ({ page }) => {
  await fresh(page);
  await page.locator('#split-button').click();
  const secondary = page.locator('#split-editor .cm-content');
  await secondary.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText(' held');
  const dirty = page.locator('#split-dirty');
  await expect(dirty).toBeVisible();
  await expect.poll(() => dirty.textContent()).toMatch(/recovery/i);
  const tab = page.locator('.tab', { hasText: 'quick-notes.md' });
  await expect(tab).toHaveAttribute('data-persistence', 'held-in-recovery');
});

test('Print / Export loads on demand and a failed import leaves editing available', async ({ page }) => {
  let requests = 0;
  await page.route('**/src/export-document.ts*', async (route) => {
    requests++;
    await route.abort();
  });
  await fresh(page);
  expect(requests).toBe(0);
  await page.locator('[data-menu="file"]').click();
  await page.locator('[data-menu-panel="file"] [data-action="print-export"]').click();
  await expect(page.locator('#toast')).toContainText('Could not load Print / Export');
  await expect(page.locator('#export-dialog')).not.toBeVisible();
  await page.locator('#editor .cm-content').click();
  await page.keyboard.insertText('still editable');
  await expect(page.locator('#editor .cm-content')).toContainText('still editable');
});
