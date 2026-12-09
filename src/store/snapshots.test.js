import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  saveSnapshot,
  readFor,
  isRootChanged,
  snapshotKey,
  summaryKey,
  MAX_BYTES,
} from './snapshots.js';

const HOUR = 60 * 60 * 1000;
const T0 = '2026-12-01T10:00:00.000Z';
const at = (hours) => new Date(new Date(T0).getTime() + hours * HOUR).toISOString();

const memoryKv = () => {
  const map = new Map();
  return {
    map,
    get: async (key) => (map.has(key) ? structuredClone(map.get(key)) : undefined),
    set: async (key, value) => {
      map.set(key, structuredClone(value));
    },
  };
};

const coverage = {
  S1: { state: 'Seen', reason: 'items' },
  S2: { state: 'Seen', reason: 'answered' },
  S3: { state: 'Not checked', reason: 'error', errorText: 'boom' },
  S4: { state: 'Seen', reason: 'emptyCanaryProof' },
  S5: { state: 'Unknown', reason: 'noCanary' },
};

// Invented data: shapes follow the snapshot contract.
const makeSnapshot = (overrides = {}) => ({
  version: 1,
  issueId: '10001',
  issueKey: 'BR-1',
  accountId: 'ACCOUNT_ID',
  collectedAt: T0,
  rootUpdatedAt: T0,
  coverage,
  items: [
    {
      kind: 'workItem', source: 'S1', id: '10002', key: 'BR-2', title: 'Blocked thing', url: 'https://example.test/BR-2',
      status: 'To Do', done: false, link: { type: 'Blocks', direction: 'outward', phrase: 'blocks', extra: 'x' },
      class: 'Blocked', fields: { secret: 1 },
    },
    { kind: 'hidden', source: 'S1', id: '10003', title: 'leak', key: 'BR-3', url: 'u', class: 'Hidden' },
    { kind: 'pullRequest', source: 'S3', id: 'pr-1', title: 'PR', url: 'u', status: 'OPEN', class: 'Context' },
  ],
  ...overrides,
});

test('invented: collector reads own fresh snapshot with items trimmed to the contract', async () => {
  const kv = memoryKv();
  const saved = await saveSnapshot(kv, makeSnapshot());
  assert.equal(saved.ok, true);
  const result = await readFor(kv, { issueId: '10001', accountId: 'ACCOUNT_ID', now: at(1) });
  assert.equal(result.kind, 'snapshot');
  const [work, hidden] = result.snapshot.items;
  assert.equal(work.fields, undefined);
  assert.deepEqual(work.link, { type: 'Blocks', direction: 'outward', phrase: 'blocks' });
  assert.deepEqual(Object.keys(hidden).sort(), ['class', 'id', 'kind', 'source']);
});

test('invented: titles are cut to 200 characters', async () => {
  const kv = memoryKv();
  const snapshot = makeSnapshot({ items: [{ kind: 'goal', source: 'S5', id: 'g', title: 'x'.repeat(500), class: 'Context' }] });
  await saveSnapshot(kv, snapshot);
  const stored = kv.map.get(snapshotKey('10001', 'ACCOUNT_ID'));
  assert.equal(stored.items[0].title.length, 200);
});

test('invented: second account gets summary with exactly two keys', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, makeSnapshot());
  const result = await readFor(kv, { issueId: '10001', accountId: 'ACCOUNT_ID_OTHER', now: at(1) });
  assert.deepEqual(Object.keys(result).sort(), ['collectedAt', 'kind']);
  assert.deepEqual(result, { kind: 'summary', collectedAt: T0 });
});

test('invented: own snapshot at 25 hours is expired with no items', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, makeSnapshot());
  const result = await readFor(kv, { issueId: '10001', accountId: 'ACCOUNT_ID', now: at(25) });
  assert.deepEqual(result, { kind: 'expired', collectedAt: T0 });
});

