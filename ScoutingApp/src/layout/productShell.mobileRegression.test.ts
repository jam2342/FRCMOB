import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const cssPath = resolve(process.cwd(), 'src', 'layout', 'ProductShell.css');
const css = readFileSync(cssPath, 'utf8');

describe('ProductShell mobile regressions', () => {
  it('keeps Event Finder submit control compact on mobile', () => {
    expect(css).toMatch(
      /@media\s*\(max-width:\s*1120px\)\s*\{[\s\S]*?\.center-input-row-event-search\s+\.center-btn\s*\{[\s\S]*?justify-self:\s*end;[\s\S]*?width:\s*auto;[\s\S]*?min-width:\s*116px;[\s\S]*?\}/m,
    );
  });
});
