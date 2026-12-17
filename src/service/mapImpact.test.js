import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanGraph, mapImpact, toItem } from './mapImpact.js';
import { readView } from './views.js';
import { MAX_BYTES, snapshotKey, summaryKey } from '../store/snapshots.js';

// The pull request node comes from a real capture. Everything else below is invented.
// Ids are placeholders, never real ones.
const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url))).value;
const realPullRequest = fixture('graph-pr-data').pullRequests.data.jiraWorkItemLinkedExternalPullRequests.edges[0].node;

const NOW = '2026-12-09T12:00:00.000Z';
const context = (extra = {}) => ({
  accountId: 'ACCOUNT_ID',
  siteUrl: 'https://example.atlassian.net',
  extension: { issue: { id: '10001', key: 'PAY-3' } },
  ...extra,
});

const memoryKv = () => {
  const map = new Map();
  const sets = [];
  return {
    get: async (k) => map.get(k),
    set: async (k, v) => {
      sets.push(k);
      map.set(k, v);
    },
    map,
    sets,
  };
};

const blocks = (key) => ({ type: { name: 'Blocks', outward: 'blocks', inward: 'is blocked by' }, outwardIssue: { key } });
const linkedAnswer = (id, key) => ({
  status: 200,
  json: { id, key, fields: { summary: `Item ${key}`, status: { name: 'To Do', statusCategory: { key: 'new' } }, project: { key: 'PAY' } } },
});

/** Jira stub. `issues` maps a linked key to its answer; `remote` is the remote link answer. */
const jira = ({ root, links = [], issues = {}, remote = { status: 200, json: [] } } = {}) => {
  const paths = [];
  const request = async (path) => {
    paths.push(path);
    if (path.endsWith('/remotelink')) return remote;
    if (path.includes('/issue/PAY-3?')) {
      return (
        root || {
          status: 200,
          json: { id: '10001', key: 'PAY-3', fields: { summary: 'Root', updated: '2026-12-09T10:00:00.000Z', issuelinks: links } },
        }
      );
    }
    const key = Object.keys(issues).find((k) => path.includes(`/issue/${k}?`));
    return key ? issues[key] : { status: 404, json: {} };
  };
  return { request, paths };
};

const empty = () => ({ answer: { status: 'empty', items: [], overCap: false } });
const data = (items) => ({ answer: { status: 'data', items, overCap: false } });
const graphWith = (over = {}) => ({ S3: empty(), S4: empty(), S5: empty(), ...over });

test('mapImpact: stores links, remote links and graph items, and returns the stored snapshot', async () => {
  const kv = memoryKv();
  const { request } = jira({
    links: [blocks('PAY-1')],
    issues: { 'PAY-1': linkedAnswer('10002', 'PAY-1') },
    remote: { status: 200, json: [{ id: 7, object: { title: 'Runbook', url: 'https://example.atlassian.net/wiki/x' } }] },
  });
  const graph = graphWith({ S3: data([realPullRequest]), S5: data([{ id: 'goal-1', name: 'Faster checkout', key: 'GOAL-1', url: 'https://example.com/g' }]) });
  const view = await mapImpact({ context: context(), graph, request, kv, now: NOW });

  assert.equal(view.state, 'snapshot');
  assert.equal(view.rootChanged, false);
  const { snapshot } = view;
  assert.equal(snapshot.accountId, 'ACCOUNT_ID');
  assert.equal(snapshot.issueId, '10001');
  assert.equal(snapshot.collectedAt, NOW);
  assert.equal(snapshot.rootUpdatedAt, '2026-12-09T10:00:00.000Z');
  assert.deepEqual(snapshot.items.map((item) => [item.kind, item.class]), [
    ['workItem', 'Affected'],
    ['remoteLink', 'Context'],
    ['pullRequest', 'In flight'],
    ['goal', 'Context'],
  ]);
  assert.equal(snapshot.items[0].url, 'https://example.atlassian.net/browse/PAY-1');
  assert.deepEqual(snapshot.items[2], {
    kind: 'pullRequest', source: 'S3', id: realPullRequest.id, key: '#1', title: realPullRequest.title,
    url: realPullRequest.url, status: 'OPEN', class: 'In flight',
  });
  assert.equal(snapshot.coverage.S1.state, 'Seen');
  assert.deepEqual(snapshot.coverage.S3, { state: 'Seen', reason: 'items' });
  assert.deepEqual(snapshot.coverage.S4, { state: 'Unknown', reason: 'noCanary' });
});

