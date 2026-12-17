import test from 'node:test';
import assert from 'node:assert/strict';
import { BUCKET, aggregate, bucketFor, incomplete } from './buckets.js';
import { STATE } from './classify.js';
import { CLASS } from './impact.js';

const seen = (reason = 'answered') => ({ state: STATE.SEEN, reason });
const coverage = (overrides = {}) => ({
  S1: seen(),
  S2: seen(),
  S3: seen('items'),
  S4: seen('emptyCanaryProof'),
  S5: { ...seen('emptyCanaryLinks'), canaryLinks: 2 },
  ...overrides,
});

const snapshot = (items = [], cov = coverage()) => ({
  version: 1,
  issueId: '10001',
  issueKey: 'PAY-1',
  accountId: 'ACCOUNT_ID',
  collectedAt: '2026-12-16T09:00:00.000Z',
  rootUpdatedAt: '2026-12-16T08:00:00.000Z',
  coverage: cov,
  items,
});

const blocked = { kind: 'workItem', source: 'S1', id: '10002', key: 'PAY-2', class: CLASS.AFFECTED };
const openPr = { kind: 'pullRequest', source: 'S3', id: 'pr-1', class: CLASS.IN_FLIGHT };
const liveDeploy = { kind: 'deployment', source: 'S4', id: 'dep-1', class: CLASS.IN_FLIGHT };

test('bucketFor: fresh snapshot, root unchanged -> mappedByYou', () => {
  assert.equal(bucketFor({ kind: 'snapshot', snapshot: snapshot() }, false), BUCKET.MAPPED_BY_YOU);
});

test('bucketFor: fresh snapshot, root changed -> stale', () => {
  assert.equal(bucketFor({ kind: 'snapshot', snapshot: snapshot() }, true), BUCKET.STALE);
});

test('bucketFor: expired snapshot -> stale, whether or not the root changed', () => {
  const read = { kind: 'expired', collectedAt: '2026-12-14T09:00:00.000Z' };
  assert.equal(bucketFor(read, false), BUCKET.STALE);
  assert.equal(bucketFor(read, true), BUCKET.STALE);
});

test('bucketFor: summary only -> mappedBySomeoneElse', () => {
  const read = { kind: 'summary', collectedAt: '2026-12-16T09:00:00.000Z' };
  assert.equal(bucketFor(read, false), BUCKET.MAPPED_BY_SOMEONE_ELSE);
  assert.equal(bucketFor(read, true), BUCKET.MAPPED_BY_SOMEONE_ELSE);
});

test('bucketFor: none -> notMapped', () => {
  assert.equal(bucketFor({ kind: 'none' }, false), BUCKET.NOT_MAPPED);
});

test('bucketFor: unknown read result throws', () => {
  assert.throws(() => bucketFor({ kind: 'refused' }, false), TypeError);
  assert.throws(() => bucketFor(undefined, false), TypeError);
});

test('incomplete: every source Seen (incl. canary proof and canary links) -> false', () => {
  assert.equal(incomplete(snapshot()), false);
});

test('incomplete: Unknown and Not permitted alone do not count -> false', () => {
  const cov = coverage({
    S2: { state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' },
    S5: { state: STATE.UNKNOWN, reason: 'noCanary' },
  });
  assert.equal(incomplete(snapshot([], cov)), false);
});

test('incomplete: any source Not checked -> true', () => {
  for (const id of ['S1', 'S2', 'S3', 'S4', 'S5']) {
    const cov = coverage({ [id]: { state: STATE.NOT_CHECKED, reason: 'error', errorText: 'boom' } });
    assert.equal(incomplete(snapshot([], cov)), true, id);
  }
});

test('incomplete: missing snapshot or coverage -> false', () => {
  assert.equal(incomplete(undefined), false);
  assert.equal(incomplete({}), false);
});

test('aggregate (invented data): counts buckets and sums verdicts of own snapshots only', () => {
  const entries = [
    { key: 'PAY-1', readResult: { kind: 'snapshot', snapshot: snapshot([blocked, openPr]) }, rootChanged: false },
    {
      key: 'PAY-2',
      readResult: {
        kind: 'snapshot',
        snapshot: snapshot([blocked, liveDeploy], coverage({ S4: { state: STATE.NOT_CHECKED, reason: 'limit' } })),
      },
    },
    { key: 'PAY-3', readResult: { kind: 'snapshot', snapshot: snapshot([blocked, openPr, liveDeploy]) }, rootChanged: true },
    { key: 'PAY-4', readResult: { kind: 'expired', collectedAt: '2026-12-14T09:00:00.000Z' } },
    { key: 'PAY-5', readResult: { kind: 'summary', collectedAt: '2026-12-16T09:00:00.000Z' } },
    { key: 'PAY-6', readResult: { kind: 'none' } },
  ];
  assert.deepEqual(aggregate(entries), {
    buckets: { mappedByYou: 2, stale: 2, mappedBySomeoneElse: 1, notMapped: 1 },
    incomplete: 1,
    verdict: { blockedWorkItems: 2, openPullRequests: 1, inFlightDeployments: 1 },
    items: [
      { key: 'PAY-1', bucket: 'mappedByYou', incomplete: false },
      { key: 'PAY-2', bucket: 'mappedByYou', incomplete: true },
      { key: 'PAY-3', bucket: 'stale' },
      { key: 'PAY-4', bucket: 'stale' },
      { key: 'PAY-5', bucket: 'mappedBySomeoneElse' },
      { key: 'PAY-6', bucket: 'notMapped' },
    ],
  });
});

test('aggregate (invented data): other people\'s summaries add nothing but key and bucket', () => {
  // Extra fields on a summary read must never leak into the aggregate.
  const leaky = {
    kind: 'summary',
    collectedAt: '2026-12-16T09:00:00.000Z',
    snapshot: snapshot([blocked, openPr], coverage({ S1: { state: STATE.NOT_CHECKED, reason: 'error' } })),
  };
  const result = aggregate([{ key: 'PAY-9', readResult: leaky }]);
  assert.deepEqual(result, {
    buckets: { mappedByYou: 0, stale: 0, mappedBySomeoneElse: 1, notMapped: 0 },
    incomplete: 0,
    verdict: { blockedWorkItems: 0, openPullRequests: 0, inFlightDeployments: 0 },
    items: [{ key: 'PAY-9', bucket: 'mappedBySomeoneElse' }],
  });
});

test('aggregate: empty or missing entries -> zero counts', () => {
  const zero = {
    buckets: { mappedByYou: 0, stale: 0, mappedBySomeoneElse: 0, notMapped: 0 },
    incomplete: 0,
    verdict: { blockedWorkItems: 0, openPullRequests: 0, inFlightDeployments: 0 },
    items: [],
  };
  assert.deepEqual(aggregate([]), zero);
  assert.deepEqual(aggregate(undefined), zero);
});
