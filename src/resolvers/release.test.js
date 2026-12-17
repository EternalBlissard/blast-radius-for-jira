import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../core/classify.js';
import { CLASS } from '../core/impact.js';
import { saveSnapshot, snapshotKey, summaryKey } from '../store/snapshots.js';
import {
  BAD_VERSION_TEXT,
  PROJECT_PAGE_ONLY_TEXT,
  SEARCH_FAILED_TEXT,
  SEARCH_MAX,
  defineReleaseResolvers,
  releaseVersions,
  releaseView,
} from './release.js';

// All Jira answers and stored records below are invented, shaped after the public REST documentation.

const PAGE = { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID', extension: { type: 'jira:projectPage', project: { id: '10000', key: 'PAY' } } };
const PANEL = { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID', extension: { type: 'jira:issuePanel', issue: { id: '10003', key: 'PAY-3' } } };
const NOW = '2026-12-10T12:00:00.000Z';
const FRESH = '2026-12-10T11:00:00.000Z';
const OLD = '2026-12-08T11:00:00.000Z';

const memoryKv = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    reads: [],
    async get(key) {
      this.reads.push(key);
      return data.get(key);
    },
    set: async (key, value) => {
      data.set(key, value);
    },
  };
};

const issue = (n, updated = OLD) => ({ id: String(10000 + n), key: `PAY-${n}`, fields: { updated } });

// Fake search as the caller: answers every call with the given status and body.
const fakeSearch = (status, json) => {
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    return { status, json };
  };
  return { request, calls };
};

const coverage = (s3State = STATE.SEEN) => ({
  S1: { state: STATE.SEEN, reason: 'answered' },
  S2: { state: STATE.SEEN, reason: 'answered' },
  S3: s3State === STATE.SEEN ? { state: STATE.SEEN, reason: 'emptyCanaryLinks', canaryLinks: 2 } : { state: s3State, reason: 'canaryBlind' },
  S4: { state: STATE.SEEN, reason: 'emptyCanaryProof' },
  S5: { state: STATE.SEEN, reason: 'items' },
});

const snapshotOf = (n, { accountId = 'ACCOUNT_ID', collectedAt = FRESH, s3State, items = [] } = {}) => ({
  version: 1,
  issueId: String(10000 + n),
  issueKey: `PAY-${n}`,
  accountId,
  collectedAt,
  rootUpdatedAt: collectedAt,
  coverage: coverage(s3State),
  items,
});

const blocked = { kind: 'workItem', source: 'S1', id: '20001', key: 'OPS-1', title: 'Secret title', class: CLASS.AFFECTED };
const openPr = { kind: 'pullRequest', source: 'S3', id: 'pr-1', title: 'Secret PR', status: 'DRAFT', class: CLASS.IN_FLIGHT };

test('releaseView puts each item of a 10-item version in its bucket (invented data)', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, snapshotOf(1, { items: [blocked, openPr] }));
  await saveSnapshot(kv, snapshotOf(2, { s3State: STATE.NOT_CHECKED, items: [blocked] }));
  await saveSnapshot(kv, snapshotOf(3, { collectedAt: OLD }));
  await saveSnapshot(kv, snapshotOf(4));
  await saveSnapshot(kv, snapshotOf(5, { accountId: 'OTHER_ACCOUNT_ID' }));
  const issues = Array.from({ length: 10 }, (_, i) => issue(i + 1));
  issues[3] = issue(4, NOW); // updated after its snapshot was collected
  const jira = fakeSearch(200, { issues, isLast: true });

  const result = await releaseView({ context: PAGE, payload: { versionId: '10100' }, request: jira.request, kv, now: NOW });

  assert.equal(result.ok, true);
  assert.equal(result.total, 10);
  assert.equal(result.more, false);
  assert.deepEqual(result.buckets, { mappedByYou: 2, stale: 2, mappedBySomeoneElse: 1, notMapped: 5 });
  assert.deepEqual(result.verdict, { blockedWorkItems: 2, openPullRequests: 1, inFlightDeployments: 0 });
  assert.equal(result.incomplete, 1);
  assert.equal(result.verdictText, '2 blocked work items · 1 open pull request · 1 map has a source not checked');
  assert.deepEqual(result.items.slice(0, 5), [
    { key: 'PAY-1', bucket: 'mappedByYou', incomplete: false },
    { key: 'PAY-2', bucket: 'mappedByYou', incomplete: true },
    { key: 'PAY-3', bucket: 'stale' },
    { key: 'PAY-4', bucket: 'stale' },
    { key: 'PAY-5', bucket: 'mappedBySomeoneElse' },
  ]);
  const text = JSON.stringify(result);
  assert.equal(text.includes('Secret'), false);
  assert.equal(text.includes('OPS-1'), false);
  assert.equal(text.includes('OTHER_ACCOUNT_ID'), false);
});