test('mapImpact: the returned view equals what readView returns straight after', async () => {
  const kv = memoryKv();
  const { request } = jira({ links: [blocks('PAY-1')], issues: { 'PAY-1': linkedAnswer('10002', 'PAY-1') } });
  const written = await mapImpact({ context: context(), graph: graphWith({ S3: data([realPullRequest]) }), request, kv, now: NOW });
  const read = await readView({ context: context(), request, kv, now: NOW });
  assert.deepEqual(written, read);
});

test('mapImpact: identity, work item and graph mode in the payload change nothing (invented attack payload)', async () => {
  const kv = memoryKv();
  const { request, paths } = jira();
  const graph = { ...graphWith(), accountId: 'OTHER_ACCOUNT_ID', issueKey: 'SEC-1', issueId: '999', graphMode: 'off', mode: 'absent' };
  const view = await mapImpact({
    context: context(), graph, request, kv, now: NOW,
    // Beside `graph`: the resolver never passes these on, and the function has no such arguments.
    accountId: 'OTHER_ACCOUNT_ID', issueKey: 'SEC-1', issueId: '999', graphMode: 'off',
  });
  assert.equal(view.state, 'snapshot');
  assert.deepEqual(kv.sets, [snapshotKey('10001', 'ACCOUNT_ID'), summaryKey('10001')]);
  assert.equal(view.snapshot.accountId, 'ACCOUNT_ID');
  assert.equal(view.snapshot.issueKey, 'PAY-3');
  assert.equal(view.snapshot.coverage.S3.reason, 'noCanary');
  assert.equal(paths.some((path) => path.includes('SEC-1')), false);
});

test('mapImpact: no account or no work item in context fails without a read', async () => {
  const { request, paths } = jira();
  const kv = memoryKv();
  for (const ctx of [{}, { accountId: 'ACCOUNT_ID' }, { extension: { issue: { id: '10001', key: 'PAY-3' } } }]) {
    const view = await mapImpact({ context: ctx, graph: graphWith(), request, kv, now: NOW });
    assert.deepEqual(view, { state: 'failed', errorText: 'No signed-in user or no work item in context' });
  }
  assert.equal(paths.length, 0);
  assert.equal(kv.sets.length, 0);
});

test('mapImpact: refused root read returns refused; nothing else is read or stored', async () => {
  const kv = memoryKv();
  const { request, paths } = jira({ root: { status: 403, json: {} } });
  const view = await mapImpact({ context: context(), graph: graphWith({ S3: data([realPullRequest]) }), request, kv, now: NOW });
  assert.deepEqual(view, { state: 'refused' });
  assert.equal(paths.length, 1);
  assert.equal(kv.sets.length, 0);
});

test('mapImpact: failed root read returns failed; nothing is stored', async () => {
  const kv = memoryKv();
  const { request, paths } = jira({ root: { status: 500, json: {} } });
  const view = await mapImpact({ context: context(), graph: graphWith(), request, kv, now: NOW });
  assert.equal(view.state, 'failed');
  assert.match(view.errorText, /500/);
  assert.equal(paths.length, 1);
  assert.equal(kv.sets.length, 0);
});

test('mapImpact: graph mode off and absent ignore the payload graph whole', async () => {
  const graph = graphWith({ S3: data([realPullRequest]) });
  const off = await mapImpact({
    context: context(), graph, request: jira().request, kv: memoryKv(), now: NOW,
    readSettings: async () => ({ graph: 'off', canaries: {} }),
  });
  const absent = await mapImpact({ context: context(), graph, request: jira().request, kv: memoryKv(), now: NOW, graphAvailable: false });
  for (const [view, reason] of [[off, 'graphOff'], [absent, 'noGraphBuild']]) {
    assert.equal(view.state, 'snapshot');
    for (const id of ['S3', 'S4', 'S5']) assert.deepEqual(view.snapshot.coverage[id], { state: 'Not checked', reason });
    assert.deepEqual(view.snapshot.items, []);
  }
  const on = await mapImpact({ context: context(), graph, request: jira().request, kv: memoryKv(), now: NOW });
  assert.equal(on.snapshot.items.length, 1);
});

