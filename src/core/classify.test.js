import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STATE, classifyRun, readGraphAnswer } from './classify.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url))).value;
const PR = 'jiraWorkItemLinkedExternalPullRequests';
const DEPLOY = 'jiraWorkItemLinkedExternalDeployments';

const empty = { status: 'empty', items: [], hasNextPage: false };
const data = { status: 'data', items: [{}], hasNextPage: false };
const run = (overrides = {}) => ({
  graphMode: 'on',
  links: { status: 'ok', refusedCount: 0 },
  remoteLinks: { status: 'ok' },
  graph: { S3: { answer: data }, S4: { answer: data }, S5: { answer: data } },
  ...overrides,
});

test('real pull request answer reads as data', () => {
  const answer = readGraphAnswer(fixture('graph-pr-data').pullRequests, PR);
  assert.equal(answer.status, 'data');
  assert.equal(answer.items[0].status, 'OPEN');
});

test('real empty deployments answer reads as empty', () => {
  assert.equal(readGraphAnswer(fixture('graph-pr-data').deployments, DEPLOY).status, 'empty');
});

test('real refused answer (HTTP 200 with errors) reads as error, never as empty', () => {
  const refused = fixture('graph-resolver-raw').pullRequests;
  assert.equal(refused.status, 200);
  const answer = readGraphAnswer(refused.body, PR);
  assert.equal(answer.status, 'error');
  assert.match(answer.errorText, /not permitted/);
});

test('errors naming a rate limit read as limit (invented shape, none observed)', () => {
  assert.equal(readGraphAnswer({ errors: [{ message: 'Rate limit exceeded' }] }, PR).status, 'limit');
  assert.equal(readGraphAnswer({ errors: [{ message: 'x', extensions: { statusCode: 429 } }] }, PR).status, 'limit');
});

test('missing response or null field reads as error', () => {
  assert.equal(readGraphAnswer(undefined, PR).status, 'error');
  assert.equal(readGraphAnswer({ data: { [PR]: null } }, PR).status, 'error');
});

test('all sources answering gives Seen everywhere', () => {
  const result = classifyRun(run());
  for (const id of ['S1', 'S2', 'S3', 'S4', 'S5']) assert.equal(result[id].state, STATE.SEEN);
});

test('S1: refused linked item is Not permitted; link cap wins as Not checked', () => {
  assert.equal(classifyRun(run({ links: { status: 'ok', refusedCount: 1 } })).S1.state, STATE.NOT_PERMITTED);
  const capped = classifyRun(run({ links: { status: 'ok', refusedCount: 1, overCap: true } })).S1;
  assert.deepEqual(capped, { state: STATE.NOT_CHECKED, reason: 'linkCap' });
});

test('S2: refused read is Not checked, never Not permitted', () => {
  const result = classifyRun(run({ remoteLinks: { status: 'error', errorText: '403' } })).S2;
  assert.deepEqual(result, { state: STATE.NOT_CHECKED, reason: 'error', errorText: '403' });
});

test('empty graph answer without a canary is Unknown', () => {
  const graph = { S3: { answer: empty }, S4: { answer: data }, S5: { answer: data } };
  assert.deepEqual(classifyRun(run({ graph })).S3, { state: STATE.UNKNOWN, reason: 'noCanary' });
});

test('empty graph answer by canary outcome', () => {
  const s3 = (canary) => classifyRun(run({ graph: { S3: { answer: empty, canary }, S4: { answer: data }, S5: { answer: data } } })).S3;
  assert.deepEqual(s3({ status: 'cannotBrowse' }), { state: STATE.UNKNOWN, reason: 'canaryNotBrowsable' });
  assert.deepEqual(s3({ status: 'data' }), { state: STATE.SEEN, reason: 'emptyCanaryProof' });
  assert.deepEqual(s3({ status: 'empty' }), { state: STATE.NOT_CHECKED, reason: 'canaryBlind' });
  assert.equal(s3({ status: 'error', errorText: 'boom' }).reason, 'canaryError');
});

test('a limit on one source distrusts empty answers elsewhere, even with canary proof', () => {
  const graph = {
    S3: { answer: { status: 'limit', items: [], errorText: 'Rate limit' } },
    S4: { answer: empty, canary: { status: 'data' } },
    S5: { answer: data },
  };
  const result = classifyRun(run({ graph }));
  assert.equal(result.S3.reason, 'limit');
  assert.deepEqual(result.S4, { state: STATE.NOT_CHECKED, reason: 'limitElsewhere' });
  assert.equal(result.S5.state, STATE.SEEN);
});

test('a limit on a canary read also distrusts empty answers', () => {
  const graph = { S3: { answer: empty, canary: { status: 'limit' } }, S4: { answer: empty }, S5: { answer: data } };
  const result = classifyRun(run({ graph }));
  assert.equal(result.S3.reason, 'limitElsewhere');
  assert.equal(result.S4.reason, 'limitElsewhere');
});

