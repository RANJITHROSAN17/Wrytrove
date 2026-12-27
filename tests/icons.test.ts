import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { icon, ICON_NAMES } from '../src/icons';

describe('editor icons', () => {
  it('registers every data-icon in index.html', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const names = Array.from(html.matchAll(/\bdata-icon\s*=\s*(["'])(.*?)\1/g), match => match[2]);
    expect(names.length).toBeGreaterThan(0);
    for (const name of new Set(names)) {
      expect(ICON_NAMES, `Unknown data-icon: ${name}`).toContain(name);
    }
  });

  it('renders a decorative SVG with the shared stroke style', () => {
    const svg = icon('info');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('stroke-width="1.65"');
  });

  it('falls back to the registered info glyph for unknown names', () => {
    expect(ICON_NAMES).toContain('info');
    expect(icon('unknown-icon')).toBe(icon('info'));
  });
});