test('mapImpact: a payload claiming canary proof on an empty answer stays Unknown (invented payload)', async () => {
  const graph = graphWith({ S4: { answer: { status: 'empty', items: [], overCap: false }, canary: { status: 'data' } } });
  const view = await mapImpact({ context: context(), graph, request: jira().request, kv: memoryKv(), now: NOW });
  assert.deepEqual(view.snapshot.coverage.S4, { state: 'Unknown', reason: 'noCanary' });
});

test('mapImpact: canary results count only for a canary the caller can browse (invented payload)', async () => {
  const empty = { status: 'empty', items: [], overCap: false };
  const settings = {
    graph: 'on',
    canaries: { S3: { issueId: '10003', issueKey: 'CAN-1' }, S4: { issueId: '10009', issueKey: 'SEC-9' } },
  };
  const run = (graph) =>
    mapImpact({
      context: context({ cloudId: 'CLOUD_ID' }),
      graph,
      // The caller can open canary 10003 and is refused canary 10009.
      request: jira({ issues: { 10003: { status: 200, json: { id: '10003' } } } }).request,
      kv: memoryKv(),
      now: NOW,
      readSettings: async () => settings,
    });
  const claimed = { answer: empty, canary: { status: 'data' } };
  const view = await run({ S3: claimed, S4: claimed, S5: claimed });
  assert.deepEqual(view.snapshot.coverage.S3, { state: 'Seen', reason: 'emptyCanaryProof' });
  assert.deepEqual(view.snapshot.coverage.S4, { state: 'Unknown', reason: 'canaryNotBrowsable' });
  assert.deepEqual(view.snapshot.coverage.S5, { state: 'Unknown', reason: 'noCanary' });
  assert.equal(JSON.stringify(view).includes('SEC-9'), false);

  const blind = await run({ S3: { answer: empty, canary: { status: 'empty' } }, S4: claimed, S5: claimed });
  assert.equal(blind.snapshot.coverage.S3.reason, 'canaryBlind');
  const missing = await run({ S3: { answer: empty }, S4: claimed, S5: claimed });
  assert.equal(missing.snapshot.coverage.S3.reason, 'canaryError');
  const odd = await run({ S3: { answer: empty, canary: { status: 'cannotBrowse' } }, S4: claimed, S5: claimed });
  assert.equal(odd.snapshot.coverage.S3.reason, 'canaryError');
});

test('mapImpact: a payload claiming data with no usable node is not Seen (invented payload)', async () => {
  const graph = graphWith({ S3: { answer: { status: 'data', items: [null, 'x', { title: 'no id' }] } } });
  const view = await mapImpact({ context: context(), graph, request: jira().request, kv: memoryKv(), now: NOW });
  assert.deepEqual(view.snapshot.coverage.S3, { state: 'Unknown', reason: 'noCanary' });
  assert.deepEqual(view.snapshot.items, []);
});

test('mapImpact: malformed graph payloads read as Not checked and never throw (invented payloads)', async () => {
  const bad = [undefined, null, 'graph', 42, [], {}, { S3: 'x', S4: null, S5: { answer: 'x' } },
    { S3: { answer: { status: 'data', items: null } }, S4: { answer: { status: 'weird', items: [] } }, S5: { answer: { items: [] } } }];
  for (const graph of bad) {
    const view = await mapImpact({ context: context(), graph, request: jira().request, kv: memoryKv(), now: NOW });
    assert.equal(view.state, 'snapshot');
    for (const id of ['S3', 'S4', 'S5']) {
      assert.deepEqual(view.snapshot.coverage[id], { state: 'Not checked', reason: 'error', errorText: 'No graph answer received' });
    }
    assert.deepEqual(view.snapshot.items, []);
  }
});

test('mapImpact: one refused linked item becomes one hidden item with no key, title or url', async () => {
  const { request } = jira({
    links: [blocks('PAY-1'), { ...blocks('SEC-9'), outwardIssue: { key: 'SEC-9', fields: { summary: 'Secret title' } } }],
    issues: { 'PAY-1': linkedAnswer('10002', 'PAY-1'), 'SEC-9': { status: 403, json: {} } },
  });
  const view = await mapImpact({ context: context(), graph: graphWith(), request, kv: memoryKv(), now: NOW });
  const hidden = view.snapshot.items.filter((item) => item.kind === 'hidden');
  assert.equal(hidden.length, 1);
  assert.deepEqual(hidden[0], { kind: 'hidden', source: 'S1', id: 'hidden-1', class: 'Hidden' });
  assert.deepEqual(view.snapshot.coverage.S1, { state: 'Not permitted', reason: 'hiddenLinked' });
  assert.equal(JSON.stringify(view).includes('SEC-9'), false);
  assert.equal(JSON.stringify(view).includes('Secret title'), false);
});

