import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const STUDIO_SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '__preview' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe('every sign-in start decides the saved upgrade intent', () => {
  // A sign-in start that builds the login address without saving or clearing the intent would let an upgrade click from
  // the last 30 minutes reopen the plans dialog after an unrelated sign-in. Plain starts use `plainSignInUrl`, which
  // clears it; upgrade surfaces call `rememberUpgradeIntent` before `buildLoginUrl`.
  it('only upgrade surfaces build the login address directly', () => {
    const direct = sourceFiles(STUDIO_SRC)
      .filter(file => !file.endsWith(join('motion', 'AccountSettings.tsx')))
      .filter(file => /\bbuildLoginUrl\(/.test(readFileSync(file, 'utf8')))
      .filter(file => !/\brememberUpgradeIntent\(/.test(readFileSync(file, 'utf8')))
      .map(file => relative(STUDIO_SRC, file));
    expect(direct).toEqual([]);
  });
});
