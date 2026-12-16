import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyRun } from '../core/classify.js';
import { collectGraph, collectSource } from './collect.js';
import { buildQuery } from './query.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url))).value;
const ARI = 'ari:cloud:jira:CLOUD_ID:issue/66402';
const CANARY = 'ari:cloud:jira:CLOUD_ID:issue/1';

// Invented answers in the observed wire shape.
const page = (field, nodes, hasNextPage = false, endCursor = null) => ({
  data: { [field]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage, endCursor } } },
});
const fieldOf = (query) => {
  const id = query.match(/BlastRadius_(S\d)Page/)[1];
  return buildQuery(id).field;
};

// Records every call; `answer(query, variables, field)` decides the response.
const recorder = (answer) => {
  const calls = [];
  const request = async (query, variables) => {
    calls.push({ query, variables });
    return answer(query, variables, fieldOf(query));
  };
  return { request, calls };
};

const emptyEverywhere = (query, variables, field) => page(field, []);

test('one real page of pull requests reads as data', async () => {
  const { request, calls } = recorder(() => fixture('graph-pr-data').pullRequests);
  const result = await collectSource(request, 'S3', ARI);
  assert.equal(result.status, 'data');
  assert.equal(result.overCap, false);
  assert.equal(result.items[0].status, 'OPEN');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].variables, { id: ARI, after: null });
});

test('real empty deployments answer reads as empty', async () => {
  const { request } = recorder(() => fixture('graph-pr-data').deployments);
  const result = await collectSource(request, 'S4', ARI);
  assert.equal(result.status, 'empty');
  assert.deepEqual(result.items, []);
});

test('real refused answer gives error with its text and no items', async () => {
  const { request } = recorder(() => fixture('graph-resolver-raw').pullRequests.body);
  const result = await collectSource(request, 'S3', ARI);
  assert.equal(result.status, 'error');
  assert.deepEqual(result.items, []);
  assert.equal(result.errorText, 'User is not permitted to query this organization');
});

test('invented five pages: four calls, cursors passed on, overCap set', async () => {
  const { request, calls } = recorder((query, variables, field) => {
    const n = variables.after ? Number(variables.after.slice(1)) + 1 : 1;
    return page(field, [{ id: `pr${n}` }], true, `c${n}`);
  });
  const result = await collectSource(request, 'S3', ARI);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map((c) => c.variables.after), [null, 'c1', 'c2', 'c3']);
  assert.equal(result.status, 'data');
  assert.equal(result.overCap, true);
  assert.equal(result.items.length, 4);
});

test('invented two pages: items joined, no overCap', async () => {
  const { request, calls } = recorder((query, variables, field) =>
    variables.after ? page(field, [{ id: 'b' }]) : page(field, [{ id: 'a' }], true, 'c1'),
  );
  const result = await collectSource(request, 'S3', ARI);
  assert.equal(calls.length, 2);
  assert.deepEqual(result.items.map((i) => i.id), ['a', 'b']);
  assert.equal(result.overCap, false);
});

test('invented limit on page two stops with limit and drops items', async () => {
  const { request, calls } = recorder((query, variables, field) =>
    variables.after ? { errors: [{ message: 'Rate limit exceeded' }], data: { [field]: null } } : page(field, [{ id: 'a' }], true, 'c1'),
  );
  const result = await collectSource(request, 'S3', ARI);
  assert.equal(calls.length, 2);
  assert.equal(result.status, 'limit');
  assert.deepEqual(result.items, []);
});

test('invented: source with data gets no canary read', async () => {
  const { request, calls } = recorder((query, variables, field) => page(field, [{ id: 'x' }]));
  const graph = await collectGraph(request, ARI, { S3: CANARY, S4: CANARY, S5: CANARY });
  assert.equal(calls.length, 3);
  for (const id of ['S3', 'S4', 'S5']) {
    assert.equal(graph[id].answer.status, 'data');
    assert.equal(graph[id].canary, undefined);
  }
});

test('invented: empty with no canary gives none', async () => {
  const { request, calls } = recorder(emptyEverywhere);
  const graph = await collectGraph(request, ARI, {});
  assert.equal(calls.length, 3);
  assert.deepEqual(graph.S3.canary, { status: 'none' });
});

test('invented: empty with a canary the user cannot browse gives cannotBrowse and no read', async () => {
  const { request, calls } = recorder(emptyEverywhere);
  const graph = await collectGraph(request, ARI, { notBrowsable: ['S4'] });
  assert.deepEqual(graph.S4.canary, { status: 'cannotBrowse' });
  assert.equal(calls.length, 3);
});