test('an error on one graph source leaves the others alone', () => {
  const graph = { S3: { answer: { status: 'error', items: [], errorText: 'x' } }, S4: { answer: data }, S5: { answer: empty } };
  const result = classifyRun(run({ graph }));
  assert.equal(result.S3.state, STATE.NOT_CHECKED);
  assert.equal(result.S4.state, STATE.SEEN);
  assert.equal(result.S5.state, STATE.UNKNOWN);
});

test('over the page cap is Not checked', () => {
  const graph = { S3: { answer: { ...data, overCap: true } }, S4: { answer: data }, S5: { answer: data } };
  assert.deepEqual(classifyRun(run({ graph })).S3, { state: STATE.NOT_CHECKED, reason: 'overCap' });
});

test('graph switched off or absent sets S3 to S5 Not checked and keeps S1, S2', () => {
  const off = classifyRun(run({ graphMode: 'off', graph: {} }));
  assert.equal(off.S1.state, STATE.SEEN);
  for (const id of ['S3', 'S4', 'S5']) assert.deepEqual(off[id], { state: STATE.NOT_CHECKED, reason: 'graphOff' });
  assert.equal(classifyRun(run({ graphMode: 'absent', graph: {} })).S4.reason, 'noGraphBuild');
});

// Invented answer in the shape observed for linked items the graph will not return:
// the edges are null and there is one null-value error per edge.
const nullEdges = (field, n, extra = {}) => ({
  errors: Array.from({ length: n }, (_, i) => ({
    message: `The field at path '/${field}/edges[${i}]/node' was declared as a non null type`,
    path: [field, 'edges', i, 'node'],
    extensions: { classification: 'NullValueInNonNullableField' },
  })),
  data: { [field]: { edges: Array.from({ length: n }, () => null), pageInfo: { hasNextPage: false } } },
  ...extra,
});

test('null edges read as an error with their count (invented answer)', () => {
  const answer = readGraphAnswer(nullEdges(PR, 3), PR);
  assert.equal(answer.status, 'error');
  assert.equal(answer.nullNodes, 3);
  assert.deepEqual(answer.items, []);
});

test('null-node count needs every error on an edge of the field (invented answers)', () => {
  const mixed = nullEdges(PR, 1);
  mixed.errors.push({ message: 'other', extensions: { classification: 'ValidationError' } });
  assert.equal(readGraphAnswer(mixed, PR).nullNodes, undefined);
  const otherField = nullEdges(PR, 1);
  assert.equal(readGraphAnswer(otherField, DEPLOY).nullNodes, undefined);
  assert.equal(readGraphAnswer({ ...nullEdges(PR, 1), data: { [PR]: null } }, PR).nullNodes, undefined);
  const stringPath = nullEdges(PR, 2);
  for (const error of stringPath.errors) error.path = error.path.join('/');
  assert.equal(readGraphAnswer(stringPath, PR).nullNodes, 2);
});

test('null nodes keep the source Not checked and reach the coverage entry (invented answer)', () => {
  const answer = { ...readGraphAnswer(nullEdges(PR, 1), PR), overCap: false };
  const result = classifyRun(run({ graph: { S3: { answer }, S4: { answer: data }, S5: { answer: data } } })).S3;
  assert.equal(result.state, STATE.NOT_CHECKED);
  assert.equal(result.reason, 'error');
  assert.equal(result.nullNodes, 1);
  assert.match(result.errorText, /non null/);
});

test('a canary that lists links with null records proves an empty answer (invented answer)', () => {
  const canary = { ...readGraphAnswer(nullEdges(PR, 1), PR) };
  delete canary.items;
  delete canary.hasNextPage;
  const result = classifyRun(run({ graph: { S3: { answer: empty, canary }, S4: { answer: data }, S5: { answer: data } } })).S3;
  assert.deepEqual(result, { state: STATE.SEEN, reason: 'emptyCanaryLinks', canaryLinks: 1 });
  const two = classifyRun(run({ graph: { S3: { answer: empty, canary: { status: 'error', nullNodes: 2 } }, S4: { answer: data }, S5: { answer: data } } })).S3;
  assert.equal(two.canaryLinks, 2);
});

test('canary error without null nodes stays canaryError; a limit canary never proves', () => {
  const s3 = (canary) => classifyRun(run({ graph: { S3: { answer: empty, canary }, S4: { answer: data }, S5: { answer: data } } })).S3;
  for (const nullNodes of [undefined, 0, -1, 1.5]) {
    assert.deepEqual(s3({ status: 'error', errorText: 'boom', nullNodes }), { state: STATE.NOT_CHECKED, reason: 'canaryError', errorText: 'boom' });
  }
  const limited = s3({ status: 'limit', errorText: 'Rate limit', nullNodes: 1 });
  assert.equal(limited.state, STATE.NOT_CHECKED);
  assert.equal(limited.reason, 'limitElsewhere');
});

test('limitElsewhere still wins over a null-node canary', () => {
  const graph = {
    S3: { answer: { status: 'limit', items: [], errorText: 'Rate limit' } },
    S4: { answer: empty, canary: { status: 'error', nullNodes: 1 } },
    S5: { answer: data },
  };
  assert.deepEqual(classifyRun(run({ graph })).S4, { state: STATE.NOT_CHECKED, reason: 'limitElsewhere' });
});
