// Large-file editor benchmark (Phase 3, Batch 4).
//
// Browser-based, following scripts/benchmark-editor.mjs: timings use the page clock and
// every typed character is verified against the DOM. Covers the editable path (files up
// to the app's 20 MiB editable limit; larger files use the read-only viewer, which is
// covered by scripts/benchmark-large-file.mjs):
//   - many-lines document (~5 MiB): open-to-editable, end-of-document typing, jump-to-end
//   - long-line document (one 1 MB line): typing at the far end of the line
//   - multilingual document (CJK, emoji, combining marks, Arabic): typing after navigation
//   - sustained editing: 120 verified keystrokes with longtask accounting
//   - JS heap growth across open + sustained typing (performance.memory, Chromium)
//   - in-editor find: time from query entry to the first match highlight
//
// Run after `npm run build`. Exit code 1 on any verification failure.
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { platform, arch } from 'node:os';

const NEEDLE = 'WRYTROVE_NEEDLE_TAIL';
const TAIL_MARKER = 'TAIL-MARKER-42';
const manyLinesText = `${Array.from({ length: 120_000 }, (_, i) => `line ${i} wrytrove benchmark filler text`).join('\n')}\n${NEEDLE}\n`;
const longLineText = `${'a'.repeat(1_000_000)}${NEEDLE}\n`;
const multilingualLines = [
  '中文测试行：这是性能基准文本，包含全角标点。',
  'Emoji \U0001f331\U0001f680\U0001f30d and symbols \u2713 \u2014 measuring text entry.',
  'Combining marks: \u0065\u0301\u0065\u0301\u0065\u0301 \u0061\u0300\u0061\u0300\u0061\u0300 \u006f\u0302\u006f\u0302\u006f\u0302 (decomposed sequences).',
  'Arabic: \u0645\u0631\u062d\u0628\u0627 \u0628\u0627\u0644\u0639\u0627\u0644\u0645\u060c \u0647\u0640\u0640\u0627 \u0646\u0635 \u0627\u062e\u062a\u0628\u0627\u0631 \u0623\u062f\u0627\u0621.',
  'Mixed \u884c with English words and \u00fcn\u00efc\u00f6d\u00e9 characters.',
];
const multilingualText = `${Array.from({ length: 4_000 }, (_, i) => `${multilingualLines[i % multilingualLines.length]} ${i}`).join('\n')}\n${TAIL_MARKER}\n`;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? null;
const round1 = (value) => (value === null ? null : Math.round(value * 10) / 10);

/** Install the verified-keystroke measurer (same method as benchmark-editor.mjs). */
async function installTypingProbe(page) {
  await page.evaluate(() => {
    const editor = document.querySelector('#editor .cm-content');
    if (!editor) throw new Error('Editor content not found for typing probe.');
    const store = /** @type {any} */ (window);
    const probe = store.__typingProbe ??= { measures: [] };
    editor.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || event.key.length !== 1 || event.ctrlKey || event.metaKey) return;
      const start = performance.now();
      const before = editor.textContent ?? '';
      const observer = new MutationObserver(() => {
        const after = editor.textContent ?? '';
        if (after.length !== before.length + event.key.length) return;
        observer.disconnect();
        probe.measures.push(performance.now() - start);
      });
      observer.observe(editor, { subtree: true, characterData: true, childList: true });
    }, true);
  });
}

async function openFile(page, name, text) {
  await page.evaluate(() => performance.mark('open-start'));
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Control+o');
  await (await chooser).setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text, 'utf8') });
  await page.waitForFunction(
    (expected) => document.querySelector('#breadcrumb-file')?.textContent === expected
      && document.querySelector('#editor .cm-content')?.getAttribute('contenteditable') === 'true',
    name,
    { timeout: 30_000 },
  );
  return page.evaluate(() => {
    performance.mark('open-ready');
    return performance.measure('open', 'open-start', 'open-ready').duration;
  });
}

async function heapBytes(page) {
  return page.evaluate(() => {
    const memory = /** @type {any} */ (performance).memory;
    return memory ? Math.round(memory.usedJSHeapSize) : null;
  });
}

async function typeVerified(page, key, count, timeoutMs = 10_000) {
  const readMeasures = () => page.evaluate(() => /** @type {any} */ (window).__typingProbe?.measures ?? []);
  const before = (await readMeasures()).length;
  for (let i = 0; i < count; i += 1) {
    await page.keyboard.press(key);
    await page.waitForFunction(
      (expected) => (/** @type {any} */ (window).__typingProbe?.measures.length ?? 0) === expected,
      before + i + 1,
      { timeout: timeoutMs },
    );
  }
  return (await readMeasures()).slice(before);
}

async function freshPage(browser, origin) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Production Chromium offers showOpenFilePicker, which Playwright cannot drive as a
  // filechooser event. Hide it (as the e2e suite's fresh() does) so opening uses the
  // <input type="file"> fallback; the decoded-document path measured afterwards is the same.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showOpenFilePicker', { value: undefined });
  });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await page.locator('#app:not([inert]) #editor .cm-content').waitFor({ timeout: 15_000 });
  return { page, errors };
}

function assertNoPageErrors(errors) {
  if (errors.length) throw new Error(`Page error during scenario: ${errors[0]}`);
}

