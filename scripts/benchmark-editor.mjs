// Run after npm run build. Timings use the page clock, excluding Playwright round trips.
import { chromium } from '@playwright/test';
import { preview } from 'vite';
import { platform, arch } from 'node:os';

const server = await preview({ preview: { host: '127.0.0.1', port: 0, open: false } });
try {
  const address = server.httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Missing preview port');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  try {
    const runs = [];
    for (let i = 0; i < 5; i++) {
      // A new context isolates HTTP cache, settings and IndexedDB between runs.
      const page = await browser.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.addInitScript(() => {
        const observer = new MutationObserver(() => {
          const editor = document.querySelector('#app:not([inert]) #editor .cm-content[contenteditable=true]');
          if (!editor) return;
          performance.mark('editor-ready');
          observer.disconnect();
          editor.addEventListener('keydown', event => {
            if (!(event instanceof KeyboardEvent) || event.key !== 'x') return;
            const start = performance.now();
            const before = editor.textContent ?? '';
            const change = new MutationObserver(() => {
              const after = editor.textContent ?? '';
              if (after !== 'x' + before) return;
              change.disconnect();
              performance.measure('key-to-dom', { start, end: performance.now() });
            });
            change.observe(editor, { subtree: true, characterData: true, childList: true });
          }, true);
        });
        observer.observe(document, { subtree: true, attributes: true, childList: true });
      });
      await page.goto('http://127.0.0.1:' + address.port, { waitUntil: 'domcontentloaded' });
      const editor = page.locator('#app:not([inert]) #editor .cm-content');
      await editor.focus();
      await page.keyboard.press('Control+Home');
      for (let n = 1; n <= 21; n++) {
        await page.keyboard.press('x');
        await page.waitForFunction(count => performance.getEntriesByName('key-to-dom').length === count,
          n, { timeout: 3000 });
      }
      if (errors.length) throw errors[0];
      runs.push(await page.evaluate(() => {
        const [first, ...rest] = performance.getEntriesByName('key-to-dom');
        return { readyMs: performance.getEntriesByName('editor-ready')[0].startTime,
          firstKeyMs: first.duration, typingMs: rest.map(entry => entry.duration) };
      }));
      await page.close();
    }
    const percentile = (values, p) => values.sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];
    const typing = runs.flatMap(run => run.typingMs);
    console.log(JSON.stringify({ platform: platform(), arch: arch(), chromium: browser.version(),
      medianReadyMs: percentile(runs.map(run => run.readyMs), .5),
      medianFirstKeyMs: percentile(runs.map(run => run.firstKeyMs), .5),
      medianTypingMs: percentile(typing, .5), p95TypingMs: percentile(typing, .95), runs }, null, 2));
  } finally { await browser.close(); }
} finally { await server.close(); }
