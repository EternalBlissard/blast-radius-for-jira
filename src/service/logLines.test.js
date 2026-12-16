import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapImpactLine, prepareLine, readViewLine } from './logLines.js';

const parse = (text, name) => {
  const prefix = `BR|${name}|`;
  assert.ok(text.startsWith(prefix), text);
  return JSON.parse(text.slice(prefix.length));
};

const keysOf = (value, out = []) => {
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      out.push(key);
      keysOf(inner, out);
    }
  }
  return out;
};

const FORBIDDEN = ['accountId', 'account', 'title', 'summary'];

// Invented snapshot: carries an account id, titles and a summary that must not reach the log.
const inventedSnapshot = () => ({
  version: 1,
  issueId: '10001',
  issueKey: 'PAY-1',
  accountId: 'ACCOUNT_ID',
  account: { accountId: 'ACCOUNT_ID' },
  summary: 'Root summary text',
  collectedAt: '2026-01-01T00:00:00.000Z',
  rootUpdatedAt: '2026-01-01T00:00:00.000Z',
  coverage: {
    S1: { state: 'notPermitted', reason: 'hiddenLinked' },
    S2: { state: 'seen', reason: 'answered' },
    S3: { state: 'notChecked', reason: 'error', errorText: 'x'.repeat(500), nullNodes: 2, title: 'leak' },
    S4: { state: 'seen', reason: 'emptyCanaryLinks', canaryLinks: 1 },
    S5: { state: 'notChecked', reason: 'limit', errorText: 'Rate limited' },
  },
  items: [
    { kind: 'workItem', source: 'S1', id: '10002', key: 'PAY-3', title: 'Secret title', summary: 'Secret' },
    { kind: 'hidden', source: 'S1', id: 'hidden-1' },
    { kind: 'pullRequest', source: 'S3', id: 'pr-1', title: 'Another title' },
  ],
});

test('mapImpactLine with an invented snapshot: no account, title or summary keys, counts and coverage carried', () => {
  const text = mapImpactLine({ issueKey: 'PAY-1', result: { state: 'snapshot', snapshot: inventedSnapshot(), rootChanged: false } });
  const out = parse(text, 'mapImpact');
  for (const key of keysOf(out)) assert.ok(!FORBIDDEN.includes(key), `key ${key} in log`);
  assert.ok(!text.includes('ACCOUNT_ID'));
  assert.ok(!text.includes('Secret'));
  assert.ok(!text.includes('title'));
  assert.equal(out.issueKey, 'PAY-1');
  assert.equal(out.ok, true);
  assert.equal(out.related, 3);
  assert.equal(out.hidden, 1);
  assert.equal(out.coverage.S3.errorText.length, 300);
  assert.equal(out.coverage.S3.nullNodes, 2);
  assert.deepEqual(out.coverage.S1, { state: 'notPermitted', reason: 'hiddenLinked' });
  assert.deepEqual(out.coverage.S4, { state: 'seen', reason: 'emptyCanaryLinks', canaryLinks: 1 });
  assert.deepEqual(out.coverage.S5, { state: 'notChecked', reason: 'limit', errorText: 'Rate limited' });
});

test('mapImpactLine when not ok: reason from the store code or the state', () => {
  assert.deepEqual(parse(mapImpactLine({ issueKey: 'PAY-1', result: { state: 'failed', reason: 'tooLarge' } }), 'mapImpact'), {
    issueKey: 'PAY-1',
    ok: false,
    reason: 'tooLarge',
  });
  assert.deepEqual(parse(mapImpactLine({ issueKey: 'PAY-1', result: { state: 'refused' } }), 'mapImpact'), {
    issueKey: 'PAY-1',
    ok: false,
    reason: 'refused',
  });
  const failed = parse(mapImpactLine({ result: { state: 'failed', errorText: 'y'.repeat(400) } }), 'mapImpact');
  assert.equal(failed.reason, 'failed');
  assert.equal(failed.errorText.length, 300);
});

test('readViewLine: state only, error text cut to 300 when failed, no snapshot content', () => {
  const view = parse(readViewLine({ issueKey: 'PAY-1', result: { state: 'snapshot', snapshot: inventedSnapshot() } }), 'readView');
  assert.deepEqual(view, { issueKey: 'PAY-1', state: 'snapshot' });
  const failed = parse(readViewLine({ issueKey: 'PAY-1', result: { state: 'failed', errorText: 'z'.repeat(301) } }), 'readView');
  assert.equal(failed.state, 'failed');
  assert.equal(failed.errorText.length, 300);
});

test('prepareLine: ok with graph mode, reason when not ok', () => {
  assert.deepEqual(parse(prepareLine({ issueKey: 'PAY-1', result: { ok: true, graph: 'on', canaries: {} } }), 'prepare'), {
    issueKey: 'PAY-1',
    ok: true,
    graphMode: 'on',
  });
  assert.deepEqual(parse(prepareLine({ issueKey: 'PAY-1', result: { ok: false, reason: 'noAccount' } }), 'prepare'), {
    issueKey: 'PAY-1',
    ok: false,
    reason: 'noAccount',
  });
});

test('line builders survive a missing result', () => {
  assert.doesNotThrow(() => mapImpactLine({}));
  assert.doesNotThrow(() => readViewLine({}));
  assert.doesNotThrow(() => prepareLine({}));
});
