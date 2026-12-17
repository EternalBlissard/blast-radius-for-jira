import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAnswer, noMapMessage } from './answer.js';
import { STATE } from '../core/classify.js';

const T0 = '2026-12-01T10:00:00.000Z';
const STATE_NAMES = Object.values(STATE);

// Invented data: shapes follow the snapshot contract.
const coverage = {
  S1: { state: 'Not permitted', reason: 'hiddenLinked' },
  S2: { state: 'Seen', reason: 'answered' },
  S3: { state: 'Seen', reason: 'items' },
  S4: { state: 'Seen', reason: 'emptyCanaryLinks', canaryLinks: 2 },
  S5: { state: 'Not checked', reason: 'error', errorText: 'raw graph failure' },
};

const snapshot = {
  version: 1,
  issueId: '10001',
  issueKey: 'BR-1',
  accountId: 'ACCOUNT_ID',
  collectedAt: T0,
  rootUpdatedAt: T0,
  coverage,
  items: [
    { kind: 'remoteLink', source: 'S2', id: 'r1', title: 'Design page', url: 'https://example.test/r1', class: 'Context' },
    {
      kind: 'workItem', source: 'S1', id: '10002', key: 'BR-2', title: 'Checkout', url: 'https://example.test/BR-2',
      status: 'To Do', done: false, link: { type: 'Blocks', direction: 'outward', phrase: 'blocks' }, class: 'Affected',
    },
    { kind: 'hidden', source: 'S1', id: '10003', class: 'Hidden' },
    { kind: 'pullRequest', source: 'S3', id: 'pr-1', title: 'Add retry', url: 'https://example.test/pr-1', status: 'DRAFT', class: 'In flight' },
  ],
};

test('invented: snapshot answer has time, staleness, verdict, labels, next steps and items', () => {
  const answer = buildAnswer({ kind: 'snapshot', snapshot }, { issueKey: 'BR-1', rootChanged: true });
  assert.equal(answer.kind, 'snapshot');
  assert.equal(answer.collectedAt, T0);
  assert.equal(answer.stale, true);
  assert.equal(answer.verdict, '1 blocked work item · 1 open pull request · 2 sources not seen');
  assert.deepEqual(answer.items.map((item) => item.class), ['Affected', 'In flight', 'Context', 'Hidden']);
  const pr = answer.items.find((item) => item.kind === 'pullRequest');
  assert.equal(pr.stateAsOf, 'DRAFT as of 2026-12-01 10:00 UTC');
  assert.equal(answer.items[0].phrase, 'blocks');
  assert.equal(answer.items[0].status, 'To Do');
  const s4 = answer.sources.find((s) => s.source === 'S4');
  assert.equal(s4.label, 'Nothing found. Source reachable (canary lists 2 deployments) · only what your access can open');
  assert.deepEqual(
    answer.notSeen.map((s) => [s.source, s.label, s.nextStep]),
    [
      ['S1', 'Not permitted', 'Ask a Jira admin who owns project BR'],
      ['S5', 'Not checked', 'Retry in 30 seconds.'],
    ],
  );
});

test('invented: snapshot answer never carries raw error text', () => {
  const answer = buildAnswer({ kind: 'snapshot', snapshot }, { issueKey: 'BR-1' });
  assert.equal(answer.stale, false);
  assert.ok(!JSON.stringify(answer).includes('raw graph failure'));
});

test('invented: a hidden item produces no title, key, url, id or status', () => {
  const leaky = {
    ...snapshot,
    items: [{ kind: 'hidden', source: 'S1', id: '10003', key: 'SEC-9', title: 'Secret plan', url: 'https://x', status: 'Open', class: 'Hidden' }],
  };
  const answer = buildAnswer({ kind: 'snapshot', snapshot: leaky }, { issueKey: 'BR-1' });
  assert.deepEqual(answer.items, [{ kind: 'hidden', class: 'Hidden', source: 'S1' }]);
  const json = JSON.stringify(answer);
  for (const leak of ['SEC-9', 'Secret plan', 'https://x', '10003']) assert.ok(!json.includes(leak), leak);
});

test('invented: a snapshot with no coverage lists every source as not checked', () => {
  const answer = buildAnswer({ kind: 'snapshot', snapshot: { collectedAt: T0, items: [] } }, { issueKey: 'BR-1' });
  assert.equal(answer.notSeen.length, 5);
  assert.ok(answer.notSeen.every((s) => s.state === 'Not checked'));
});

test('invented: expired gives the refresh sentence only', () => {
  assert.deepEqual(buildAnswer({ kind: 'expired', collectedAt: T0 }, { issueKey: 'BR-1' }), {
    kind: 'expired',
    issueKey: 'BR-1',
    message: 'Mapped at 2026-12-01 10:00 UTC. Refresh',
  });
});

test('invented: summary gives the collection time only and no state names', () => {
  const answer = buildAnswer({ kind: 'summary', collectedAt: T0, snapshot }, { issueKey: 'BR-1', rootChanged: true });
  assert.deepEqual(answer, {
    kind: 'summary',
    issueKey: 'BR-1',
    message: 'Mapped at 2026-12-01 10:00 UTC by another person. Refresh as me',
  });
  const json = JSON.stringify(answer);
  for (const name of STATE_NAMES) assert.ok(!json.includes(name), name);
  for (const leak of ['BR-2', 'Checkout', 'Hidden', 'DRAFT']) assert.ok(!json.includes(leak), leak);
});

test('invented: none gives the map-it sentence', () => {
  assert.deepEqual(buildAnswer({ kind: 'none' }, { issueKey: 'BR-1' }), {
    kind: 'none',
    issueKey: 'BR-1',
    message: noMapMessage('BR-1'),
  });
  assert.equal(noMapMessage('BR-1'), 'No impact map for BR-1. Open the work item and press Map impact');
});

test('unknown read result kind throws', () => {
  assert.throws(() => buildAnswer({ kind: 'other' }, { issueKey: 'BR-1' }), TypeError);
  assert.throws(() => buildAnswer(undefined, { issueKey: 'BR-1' }), TypeError);
});