test('releaseView makes one search as the caller, scoped to the page project, max 50 (invented data)', async () => {
  const kv = memoryKv();
  const jira = fakeSearch(200, { issues: [issue(1)] });
  await releaseView({ context: PAGE, payload: { versionId: '10100' }, request: jira.request, kv, now: NOW });
  assert.equal(jira.calls.length, 1);
  const path = jira.calls[0];
  assert.ok(path.startsWith('/rest/api/3/search/jql?'));
  const params = new URLSearchParams(path.split('?')[1]);
  assert.equal(params.get('jql'), 'project = "PAY" AND fixVersion = 10100 ORDER BY key ASC');
  assert.equal(params.get('maxResults'), String(SEARCH_MAX));
  assert.deepEqual(kv.reads, [snapshotKey('10001', 'ACCOUNT_ID'), summaryKey('10001')]);
});

test('releaseView says when the version holds more than 50 items (invented data)', async () => {
  const issues = Array.from({ length: 50 }, (_, i) => issue(i + 1));
  const jira = fakeSearch(200, { issues, nextPageToken: 'next', isLast: false });
  const result = await releaseView({ context: PAGE, payload: { versionId: '7' }, request: jira.request, kv: memoryKv(), now: NOW });
  assert.equal(result.total, 50);
  assert.equal(result.more, true);
  assert.equal(result.buckets.notMapped, 50);
  assert.equal(result.verdictText, 'None of these items has a fresh map of yours.');
});

test('releaseView rejects a version id that is not a number without calling Jira (invented data)', async () => {
  for (const versionId of ['10100 OR project = SEC', '', undefined, '-1']) {
    const jira = fakeSearch(200, { issues: [] });
    const result = await releaseView({ context: PAGE, payload: { versionId }, request: jira.request, kv: memoryKv(), now: NOW });
    assert.deepEqual(result, { ok: false, reason: 'badVersion', text: BAD_VERSION_TEXT });
    assert.equal(jira.calls.length, 0);
  }
});

test('releaseView refuses outside the project page and reads nothing (invented data)', async () => {
  for (const context of [PANEL, { accountId: 'ACCOUNT_ID' }, { extension: PAGE.extension }, undefined]) {
    const jira = fakeSearch(200, { issues: [issue(1)] });
    const kv = memoryKv();
    const result = await releaseView({ context, payload: { versionId: '1' }, request: jira.request, kv, now: NOW });
    assert.deepEqual(result, { ok: false, reason: 'projectPageOnly', text: PROJECT_PAGE_ONLY_TEXT });
    assert.equal(jira.calls.length, 0);
    assert.equal(kv.reads.length, 0);
  }
});

test('releaseView reports a failed or thrown search and reads no storage (invented data)', async () => {
  const kv = memoryKv();
  const bad = fakeSearch(400, { errorMessages: ["The value '99' does not exist for the field 'fixVersion'."] });
  let result = await releaseView({ context: PAGE, payload: { versionId: '99' }, request: bad.request, kv, now: NOW });
  assert.deepEqual(result, { ok: false, reason: 'searchFailed', text: SEARCH_FAILED_TEXT });
  const thrown = async () => {
    throw new Error('socket hang up');
  };
  result = await releaseView({ context: PAGE, payload: { versionId: '99' }, request: thrown, kv, now: NOW });
  assert.equal(result.reason, 'searchFailed');
  assert.equal(kv.reads.length, 0);
});

test('releaseView counts fresh maps with nothing found by number of maps (invented data)', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, snapshotOf(1));
  const jira = fakeSearch(200, { issues: [issue(1), issue(2)] });
  const result = await releaseView({ context: PAGE, payload: { versionId: '5' }, request: jira.request, kv, now: NOW });
  assert.equal(result.verdictText, 'Nothing found in your 1 fresh map');
});

test('releaseVersions lists unreleased versions first and drops archived ones (invented data)', async () => {
  const jira = fakeSearch(200, [
    { id: '1', name: '1.0', released: true, archived: false },
    { id: '2', name: '1.1', released: true, archived: false },
    { id: '3', name: '0.9', released: true, archived: true },
    { id: '4', name: '2.0', released: false, archived: false },
  ]);
  const result = await releaseVersions({ context: PAGE, request: jira.request });
  assert.deepEqual(jira.calls, ['/rest/api/3/project/PAY/versions']);
  assert.deepEqual(result, {
    ok: true,
    projectKey: 'PAY',
    versions: [
      { id: '4', name: '2.0', released: false },
      { id: '2', name: '1.1', released: true },
      { id: '1', name: '1.0', released: true },
    ],
  });
  const refused = await releaseVersions({ context: PANEL, request: jira.request });
  assert.equal(refused.reason, 'projectPageOnly');
  assert.equal(jira.calls.length, 1);
});

test('defineReleaseResolvers passes only the version id of the payload (invented data)', async () => {
  const handlers = {};
  const kv = memoryKv();
  await saveSnapshot(kv, snapshotOf(1, { items: [blocked] }));
  const jira = fakeSearch(200, { issues: [issue(1)] });
  defineReleaseResolvers({ define: (name, fn) => { handlers[name] = fn; } }, { request: jira.request, kv, now: () => NOW });
  assert.deepEqual(Object.keys(handlers).sort(), ['releaseVersions', 'releaseView']);
  const result = await handlers.releaseView({ context: PAGE, payload: { versionId: '10100', accountId: 'OTHER_ACCOUNT_ID' } });
  assert.equal(result.buckets.mappedByYou, 1);
  assert.deepEqual(kv.reads.slice(-1), [snapshotKey('10001', 'ACCOUNT_ID')]);
});
