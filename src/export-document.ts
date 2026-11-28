import { buildMarkdownPreview } from './markdown-render';
import { ALLOWED_PREVIEW_TAGS, type PreviewNode } from './markdown-preview-contract';
import { countTextStats } from './word-stats';

const ALLOWED_HTML_TAGS = new Set<string>(ALLOWED_PREVIEW_TAGS);

export interface ExportDocumentInput {
  name: string;
  text: string;
  markdown: boolean;
}

export interface ExportDocumentPlan {
  mode: 'markdown' | 'plain' | 'plain-fallback';
  filename: string;
  title: string;
  stats: { lines: number; words: number };
  nodes: PreviewNode[] | null;
  plainText: string;
  fallbackNotice: string | null;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

export function suggestedHtmlFilename(name: string): string {
  const leaf = name.trim().replace(/.*[\\/]/u, '') || 'Untitled';
  const sanitized = leaf.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '_');
  const stem = sanitized.replace(/\.[^.]+$/u, '') || 'document';
  return `${stem}.html`;
}

export function renderPreviewNodesToSafeHtml(nodes: readonly PreviewNode[]): string {
  const renderNode = (node: PreviewNode): string => {
    if (node.type === 'text') return escapeHtml(node.text);
    if (!ALLOWED_HTML_TAGS.has(node.tag) || !Array.isArray(node.children)) return '';
    if (node.tag === 'br' || node.tag === 'hr') return `<${node.tag}>`;

    const attrs: string[] = [];
    if (node.kind === 'link' && node.tag === 'span') {
      attrs.push('class="markdown-link"', 'title="Links are inactive in exported preview"');
    } else if (node.kind === 'image' && node.tag === 'span') {
      attrs.push('class="markdown-image"');
    }
    if (
      node.tag === 'ol'
      && Number.isInteger(node.start)
      && (node.start as number) >= 0
      && (node.start as number) <= 999_999_999
    ) {
      attrs.push(`start="${node.start}"`);
    }
    const open = attrs.length ? `<${node.tag} ${attrs.join(' ')}>` : `<${node.tag}>`;
    return `${open}${node.children.map(renderNode).join('')}</${node.tag}>`;
  };
  return nodes.map(renderNode).join('');
}

export function buildExportPlan(input: ExportDocumentInput): ExportDocumentPlan {
  const normalized = input.text.replace(/\r\n?/gu, '\n');
  const title = input.name.trim() || 'Untitled';
  const filename = suggestedHtmlFilename(title);
  const measured = countTextStats(normalized);
  const stats = { lines: measured.lines, words: measured.words };

  if (input.markdown) {
    const preview = buildMarkdownPreview(normalized);
    if (preview.ok) {
      return {
        mode: 'markdown',
        filename,
        title,
        stats,
        nodes: preview.nodes,
        plainText: normalized,
        fallbackNotice: null,
      };
    }
    return {
      mode: 'plain-fallback',
      filename,
      title,
      stats,
      nodes: null,
      plainText: normalized,
      fallbackNotice: preview.error,
    };
  }

  return {
    mode: 'plain',
    filename,
    title,
    stats,
    nodes: null,
    plainText: normalized,
    fallbackNotice: null,
  };
}

const EXPORT_STYLES = [
  ':root { color-scheme: light; }',
  '* { box-sizing: border-box; }',
  'body { margin: 0; padding: 36px 24px 64px; background: #ffffff; color: #1a1d24; font: 15px/1.65 "Segoe UI", system-ui, -apple-system, sans-serif; }',
  'main { max-width: 780px; margin: 0 auto; }',
  '.doc-header { border-bottom: 1px solid #d9dee7; padding-bottom: 12px; margin-bottom: 24px; }',
  '.doc-header h1 { margin: 0 0 6px; font-size: 20px; line-height: 1.3; }',
  '.doc-meta { margin: 0; color: #525b6c; font-size: 12px; }',
  '.notice { margin: 0 0 18px; padding: 10px 12px; border: 1px solid #d9dee7; border-radius: 6px; background: #f6f8fb; color: #394150; font-size: 13px; }',
  '.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4 { line-height: 1.3; margin: 1.3em 0 .5em; }',
  '.markdown-body p { margin: .75em 0; }',
  '.markdown-body blockquote { margin: 1em 0; padding: 2px 14px; border-left: 3px solid #4c6ef5; color: #434b59; }',
  '.markdown-body code { font-family: ui-monospace, "Cascadia Mono", Consolas, monospace; font-size: .9em; background: #f2f4f8; padding: 1px 5px; border-radius: 4px; }',
  '.markdown-body pre { overflow: auto; padding: 12px 14px; border: 1px solid #e1e5ed; border-radius: 6px; background: #f7f9fc; }',
  '.markdown-body pre code { background: none; padding: 0; }',
  '.markdown-body table { border-collapse: collapse; width: 100%; margin: 1em 0; }',
  '.markdown-body th, .markdown-body td { border: 1px solid #d9dee7; padding: 6px 10px; text-align: left; }',
  '.markdown-body th { background: #f6f8fb; }',
  '.markdown-link { color: #3b5bdb; text-decoration: underline; text-decoration-style: dotted; }',
  '.markdown-image { display: inline-block; padding: 2px 8px; border: 1px dashed #9aa4b6; border-radius: 4px; color: #525b6c; font-size: 12px; }',
  '.source-body { margin: 0; padding: 14px 16px; border: 1px solid #e1e5ed; border-radius: 6px; background: #f9fafc; font: 13px/1.6 ui-monospace, "Cascadia Mono", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }',
  '@media print { body { padding: 0; } .doc-header { margin-bottom: 16px; } .markdown-body pre, .source-body { border-color: #cbd2df; background: #ffffff; } }',
].join('\n');

export function buildSelfContainedHtml(input: ExportDocumentInput): string {
  const plan = buildExportPlan(input);
  const bodyContent = plan.nodes
    ? `<article class="markdown-body">${renderPreviewNodesToSafeHtml(plan.nodes)}</article>`
    : `${plan.fallbackNotice ? `<p class="notice">${escapeHtml(plan.fallbackNotice)}</p>` : ''}<pre class="source-body"><code>${escapeHtml(plan.plainText)}</code></pre>`;
  const metaText = `${plan.stats.lines} line(s) · ${plan.stats.words} word(s) · Exported locally with external resources disabled`;
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\';">',
    `<title>${escapeHtml(plan.title)}</title>`,
    `<style>\n${EXPORT_STYLES}\n</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<header class="doc-header"><h1>${escapeHtml(plan.title)}</h1><p class="doc-meta">${escapeHtml(metaText)}</p></header>`,
    bodyContent,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
