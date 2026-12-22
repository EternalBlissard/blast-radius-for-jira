import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../core/classify.js';
import { CLASS } from '../core/impact.js';
import { saveSnapshot, snapshotKey, summaryKey } from '../store/snapshots.js';
import {
  BAD_ITEM_TEXT,
  BAD_VERSION_TEXT,
  EMPTY_VERSION_TEXT,
  ITEM_NOT_AVAILABLE_TEXT,
  PROJECT_PAGE_ONLY_TEXT,
  SEARCH_FAILED_TEXT,
  SEARCH_MAX,
  defineReleaseResolvers,
  releaseMapImpact,
  releasePrepare,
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

test('releaseView says so when the version has no work items (invented data)', async () => {
  const jira = fakeSearch(200, { issues: [] });
  const result = await releaseView({ context: PAGE, payload: { versionId: '5' }, request: jira.request, kv: memoryKv(), now: NOW });
  assert.equal(result.ok, true);
  assert.equal(result.total, 0);
  assert.equal(result.verdictText, EMPTY_VERSION_TEXT);
  assert.equal(EMPTY_VERSION_TEXT, 'This version has no work items.');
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
  defineReleaseResolvers({ define: (name, fn) => { handlers[name] = fn; } }, { request: jira.request, kv, now: () => NOW, log: () => {} });
  assert.deepEqual(Object.keys(handlers).sort(), ['releaseMapImpact', 'releasePrepare', 'releaseVersions', 'releaseView']);
  const result = await handlers.releaseView({ context: PAGE, payload: { versionId: '10100', accountId: 'OTHER_ACCOUNT_ID' } });
  assert.equal(result.buckets.mappedByYou, 1);
  assert.deepEqual(kv.reads.slice(-1), [snapshotKey('10001', 'ACCOUNT_ID')]);
});

// Jira as the caller for one batch run: the item search answers with `found`, the work item itself
// and its remote links answer as an item with no links. Every path asked is recorded.
const fakeJira = ({ found = [{ id: '10003', key: 'PAY-3', fields: { updated: OLD } }], searchStatus = 200 } = {}) => {
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    if (path.startsWith('/rest/api/3/search/jql?')) return { status: searchStatus, json: { issues: found } };
    if (path.includes('/remotelink')) return { status: 200, json: [] };
    const match = /^\/rest\/api\/3\/issue\/([^?/]+)\?/.exec(path);
    if (match) {
      const key = decodeURIComponent(match[1]);
      const raw = found.find((one) => one.key === key || one.id === key);
      if (raw) return { status: 200, json: { id: raw.id, key: raw.key, fields: { summary: 'Invented', updated: OLD, issuelinks: [] } } };
    }
    return { status: 404, json: { errorMessages: ['Issue does not exist or you do not have permission to see it.'] } };
  };
  return { request, calls };
};

const settingsOff = async () => ({ graph: 'off', canaries: {} });
const run = { versionId: '10100', issueKey: 'PAY-3' };

test('releasePrepare and releaseMapImpact refuse outside the project page and call nothing (invented data)', async () => {
  for (const context of [PANEL, { accountId: 'ACCOUNT_ID', extension: { type: 'jira:adminPage' } }, undefined]) {
    const jira = fakeJira();
    const kv = memoryKv();
    const prepared = await releasePrepare({ context, payload: run, request: jira.request, readSettings: settingsOff });
    assert.deepEqual(prepared, { ok: false, reason: 'projectPageOnly', text: PROJECT_PAGE_ONLY_TEXT });
    const mapped = await releaseMapImpact({ context, payload: run, request: jira.request, kv, now: NOW, readSettings: settingsOff });
    assert.equal(mapped.reason, 'projectPageOnly');
    assert.notEqual(mapped.state, 'snapshot');
    assert.equal(jira.calls.length, 0);
    assert.equal(kv.data.size, 0);
  }
});

test('releasePrepare and releaseMapImpact refuse a call without an account in the context (invented data)', async () => {
  const context = { ...PAGE, accountId: undefined };
  const jira = fakeJira();
  const kv = memoryKv();
  const payload = { ...run, accountId: 'ACCOUNT_ID' };
  assert.equal((await releasePrepare({ context, payload, request: jira.request, readSettings: settingsOff })).reason, 'projectPageOnly');
  const mapped = await releaseMapImpact({ context, payload, request: jira.request, kv, now: NOW, readSettings: settingsOff });
  assert.equal(mapped.reason, 'projectPageOnly');
  assert.equal(jira.calls.length, 0);
  assert.equal(kv.data.size, 0);
});

test('releasePrepare refuses a bad version id or a malformed key without calling Jira (invented data)', async () => {
  const jira = fakeJira();
  for (const versionId of ['10100 OR 1=1', '', undefined]) {
    const result = await releasePrepare({ context: PAGE, payload: { ...run, versionId }, request: jira.request, readSettings: settingsOff });
    assert.deepEqual(result, { ok: false, reason: 'badVersion', text: BAD_VERSION_TEXT });
  }
  for (const issueKey of ['PAY-3" OR key = "SEC-1', 'pay-3', 'PAY-0', 'PAY-', '10003', undefined, ['PAY-3']]) {
    const result = await releasePrepare({ context: PAGE, payload: { ...run, issueKey }, request: jira.request, readSettings: settingsOff });
    assert.deepEqual(result, { ok: false, reason: 'badItem', text: BAD_ITEM_TEXT });
  }
  assert.equal(jira.calls.length, 0);
});

