import test from 'node:test';
import assert from 'node:assert/strict';
import { graphMode, prepare, readView } from './views.js';
import { saveSnapshot } from '../store/snapshots.js';

// All data below is invented. Ids are placeholders, never real ones.
const NOW = '2026-12-08T12:00:00.000Z';
const context = (accountId = 'ACCOUNT_ID') => ({ accountId, extension: { issue: { id: '10001', key: 'PAY-3' } } });
const memoryKv = () => {
  const map = new Map();
  return { get: async (k) => map.get(k), set: async (k, v) => { map.set(k, v); }, delete: async (k) => { map.delete(k); }, map };
};
const rootAnswer = (updated = '2026-12-08T10:00:00.000Z') => ({
  status: 200,
  json: { id: '10001', key: 'PAY-3', fields: { summary: 'Root', updated, issuelinks: [] } },
});
const snapshot = (accountId, collectedAt) => ({
  version: 1, issueId: '10001', issueKey: 'PAY-3', accountId, collectedAt, rootUpdatedAt: '2026-12-08T10:00:00.000Z',
  coverage: {}, items: [{ kind: 'workItem', source: 'S1', id: '10002', key: 'PAY-1', title: 'Linked', class: 'Related' }],
});

test('graphMode: on, off and absent', () => {
  assert.equal(graphMode({ graph: 'on' }, true), 'on');
  assert.equal(graphMode({ graph: 'off' }, true), 'off');
  assert.equal(graphMode({ graph: 'on' }, false), 'absent');
});

test('prepare returns the mode from settings, and no canaries when none are set', async () => {
  assert.deepEqual(await prepare({ context: context() }), { ok: true, graph: 'on', canaries: {}, canaryKeys: {}, notBrowsable: [] });
  const off = await prepare({ context: context(), readSettings: async () => ({ graph: 'off', canaries: {} }) });
  assert.equal(off.graph, 'off');
  assert.equal((await prepare({ context: context(), graphAvailable: false })).graph, 'absent');
});

const canarySettings = {
  graph: 'on',
  canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' }, S4: { issueId: '10009', issueKey: 'SEC-9' }, S5: { issueId: '10003', issueKey: 'PAY-3' } },
};
// Jira stub: the caller can open item 10003 and is refused item 10009.
const canaryJira = () => {
  const paths = [];
  const request = async (path) => {
    paths.push(path);
    return path.includes('/issue/10003?') ? { status: 200, json: { id: '10003' } } : { status: 404, json: {} };
  };
  return { request, paths };
};

test('prepare returns browsable canaries with their keys, and a refused canary by source id only', async () => {
  const jira = canaryJira();
  const result = await prepare({
    context: { ...context(), cloudId: 'CLOUD_ID' },
    request: jira.request,
    readSettings: async () => canarySettings,
  });
  assert.deepEqual(result, {
    ok: true,
    graph: 'on',
    canaries: { S3: 'ari:cloud:jira:CLOUD_ID:issue/10003', S5: 'ari:cloud:jira:CLOUD_ID:issue/10003' },
    canaryKeys: { S3: 'PAY-3', S5: 'PAY-3' },
    notBrowsable: ['S4'],
  });
  assert.equal(JSON.stringify(result).includes('SEC-9'), false);
  assert.equal(JSON.stringify(result).includes('10009'), false);
  // One browse check per distinct item.
  assert.equal(jira.paths.length, 2);
});

test('prepare offers no canary when graph sources are off or the context has no cloud id', async () => {
  const jira = canaryJira();
  const off = await prepare({
    context: { ...context(), cloudId: 'CLOUD_ID' },
    request: jira.request,
    readSettings: async () => ({ ...canarySettings, graph: 'off' }),
  });
  assert.deepEqual(off, { ok: true, graph: 'off', canaries: {}, canaryKeys: {}, notBrowsable: [] });
  const noCloud = await prepare({ context: context(), request: jira.request, readSettings: async () => canarySettings });
  assert.deepEqual(noCloud, { ok: true, graph: 'on', canaries: {}, canaryKeys: {}, notBrowsable: [] });
  assert.equal(jira.paths.length, 0);
});

test('prepare refuses a call with no account in context', async () => {
  assert.deepEqual(await prepare({ context: {} }), { ok: false, reason: 'noAccount' });
});

test('readView: refused root read returns refused and never touches storage', async () => {
  let touched = false;
  const kv = { get: async () => { touched = true; } };
  const view = await readView({ context: context(), request: async () => ({ status: 404, json: {} }), kv, now: NOW });
  assert.deepEqual(view, { state: 'refused' });
  assert.equal(touched, false);
});

test('readView: failed root read returns failed with the error text', async () => {
  const view = await readView({ context: context(), request: async () => ({ status: 500, json: {} }), kv: memoryKv(), now: NOW });
  assert.equal(view.state, 'failed');
  assert.match(view.errorText, /500/);
});

test('readView: no map yet', async () => {
  const view = await readView({ context: context(), request: async () => rootAnswer(), kv: memoryKv(), now: NOW });
  assert.deepEqual(view, { state: 'none' });
});

test('readView: the collector gets the snapshot; another account gets the time only', async () => {
  const kv = memoryKv();
  const saved = await saveSnapshot(kv, snapshot('ACCOUNT_ID', '2026-12-08T11:00:00.000Z'));
  assert.equal(saved.ok, true);
  const own = await readView({ context: context('ACCOUNT_ID'), request: async () => rootAnswer(), kv, now: NOW });
  assert.equal(own.state, 'snapshot');
  assert.equal(own.rootChanged, false);
  assert.equal(own.snapshot.items.length, 1);
  const other = await readView({ context: context('OTHER_ACCOUNT_ID'), request: async () => rootAnswer(), kv, now: NOW });
  assert.deepEqual(other, { state: 'summary', collectedAt: '2026-12-08T11:00:00.000Z' });
});

test('readView: root updated after collection marks the snapshot as changed', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, snapshot('ACCOUNT_ID', '2026-12-08T11:00:00.000Z'));
  const view = await readView({ context: context(), request: async () => rootAnswer('2026-12-08T11:30:00.000Z'), kv, now: NOW });
  assert.equal(view.rootChanged, true);
});

test('readView: a snapshot older than 24 hours returns the time only', async () => {
  const kv = memoryKv();
  await saveSnapshot(kv, snapshot('ACCOUNT_ID', '2026-12-07T10:00:00.000Z'));
  const view = await readView({ context: context(), request: async () => rootAnswer(), kv, now: NOW });
  assert.deepEqual(view, { state: 'expired', collectedAt: '2026-12-07T10:00:00.000Z' });
});