test('mapImpact: no browse link when the context has no https site address', async () => {
  const run = (extra) => {
    const { request } = jira({ links: [blocks('PAY-1')], issues: { 'PAY-1': linkedAnswer('10002', 'PAY-1') } });
    return mapImpact({ context: context(extra), graph: graphWith(), request, kv: memoryKv(), now: NOW });
  };
  for (const siteUrl of [undefined, 42, 'javascript:alert(1)']) {
    const view = await run({ siteUrl });
    assert.equal('url' in view.snapshot.items[0], false);
  }
});

test('mapImpact: a map too large to store surfaces as failed (invented data)', async () => {
  const kv = memoryKv();
  const big = Array.from({ length: Math.ceil(MAX_BYTES / 200) + 50 }, (_, i) => ({ id: `pr-${i}`, title: 't'.repeat(200), status: 'OPEN' }));
  const view = await mapImpact({ context: context(), graph: graphWith({ S3: data(big) }), request: jira().request, kv, now: NOW });
  assert.deepEqual(view, { state: 'failed', reason: 'tooLarge' });
  assert.equal(kv.sets.length, 0);
});

test('mapImpact: a root item with an unusable id surfaces as the bare badIssueId code (invented data)', async () => {
  const kv = memoryKv();
  const root = { status: 200, json: { id: 'not-a-number', key: 'PAY-3', fields: { summary: 'Root', updated: NOW, issuelinks: [] } } };
  const view = await mapImpact({ context: context(), graph: graphWith(), request: jira({ root }).request, kv, now: NOW });
  assert.deepEqual(view, { state: 'failed', reason: 'badIssueId' });
  assert.equal(kv.sets.length, 0);
});

test('mapImpact: deployments classify with the latest per environment (invented nodes)', async () => {
  const env = { id: 'env-1', type: 'STAGING', secret: { nested: true } };
  const nodes = [
    { id: 'd1', displayName: 'Build 1', state: 'SUCCESSFUL', url: 'https://ci.example.com/1', lastUpdatedAt: '2026-12-08T10:00:00.000Z', environment: env },
    { id: 'd2', displayName: 'Build 2', state: 'IN_PROGRESS', url: 'http://ci.example.com/2', lastUpdatedAt: '2026-12-09T10:00:00.000Z', environment: env },
    { id: 'd3', displayName: 'Build 3', state: 'SUCCESSFUL' },
  ];
  const view = await mapImpact({ context: context(), graph: graphWith({ S4: data(nodes) }), request: jira().request, kv: memoryKv(), now: NOW });
  assert.deepEqual(view.snapshot.items.map((item) => item.class), ['Context', 'In flight', 'Unmapped status']);
  assert.deepEqual(view.snapshot.items[1], {
    kind: 'deployment', source: 'S4', id: 'd2', title: 'Build 2', status: 'IN_PROGRESS',
    environment: { id: 'env-1', type: 'STAGING' }, class: 'In flight',
  });
  assert.equal('environment' in view.snapshot.items[2], false);
});

test('cleanGraph: keeps a well-formed answer, drops null nodes, bounds the rest (invented payload)', () => {
  const cleaned = cleanGraph({
    S3: { answer: { status: 'data', items: [null, realPullRequest, 7], overCap: 'yes', extra: 1 }, canary: { status: 'data' } },
    S4: { answer: { status: 'limit', items: [{ id: 'd1' }], errorText: 'x'.repeat(400) } },
    S5: { answer: { status: 'empty', items: [], overCap: true, errorText: 5 } },
    S9: { answer: { status: 'data', items: [{ id: 'x' }] } },
  });
  assert.deepEqual(Object.keys(cleaned), ['S3', 'S4', 'S5']);
  assert.deepEqual(cleaned.S3, { answer: { status: 'data', items: [realPullRequest], overCap: false } });
  assert.equal(cleaned.S4.answer.status, 'limit');
  assert.deepEqual(cleaned.S4.answer.items, []);
  assert.equal(cleaned.S4.answer.errorText.length, 300);
  assert.deepEqual(cleaned.S5, { answer: { status: 'empty', items: [], overCap: true }, canary: { status: 'none' } });
});