test('releaseMapImpact refuses a key of another project without calling Jira or storing (invented data)', async () => {
  const jira = fakeJira({ found: [{ id: '20001', key: 'OPS-1' }] });
  const kv = memoryKv();
  const payload = { ...run, issueKey: 'OPS-1' };
  const mapped = await releaseMapImpact({ context: PAGE, payload, request: jira.request, kv, now: NOW, readSettings: settingsOff });
  assert.equal(mapped.reason, 'badItem');
  assert.equal(jira.calls.length, 0);
  assert.equal(kv.data.size, 0);
});

test('an item outside the version and an unreadable item get the same refusal (invented data)', async () => {
  const outside = fakeJira({ found: [] });
  const unreadable = fakeJira({ searchStatus: 400 });
  const thrown = async () => {
    throw new Error('socket hang up');
  };
  const results = [];
  for (const request of [outside.request, unreadable.request, thrown]) {
    const kv = memoryKv();
    results.push(await releasePrepare({ context: PAGE, payload: run, request, readSettings: settingsOff }));
    const mapped = await releaseMapImpact({ context: PAGE, payload: run, request, kv, now: NOW, readSettings: settingsOff });
    assert.equal(mapped.reason, 'itemNotAvailable');
    assert.equal(mapped.text, ITEM_NOT_AVAILABLE_TEXT);
    assert.equal(kv.data.size, 0);
  }
  for (const result of results) assert.deepEqual(result, { ok: false, reason: 'itemNotAvailable', text: ITEM_NOT_AVAILABLE_TEXT });
  assert.equal(outside.calls.length, 2);
});

test('the item check is one search as the caller, scoped to project, version and key (invented data)', async () => {
  const jira = fakeJira();
  await releasePrepare({ context: PAGE, payload: run, request: jira.request, readSettings: settingsOff });
  assert.equal(jira.calls.length, 1);
  const params = new URLSearchParams(jira.calls[0].split('?')[1]);
  assert.equal(params.get('jql'), 'project = "PAY" AND fixVersion = 10100 AND key = "PAY-3"');
  assert.equal(params.get('maxResults'), '1');
});

test('the services get the account from the context and the item from the search, not the payload (invented data)', async () => {
  // The search answers with the item under its current key, as Jira does for a moved item.
  const jira = fakeJira({ found: [{ id: '10007', key: 'PAY-7' }] });
  const kv = memoryKv();
  const payload = { ...run, accountId: 'OTHER_ACCOUNT_ID', issueId: '99999', extension: { issue: { id: '99999', key: 'PAY-9' } } };
  const prepared = await releasePrepare({ context: PAGE, payload, request: jira.request, readSettings: settingsOff });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.issueId, '10007');
  assert.equal(prepared.issueKey, 'PAY-7');
  const mapped = await releaseMapImpact({ context: PAGE, payload, request: jira.request, kv, now: NOW, readSettings: settingsOff });
  assert.equal(mapped.state, 'snapshot');
  assert.equal(mapped.snapshot.accountId, 'ACCOUNT_ID');
  assert.equal(mapped.snapshot.issueId, '10007');
  assert.equal(mapped.snapshot.issueKey, 'PAY-7');
  assert.deepEqual([...kv.data.keys()].sort(), [snapshotKey('10007', 'ACCOUNT_ID'), summaryKey('10007')].sort());
  assert.equal(jira.calls.some((path) => path.includes('PAY-9') || path.includes('99999')), false);
});

test('defineReleaseResolvers runs a whole batch item and writes one log line per call (invented data)', async () => {
  const handlers = {};
  const lines = [];
  const jira = fakeJira();
  const kv = memoryKv();
  const readSettings = async () => ({ graph: 'on', canaries: {} });
  defineReleaseResolvers(
    { define: (name, fn) => { handlers[name] = fn; } },
    { request: jira.request, kv, now: () => NOW, readSettings, log: (line) => lines.push(line) },
  );
  const prepared = await handlers.releasePrepare({ context: PAGE, payload: { ...run, accountId: 'OTHER_ACCOUNT_ID' } });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.graph, 'on');
  assert.equal(prepared.issueId, '10003');
  const empty = { answer: { status: 'empty', items: [], overCap: false }, calls: 1 };
  const pr = { id: 'pr-1', title: 'Invented PR', status: 'OPEN', url: 'https://example.invalid/pr/1' };
  const graph = { S3: { answer: { status: 'data', items: [pr], overCap: false }, calls: 1 }, S4: empty, S5: empty, calls: 3 };
  const mapped = await handlers.releaseMapImpact({ context: PAGE, payload: { ...run, graph } });
  assert.equal(mapped.state, 'snapshot');
  assert.equal(mapped.snapshot.accountId, 'ACCOUNT_ID');
  assert.deepEqual(mapped.snapshot.items.map((item) => item.id), ['pr-1']);
  assert.equal(mapped.snapshot.coverage.S3.state, STATE.SEEN);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith('BR|prepare|'));
  assert.ok(lines[0].includes('"issueKey":"PAY-3"'));
  assert.ok(lines[1].startsWith('BR|mapImpact|'));
  assert.ok(lines[1].includes('"issueKey":"PAY-3"'));
  assert.equal(lines.join('').includes('ACCOUNT_ID'), false);
});