test('invented: nothing stored gives none', async () => {
  const kv = memoryKv();
  assert.deepEqual(await readFor(kv, { issueId: '10001', accountId: 'ACCOUNT_ID', now: at(0) }), { kind: 'none' });
});

test('invented: account id with a colon is stored under a valid key and read back', async () => {
  const kv = memoryKv();
  const accountId = 'ACCOUNT_ID:part';
  await saveSnapshot(kv, makeSnapshot({ accountId }));
  const key = snapshotKey('10001', accountId);
  assert.equal(key, 'snap:10001:ACCOUNT_ID_part');
  assert.match(key, /^[A-Za-z0-9:._#-]+$/);
  assert.equal(key.split(':').length, 3);
  assert.equal((await readFor(kv, { issueId: '10001', accountId, now: at(1) })).kind, 'snapshot');
  // A different account whose id maps to the same key must not get the details.
  const clash = await readFor(kv, { issueId: '10001', accountId: 'ACCOUNT_ID_part', now: at(1) });
  assert.equal(clash.kind, 'summary');
});

test('invented: oversize snapshot drops Context items first, then refuses', async () => {
  const big = (cls, n) =>
    Array.from({ length: n }, (_, i) => ({ kind: 'remoteLink', source: 'S2', id: `r${i}`, title: 'y'.repeat(200), url: 'u'.repeat(300), class: cls }));

  const kv = memoryKv();
  const fits = await saveSnapshot(kv, makeSnapshot({ items: [...big('Blocked', 10), ...big('Context', 1000)] }));
  assert.equal(fits.ok, true);
  const stored = kv.map.get(snapshotKey('10001', 'ACCOUNT_ID'));
  assert.equal(stored.items.length, 10);
  assert.ok(stored.items.every((item) => item.class !== 'Context'));
  assert.ok(JSON.stringify(stored).length <= MAX_BYTES);

  const kv2 = memoryKv();
  const refused = await saveSnapshot(kv2, makeSnapshot({ items: big('Blocked', 1000) }));
  assert.deepEqual(refused, { ok: false, reason: 'tooLarge' });
  assert.equal(kv2.map.size, 0);
});

test('invented: summary is overwritten by a later collection', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, makeSnapshot());
  await saveSnapshot(kv, makeSnapshot({ accountId: 'ACCOUNT_ID_OTHER', collectedAt: at(3) }));
  assert.deepEqual(kv.map.get(summaryKey('10001')), { issueId: '10001', collectedAt: at(3) });
  const result = await readFor(kv, { issueId: '10001', accountId: 'ACCOUNT_ID_THIRD', now: at(4) });
  assert.deepEqual(result, { kind: 'summary', collectedAt: at(3) });
});

test('invented: nothing but issueId and collectedAt is ever written under sum:', async () => {
  const kv = memoryKv();
  const writes = [];
  const spy = { get: kv.get, set: async (key, value) => { writes.push([key, value]); await kv.set(key, value); } };
  await saveSnapshot(spy, makeSnapshot());
  await saveSnapshot(spy, makeSnapshot({ accountId: 'ACCOUNT_ID_OTHER', collectedAt: at(2) }));
  const sums = writes.filter(([key]) => key.startsWith('sum:'));
  assert.equal(sums.length, 2);
  for (const [, value] of sums) assert.deepEqual(Object.keys(value).sort(), ['collectedAt', 'issueId']);
});

test('invented: keys use the numeric issue id, never the key', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, makeSnapshot());
  assert.deepEqual([...kv.map.keys()].sort(), ['snap:10001:ACCOUNT_ID', 'sum:10001']);
  assert.deepEqual(await saveSnapshot(memoryKv(), makeSnapshot({ issueId: 'BR-1' })), { ok: false, reason: 'badIssueId' });
});

test('invented: isRootChanged compares root update with collection time', () => {
  const snapshot = makeSnapshot();
  assert.equal(isRootChanged(snapshot, at(1)), true);
  assert.equal(isRootChanged(snapshot, T0), false);
  assert.equal(isRootChanged(snapshot, at(-1)), false);
});
