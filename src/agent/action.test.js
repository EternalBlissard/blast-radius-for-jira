import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { action, requestOf } from './action.js';
import { snapshotKey, summaryKey } from '../store/snapshots.js';
import { REFUSED_MESSAGE } from '../core/text.js';

const fixture = JSON.parse(readFileSync(new URL('../../fixtures/rovo-action-payload.json', import.meta.url), 'utf8'));
const realPayload = fixture.value.payload;
const realContext = fixture.value.contextArg;

const T0 = '2026-12-01T10:00:00.000Z';
const NOW = '2026-12-01T12:00:00.000Z';

const memoryKv = (entries = {}) => {
  const map = new Map(Object.entries(entries));
  const writes = [];
  return {
    reads: [],
    writes,
    get: async function get(key) {
      this.reads.push(key);
      return map.get(key);
    },
    set: async (key) => {
      writes.push(key);
    },
  };
};

// Invented Jira answers: the root item as the user sees it.
const jira = (status, issue) => {
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    if (status !== 200) return { status, json: { errorMessages: ['nope'] } };
    return { status, json: { id: issue.id, key: issue.key, fields: { summary: 's', updated: issue.updated, issuelinks: [] } } };
  };
  return { request, calls };
};

const snapshot = (accountId) => ({
  version: 1, issueId: '66402', issueKey: 'PAY-3', accountId, collectedAt: T0, rootUpdatedAt: T0,
  coverage: { S1: { state: 'Seen', reason: 'answered' } }, items: [],
});

test('real fixture: account and open work item come from payload.context', () => {
  assert.deepEqual(requestOf(realPayload), { accountId: 'ACCOUNT_ID', issueRef: 'PAY-3' });
});

test('invented: the issueKey input wins over the open work item', () => {
  assert.equal(requestOf({ ...realPayload, issueKey: ' PAY-7 ' }).issueRef, 'PAY-7');
});

test('invented: an accountId input is ignored', () => {
  const payload = { ...realPayload, accountId: 'OTHER', context: { ...realPayload.context, accountId: undefined } };
  assert.equal(requestOf(payload).accountId, undefined);
});

test('real fixture payload, invented store: own snapshot is answered and nothing is written', async () => {
  const kv = memoryKv({ [snapshotKey('66402', 'ACCOUNT_ID')]: snapshot('ACCOUNT_ID') });
  const { request, calls } = jira(200, { id: '66402', key: 'PAY-3', updated: '2026-12-01T11:00:00.000Z' });
  const answer = await action(realPayload, realContext, { request, kv, now: NOW });
  assert.equal(answer.kind, 'snapshot');
  assert.equal(answer.stale, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^\/rest\/api\/3\/issue\/PAY-3\?/);
  assert.deepEqual(kv.reads, [snapshotKey('66402', 'ACCOUNT_ID')]);
  assert.deepEqual(kv.writes, []);
});

test('invented: refused root is answered before storage is read', async () => {
  const kv = memoryKv({ [summaryKey('66402')]: { issueId: '66402', collectedAt: T0 } });
  const { request } = jira(404);
  const answer = await action(realPayload, realContext, { request, kv, now: NOW });
  assert.deepEqual(answer, { kind: 'refused', message: REFUSED_MESSAGE });
  assert.deepEqual(kv.reads, []);
});

test('invented: another account snapshot is never read, only the summary', async () => {
  const kv = memoryKv({
    [snapshotKey('66402', 'OTHER_ACCOUNT')]: snapshot('OTHER_ACCOUNT'),
    [summaryKey('66402')]: { issueId: '66402', collectedAt: T0 },
  });
  const { request } = jira(200, { id: '66402', key: 'PAY-3', updated: T0 });
  const answer = await action(realPayload, realContext, { request, kv, now: NOW });
  assert.equal(answer.kind, 'summary');
  assert.ok(!kv.reads.includes(snapshotKey('66402', 'OTHER_ACCOUNT')));
});

test('invented: no map gives the none sentence with the canonical key', async () => {
  const { request } = jira(200, { id: '66402', key: 'PAY-3', updated: T0 });
  const answer = await action({ ...realPayload, issueKey: 'pay-3' }, realContext, { request, kv: memoryKv(), now: NOW });
  assert.equal(answer.message, 'No impact map for PAY-3. Open the work item and press Map impact');
});

test('invented: Jira error or missing account gives the fallback without raw text', async () => {
  const { request } = jira(500);
  const failed = await action(realPayload, realContext, { request, kv: memoryKv(), now: NOW });
  assert.equal(failed.kind, 'failed');
  assert.ok(!JSON.stringify(failed).includes('nope'));
  const noAccount = await action({ context: { jira: { issueKey: 'PAY-3' } } }, realContext, {
    request: jira(200, { id: '1', key: 'PAY-3' }).request, kv: memoryKv(), now: NOW,
  });
  assert.equal(noAccount.kind, 'failed');
});