test('toItem: string fields only, https links only, no id no item (invented nodes)', () => {
  assert.deepEqual(toItem('S3', realPullRequest), {
    kind: 'pullRequest', source: 'S3', id: realPullRequest.id, title: realPullRequest.title, status: 'OPEN', key: '#1', url: realPullRequest.url,
  });
  assert.deepEqual(toItem('S5', { id: 'g1', name: { html: '<b>' }, key: 'GOAL-1', url: 'javascript:alert(1)' }), {
    kind: 'goal', source: 'S5', id: 'g1', key: 'GOAL-1',
  });
  assert.deepEqual(toItem('S4', { id: 'd1', displayName: 'Build', state: 'FAILED', environment: 'prod' }), {
    kind: 'deployment', source: 'S4', id: 'd1', title: 'Build', status: 'FAILED',
  });
  assert.equal(toItem('S3', { title: 'no id' }), null);
  assert.equal(toItem('S3', { id: 42 }), null);
  assert.equal(toItem('S1', { id: 'x' }), null);
  assert.equal(toItem('S3', null), null);
});

test('cleanGraph: keeps a null-node count on an error only, and only a bounded whole number (invented payload)', () => {
  const error = (nullNodes) => ({ answer: { status: 'error', items: [], errorText: 'x', nullNodes } });
  const cleaned = cleanGraph({ S3: error(2), S4: error(26), S5: error('2') });
  assert.equal(cleaned.S3.answer.nullNodes, 2);
  assert.equal('nullNodes' in cleaned.S4.answer, false);
  assert.equal('nullNodes' in cleaned.S5.answer, false);
  const onData = cleanGraph({ S3: { answer: { status: 'data', items: [realPullRequest], nullNodes: 2 } } });
  assert.equal('nullNodes' in onData.S3.answer, false);
});

test('cleanGraph: a canary null-node count passes only on an error, as a bounded whole number (invented payload)', () => {
  const empty = { status: 'empty', items: [] };
  const canaries = { S3: 'ari:cloud:jira:CLOUD_ID:issue/10003' };
  const canaryOf = (canary) => cleanGraph({ S3: { answer: empty, canary } }, canaries).S3.canary;
  assert.deepEqual(canaryOf({ status: 'error', errorText: 'x', nullNodes: 1 }), { status: 'error', errorText: 'x', nullNodes: 1 });
  for (const nullNodes of [0, -1, 1.5, '1', 1000, null]) {
    assert.equal('nullNodes' in canaryOf({ status: 'error', nullNodes }), false, `nullNodes ${nullNodes}`);
  }
  assert.deepEqual(canaryOf({ status: 'limit', nullNodes: 1 }), { status: 'limit' });
  assert.deepEqual(canaryOf({ status: 'data', nullNodes: 1 }), { status: 'data' });
  assert.deepEqual(canaryOf({ status: 'empty', nullNodes: 1 }), { status: 'empty' });
  const sent = { answer: empty, canary: { status: 'error', nullNodes: 1 } };
  assert.deepEqual(cleanGraph({ S3: sent }, {}).S3.canary, { status: 'none' });
  assert.deepEqual(cleanGraph({ S3: sent }, { ...canaries, notBrowsable: ['S3'] }).S3.canary, { status: 'cannotBrowse' });
});

test('mapImpact: a canary listing links with null records proves the empty answer and is stored (invented payload)', async () => {
  const settings = { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'CAN-1' } } };
  const kv = memoryKv();
  const graph = graphWith({
    S3: { answer: { status: 'empty', items: [], overCap: false }, canary: { status: 'error', errorText: 'null node', nullNodes: 1 } },
  });
  const view = await mapImpact({
    context: context({ cloudId: 'CLOUD_ID' }),
    graph,
    request: jira({ issues: { 10003: { status: 200, json: { id: '10003' } } } }).request,
    kv,
    now: NOW,
    readSettings: async () => settings,
  });
  const expected = { state: 'Seen', reason: 'emptyCanaryLinks', canaryLinks: 1 };
  assert.deepEqual(view.snapshot.coverage.S3, expected);
  assert.deepEqual((await kv.get(snapshotKey('10001', 'ACCOUNT_ID'))).coverage.S3, expected);
});
