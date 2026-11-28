import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from '../src/workbench';

describe('command palette actions', () => {
  it('includes focus, writing, dictation, and notes commands in the palette', () => {
    const actions = new Set(COMMANDS.map((entry) => entry.action));
    for (const required of [
      'focus-mode', 'typewriter-mode', 'zen-mode', 'spellcheck', 'minimap',
      'dictate', 'quick-capture', 'daily-note', 'new-template', 'tab-outline',
      'notes-panel', 'goal', 'ai-actions', 'review-change', 'arena',
      'find-all', 'compare-files', 'move-tab-left', 'move-tab-right',
      'close-other-tabs', 'close-tabs-right',
    ]) {
      expect(actions.has(required)).toBe(true);
    }
  });

  it('every palette action resolves in main.ts or workbench.ts with no duplicate action ids', () => {
    const mainSource = readFileSync(resolve('src/main.ts'), 'utf8');
    const workbenchSource = readFileSync(resolve('src/workbench.ts'), 'utf8');
    const seen = new Set<string>();
    for (const command of COMMANDS) {
      expect(seen.has(command.action)).toBe(false);
      seen.add(command.action);
      const token = `'${command.action}'`;
      expect(mainSource.includes(token) || workbenchSource.includes(token)).toBe(true);
    }
  });
});
