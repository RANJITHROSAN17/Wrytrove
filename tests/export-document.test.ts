import { describe, expect, it } from 'vitest';
import {
  buildExportPlan,
  buildSelfContainedHtml,
  escapeHtml,
  suggestedHtmlFilename,
} from '../src/export-document';

describe('document print and HTML export builder', () => {
  it('sanitizes exported filenames cleanly', () => {
    expect(suggestedHtmlFilename('notes.md')).toBe('notes.html');
    expect(suggestedHtmlFilename('C:\\work\\draft:1?.txt')).toBe('draft_1_.html');
    expect(suggestedHtmlFilename('Untitled')).toBe('Untitled.html');
  });

  it('escapes raw HTML, disables links/images, and embeds a strict offline CSP', () => {
    const html = buildSelfContainedHtml({
      name: 'note<script>.md',
      markdown: true,
      text: [
        '# Heading & Title',
        '',
        'See [link](https://evil.example/steal) and ![pic](https://evil.example/img.png).',
        '',
        '<script>alert(1)</script><img src="x" onerror="alert(2)">',
      ].join('\n'),
    });

    expect(html).toContain('content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\';"');
    expect(html).toContain('<title>note&lt;script&gt;.md</title>');
    expect(html).toContain('<h1>Heading &amp; Title</h1>');
    expect(html).toContain('class="markdown-link"');
    expect(html).toContain('Image not loaded: pic');
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('<img ');
    expect(html).not.toContain('href=');
    expect(html).toContain('&lt;img src=&quot;x&quot; onerror=&quot;alert(2)&quot;&gt;');
  });

  it('exports source code as escaped preformatted text and handles plain fallback cleanly', () => {
    const plain = buildSelfContainedHtml({
      name: 'app.ts',
      markdown: false,
      text: 'const x = "<a>&\'b";\nconsole.log(x);',
    });
    expect(plain).toContain('<pre class="source-body"><code>');
    expect(plain).toContain(escapeHtml('const x = "<a>&\'b";'));

    const hugeMarkdown = buildExportPlan({
      name: 'huge.md',
      markdown: true,
      text: 'word '.repeat(40_000),
    });
    expect(hugeMarkdown.mode).toBe('plain-fallback');
    expect(hugeMarkdown.fallbackNotice).toContain('Preview is limited');
    expect(hugeMarkdown.nodes).toBeNull();
  });
});
