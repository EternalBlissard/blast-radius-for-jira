import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOURCES } from './sources.js';

test('every scope a source needs is declared in manifest.yml', () => {
  const manifest = readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8');
  const declared = new Set([...manifest.matchAll(/^\s+- ((?:read|write|storage):[\w:-]+)\s*$/gm)].map((m) => m[1]));
  for (const source of SOURCES) for (const scope of source.scopes) assert.ok(declared.has(scope), `${source.id} needs ${scope}`);
});