/** Open the find panel and time query entry to the first match highlight. */
async function measureFind(page, needle) {
  await page.keyboard.press('Control+f');
  await page.waitForSelector('.cm-search input[name="search"]', { timeout: 10_000 });
  return page.evaluate((value) => new Promise((resolve, reject) => {
    const searchInput = /** @type {HTMLInputElement | null} */ (document.querySelector('.cm-search input[name="search"]'));
    const editor = document.querySelector('#editor');
    if (!searchInput || !editor) { reject(new Error('Search panel or editor not found.')); return; }
    const start = performance.now();
    const observer = new MutationObserver(() => {
      if (!document.querySelector('#editor .cm-searchMatch')) return;
      observer.disconnect();
      resolve(performance.now() - start);
    });
    observer.observe(editor, { subtree: true, childList: true });
    searchInput.focus();
    searchInput.value = value;
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    setTimeout(() => reject(new Error('No search match highlight appeared.')), 15_000);
  }), needle);
}

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
try {
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing preview port.');
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const scenarios = {};

    // Many-lines editable document: open, jump to end, type at the end, heap growth.
    {
      const { page, errors } = await freshPage(browser, origin);
      const heapBefore = await heapBytes(page);
      const openMs = await openFile(page, 'many-lines.txt', manyLinesText);
      await page.locator('#editor .cm-content').click();
      await installTypingProbe(page);
      const jumpMs = await page.evaluate(() => new Promise((resolve, reject) => {
        const editor = document.querySelector('#editor .cm-content');
        const start = performance.now();
        editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', ctrlKey: true, bubbles: true, cancelable: true }));
        requestAnimationFrame(() => resolve(performance.now() - start));
        setTimeout(() => reject(new Error('Jump-to-end frame never fired.')), 10_000);
      }));
      const typing = await typeVerified(page, 'x', 10);
      const heapAfter = await heapBytes(page);
      scenarios.manyLines = {
        openMs: round1(openMs),
        jumpToEndFrameMs: round1(jumpMs),
        typingMedianMs: round1(median(typing)),
        typingMaxMs: round1(Math.max(...typing)),
        heapGrowthBytes: heapBefore !== null && heapAfter !== null ? heapAfter - heapBefore : null,
      };
      assertNoPageErrors(errors);
      await page.close();
    }

    // Long line: typing at the far end of a single 2 MB line.
    {
      const { page, errors } = await freshPage(browser, origin);
      const openMs = await openFile(page, 'long-line.txt', longLineText);
      await page.locator('#editor .cm-content').click();
      await installTypingProbe(page);
      await page.keyboard.press('Control+End');
      // Scrolling to the end of a very long line can take a while to lay out; let it settle.
      await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const typing = await typeVerified(page, 'x', 5, 30_000);
      scenarios.longLine = {
        openMs: round1(openMs),
        typingMedianMs: round1(median(typing)),
        typingMaxMs: round1(Math.max(...typing)),
      };
      assertNoPageErrors(errors);
      await page.close();
    }

    // Multilingual document: navigate within composed text, then type and verify.
    {
      const { page, errors } = await freshPage(browser, origin);
      const openMs = await openFile(page, 'multilingual.txt', multilingualText);
      await page.locator('#editor .cm-content').click();
      await installTypingProbe(page);
      // Caret to the very end of the document (after the tail marker); typing there
      // cannot disturb the marker, so its continued presence proves integrity.
      await page.keyboard.press('Control+End');
      const typing = await typeVerified(page, 'x', 5, 20_000);
      const needlePresent = await page.evaluate((marker) => (document.querySelector('#editor .cm-content')?.textContent ?? '').includes(marker), TAIL_MARKER);
      if (!needlePresent) throw new Error('Multilingual document lost its tail marker.');
      scenarios.multilingual = {
        openMs: round1(openMs),
        typingMedianMs: round1(median(typing)),
        typingMaxMs: round1(Math.max(...typing)),
      };
      assertNoPageErrors(errors);
      await page.close();
    }

    // Sustained editing + longtasks + in-editor find on the many-lines document.
    {
      const { page, errors } = await freshPage(browser, origin);
      await openFile(page, 'many-lines.txt', manyLinesText);
      await page.locator('#editor .cm-content').click();
      await page.evaluate(() => {
        const probe = /** @type {any} */ (window).__longTasks = { count: 0, maxMs: 0 };
        try {
          const observer = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              probe.count += 1;
              probe.maxMs = Math.max(probe.maxMs, entry.duration);
            }
          });
          observer.observe({ entryTypes: ['longtask'] });
        } catch { /* Longtask reporting is unavailable in some headless builds. */ }
      });
      const heapBefore = await heapBytes(page);
      await installTypingProbe(page);
      await page.keyboard.press('Control+End');
      const typing = await typeVerified(page, 'x', 120);
      const longTasks = await page.evaluate(() => /** @type {any} */ (window).__longTasks ?? { count: null, maxMs: null });
      const heapAfter = await heapBytes(page);
      const findMs = await measureFind(page, NEEDLE);
      assertNoPageErrors(errors);
      scenarios.sustainedEditing = {
        keystrokesVerified: typing.length,
        typingMedianMs: round1(median(typing)),
        typingP95Ms: round1([...typing].sort((a, b) => a - b)[Math.ceil(typing.length * 0.95) - 1]),
        typingMaxMs: round1(Math.max(...typing)),
        longTaskCount: longTasks.count,
        longTaskMaxMs: longTasks.count === null ? null : round1(longTasks.maxMs),
        heapGrowthDuringTypingBytes: heapBefore !== null && heapAfter !== null ? heapAfter - heapBefore : null,
        findFirstMatchMs: round1(findMs),
      };
      await page.close();
    }

    console.log(JSON.stringify({ platform: platform(), arch: arch(), chromium: browser.version(), scenarios }, null, 2));
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
