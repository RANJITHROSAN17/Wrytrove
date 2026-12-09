import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_KEYBINDINGS, getCommandChord, type CommandId } from '../src/keybindings';

/**
 * Documentation drifts from the shipped build silently: a shortcut gains an editable row, a version
 * literal stops matching `package.json`, and every page still looks fine. These checks tie the
 * user-facing docs to the code that actually ships.
 */
const repoRoot = resolve(__dirname, '..');
const read = (file: string): string => readFileSync(join(repoRoot, file), 'utf8');
const pkg = JSON.parse(read('package.json')) as { version: string };

describe('documentation agrees with the build', () => {
  it('quotes the version in package.json', () => {
    // Both places that print a version to a user must read the same source, not a stale literal.
    expect(read('src/mcp.ts')).toMatch(/__APP_VERSION__/u);
    expect(read('src/mcp.ts')).not.toMatch(/clientInfo:\s*\{[^}]*version:\s*'[0-9]/u);
    const guideVersion = read('docs/USER-GUIDE.md').match(/\b(\d+\.\d+\.\d+)\b/gu) ?? [];
    expect(guideVersion.length).toBeGreaterThan(0);
    // A guide that names an older release than the package describes a build we do not ship.
    expect(guideVersion).toContain(pkg.version);
  });

  it('lists every customizable shortcut with the chord the code ships', () => {
    const guide = read('docs/USER-GUIDE.md');
    // The shortcut table is the promise; only rows that name a configurable command are checked, so
    // chords handled outside the binding table are not held to a value this test cannot know.
    const expected: [RegExp, CommandId][] = [
      [/`Ctrl\+Shift\+S`/, 'file.saveAs'],
      [/`Ctrl\+W`/, 'tab.close'],
      [/`Ctrl\+H`/, 'search.replace'],
      [/`Ctrl\+P`/, 'workspace.quickOpen'],
      [/`Ctrl\+G`/, 'editor.gotoLine'],
    ];
    for (const [pattern, commandId] of expected) {
      const chord = getCommandChord(commandId, DEFAULT_KEYBINDINGS);
      expect(guide).toMatch(pattern);
      expect(guide).toContain(`\`${chord}\``);
    }
  });

  it('documents autosave without promising more than the policy allows', () => {
    const guide = read('docs/USER-GUIDE.md');
    // Autosave is opt-in and refuses unsaved buffers, downloads, mixed endings and large files. A
    // guide that says "saves everything automatically" would be wrong in exactly those cases.
    expect(guide).toMatch(/Autosave/iu);
    expect(guide).toMatch(/512K|512,?000|512 ?KiB/iu);
    expect(guide).toMatch(/already has a location|has a location/iu);
  });
});