test('invented: canary re-read maps data, empty, error and limit', async () => {
  const canaryAnswers = {
    S3: (field) => page(field, [{ id: 'proof' }], true, 'c1'),
    S4: (field) => page(field, []),
    S5: (field) => ({ errors: [{ message: 'Rate limit exceeded' }], data: { [field]: null } }),
  };
  const { request, calls } = recorder((query, variables, field) => {
    if (variables.id !== CANARY) return page(field, []);
    const id = query.match(/BlastRadius_(S\d)Page/)[1];
    return canaryAnswers[id](field);
  });
  const graph = await collectGraph(request, ARI, { S3: CANARY, S4: CANARY, S5: CANARY });
  assert.deepEqual(graph.S3.canary, { status: 'data' });
  assert.deepEqual(graph.S4.canary, { status: 'empty' });
  assert.deepEqual(graph.S5.canary, { status: 'limit', errorText: 'Rate limit exceeded' });
  // The canary is read with one page only, even when more exist.
  assert.equal(calls.filter((c) => c.variables.id === CANARY).length, 3);
  assert.equal(calls.length, 6);
});

test('invented: canary error keeps its text', async () => {
  const { request } = recorder((query, variables, field) =>
    variables.id === CANARY ? { errors: [{ message: 'Boom' }], data: { [field]: null } } : page(field, []),
  );
  const graph = await collectGraph(request, ARI, { S3: CANARY });
  assert.deepEqual(graph.S3.canary, { status: 'error', errorText: 'Boom' });
});

test('invented worst case: every source over cap and canaries set, never above 15 calls', async () => {
  const { request, calls } = recorder((query, variables, field) => page(field, [{ id: 'x' }], true, 'c'));
  await collectGraph(request, ARI, { S3: CANARY, S4: CANARY, S5: CANARY });
  assert.equal(calls.length, 12);

  const empties = recorder((query, variables, field) => page(field, [], true, 'c'));
  await collectGraph(empties.request, ARI, { S3: CANARY, S4: CANARY, S5: CANARY });
  assert.ok(empties.calls.length <= 15);
});

test('output feeds classifyRun', async () => {
  const { request } = recorder((query, variables, field) =>
    variables.id === CANARY ? page(field, [{ id: 'proof' }]) : page(field, []),
  );
  const graph = await collectGraph(request, ARI, { S3: CANARY, notBrowsable: ['S4'] });
  const coverage = classifyRun({
    graphMode: 'on',
    links: { status: 'ok', refusedCount: 0 },
    remoteLinks: { status: 'ok' },
    graph,
  });
  assert.equal(coverage.S3.reason, 'emptyCanaryProof');
  assert.equal(coverage.S4.reason, 'canaryNotBrowsable');
  assert.equal(coverage.S5.reason, 'noCanary');
});

test('null edges pass their count on (invented answer in the observed shape)', async () => {
  const { request } = recorder((query, variables, field) => ({
    errors: [{ message: 'null node', path: [field, 'edges', 0, 'node'], extensions: { classification: 'NullValueInNonNullableField' } }],
    data: { [field]: { edges: [null], pageInfo: { hasNextPage: false } } },
  }));
  const result = await collectSource(request, 'S4', ARI);
  assert.deepEqual(result, { status: 'error', items: [], overCap: false, errorText: 'null node', nullNodes: 1 });
});

test('a canary that lists links with null records keeps its count and proves the empty answer (invented answers)', async () => {
  const { request } = recorder((query, variables, field) =>
    variables.id === CANARY
      ? {
        errors: [{ message: 'null node', path: [field, 'edges', 0, 'node'], extensions: { classification: 'NullValueInNonNullableField' } }],
        data: { [field]: { edges: [null], pageInfo: { hasNextPage: false } } },
      }
      : page(field, []),
  );
  const graph = await collectGraph(request, ARI, { S3: CANARY });
  assert.deepEqual(graph.S3.canary, { status: 'error', errorText: 'null node', nullNodes: 1 });
  const coverage = classifyRun({ graphMode: 'on', links: { status: 'ok', refusedCount: 0 }, remoteLinks: { status: 'ok' }, graph });
  assert.deepEqual(coverage.S3, { state: 'Seen', reason: 'emptyCanaryLinks', canaryLinks: 1 });
});
