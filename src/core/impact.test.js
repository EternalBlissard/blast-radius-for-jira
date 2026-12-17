import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLASS, classifyItem, latestByEnvironment, verdictCounts } from './impact.js';
import { readGraphAnswer } from './classify.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}.json`, import.meta.url))).value;

const workItem = (direction, phrase, done = false) => ({
  kind: 'workItem',
  source: 'S1',
  id: '10001',
  key: 'PAY-1',
  done,
  link: { type: direction === 'outward' ? 'Blocks' : 'Relates', direction, phrase },
});
const pullRequest = (status) => ({ kind: 'pullRequest', source: 'S3', id: 'pr-1', status });
const deployment = (id, type, status = 'SUCCESSFUL') => ({
  kind: 'deployment',
  source: 'S4',
  id,
  status,
  environment: { id: `env-${type}`, displayName: type, type },
});

test('work item the root blocks, not done: Affected', () => {
  assert.equal(classifyItem(workItem('outward', 'blocks')), CLASS.AFFECTED);
});

test('work item the root blocks, done: Related', () => {
  assert.equal(classifyItem(workItem('outward', 'blocks', true)), CLASS.RELATED);
});

test('work item that blocks the root: Upstream', () => {
  assert.equal(classifyItem(workItem('inward', 'is blocked by')), CLASS.UPSTREAM);
});

test('real relates links from the fixture: Related', () => {
  for (const raw of fixture('jira-links').linked) {
    const item = { kind: 'workItem', source: 'S1', id: raw.key, key: raw.key, link: {
      type: raw.type.name,
      direction: raw.direction,
      phrase: raw.direction === 'outward' ? raw.type.outward : raw.type.inward,
    } };
    assert.equal(classifyItem(item), CLASS.RELATED);
  }
});

test('outward "is blocked by" does not make the root a blocker (invented link)', () => {
  assert.equal(classifyItem(workItem('outward', 'is blocked by')), CLASS.RELATED);
});

test('work item whose read was refused: Hidden', () => {
  assert.equal(classifyItem({ kind: 'hidden', source: 'S1', id: 'h1' }), CLASS.HIDDEN);
});

test('real open pull request from the fixture: In flight', () => {
  const field = 'jiraWorkItemLinkedExternalPullRequests';
  const [node] = readGraphAnswer(fixture('graph-pr-data').pullRequests, field).items;
  assert.equal(classifyItem({ kind: 'pullRequest', source: 'S3', id: node.id, status: node.status }), CLASS.IN_FLIGHT);
});

test('merged or declined pull request: Context', () => {
  assert.equal(classifyItem(pullRequest('MERGED')), CLASS.CONTEXT);
  assert.equal(classifyItem(pullRequest('DECLINED')), CLASS.CONTEXT);
});

test('draft pull request: In flight', () => {
  assert.equal(classifyItem(pullRequest('DRAFT')), CLASS.IN_FLIGHT);
});

test('pull request status with no agreed meaning: Unmapped status', () => {
  assert.equal(classifyItem(pullRequest('UNKNOWN')), CLASS.UNMAPPED);
});

test('unknown pull request status is never defaulted (invented value)', () => {
  assert.equal(classifyItem(pullRequest('SUPERSEDED')), CLASS.UNMAPPED);
  assert.equal(classifyItem(pullRequest(undefined)), CLASS.UNMAPPED);
  assert.equal(classifyItem(pullRequest('open')), CLASS.UNMAPPED);
});

test('latest deployment for a non-production environment: In flight (invented)', () => {
  for (const type of ['DEVELOPMENT', 'STAGING', 'TESTING']) {
    const item = deployment('d1', type);
    const context = { latestByEnvironment: { [item.environment.id]: 'd1' } };
    assert.equal(classifyItem(item, context), CLASS.IN_FLIGHT, type);
  }
});

test('deployment not the latest for its environment: Context (invented)', () => {
  const item = deployment('d1', 'STAGING');
  assert.equal(classifyItem(item, { latestByEnvironment: { 'env-STAGING': 'd2' } }), CLASS.CONTEXT);
  assert.equal(classifyItem(item), CLASS.CONTEXT);
});

test('production deployment, even the latest: Context (invented)', () => {
  const item = deployment('d1', 'PRODUCTION');
  assert.equal(classifyItem(item, { latestByEnvironment: { 'env-PRODUCTION': 'd1' } }), CLASS.CONTEXT);
});

test('every listed deployment state is mapped (invented)', () => {
  const states = ['CANCELLED', 'FAILED', 'IN_PROGRESS', 'PENDING', 'ROLLED_BACK', 'SUCCESSFUL', 'UNKNOWN'];
  for (const state of states) {
    assert.equal(classifyItem(deployment('d1', 'PRODUCTION', state)), CLASS.CONTEXT, state);
  }
});

test('deployment with an unknown state, environment type or no environment: Unmapped status (invented)', () => {
  const context = { latestByEnvironment: { 'env-STAGING': 'd1', 'env-UNMAPPED': 'd1' } };
  assert.equal(classifyItem(deployment('d1', 'STAGING', 'EXPLODED'), context), CLASS.UNMAPPED);
  assert.equal(classifyItem(deployment('d1', 'QA'), context), CLASS.UNMAPPED);
  assert.equal(classifyItem(deployment('d1', 'UNMAPPED'), context), CLASS.UNMAPPED);
  assert.equal(classifyItem({ kind: 'deployment', source: 'S4', id: 'd1', status: 'SUCCESSFUL' }, context), CLASS.UNMAPPED);
});

test('goal: Context', () => {
  assert.equal(classifyItem({ kind: 'goal', source: 'S5', id: 'g1', key: 'GOAL-1' }), CLASS.CONTEXT);
});

test('Confluence page or other remote link: Context', () => {
  assert.equal(classifyItem({ kind: 'remoteLink', source: 'S2', id: 'r1', url: 'https://example.com' }), CLASS.CONTEXT);
});

test('unknown kind: Unmapped status (invented)', () => {
  assert.equal(classifyItem({ kind: 'build', source: 'S3', id: 'b1' }), CLASS.UNMAPPED);
});

test('latestByEnvironment picks the newest deployment per environment (invented)', () => {
  const nodes = [
    { id: 'd1', lastUpdatedAt: '2026-12-01T10:00:00Z', environment: { id: 'e1' } },
    { id: 'd2', lastUpdatedAt: '2026-12-02T10:00:00Z', environment: { id: 'e1' } },
    { id: 'd3', lastUpdatedAt: '2026-12-01T10:00:00Z', environment: { id: 'e2' } },
    { id: 'd4', lastUpdatedAt: 'not a date', environment: { id: 'e3' } },
    { id: 'd5', lastUpdatedAt: '2026-12-03T10:00:00Z' },
  ];
  assert.deepEqual(latestByEnvironment(nodes), { e1: 'd2', e2: 'd3' });
});

test('verdictCounts counts only Affected work items, open pull requests and in-flight deployments (invented)', () => {
  const items = [
    { kind: 'workItem', class: CLASS.AFFECTED },
    { kind: 'workItem', class: CLASS.AFFECTED },
    { kind: 'workItem', class: CLASS.RELATED },
    { kind: 'workItem', class: CLASS.UPSTREAM },
    { kind: 'hidden', class: CLASS.HIDDEN },
    { kind: 'pullRequest', class: CLASS.IN_FLIGHT },
    { kind: 'pullRequest', class: CLASS.CONTEXT },
    { kind: 'pullRequest', class: CLASS.UNMAPPED },
    { kind: 'deployment', class: CLASS.IN_FLIGHT },
    { kind: 'deployment', class: CLASS.CONTEXT },
    { kind: 'goal', class: CLASS.CONTEXT },
    { kind: 'remoteLink', class: CLASS.CONTEXT },
  ];
  assert.deepEqual(verdictCounts(items), { blockedWorkItems: 2, openPullRequests: 1, inFlightDeployments: 1 });
  assert.deepEqual(verdictCounts([]), { blockedWorkItems: 0, openPullRequests: 0, inFlightDeployments: 0 });
});

test('a draft pull request is counted in openPullRequests', () => {
  const items = ['OPEN', 'DRAFT', 'MERGED', 'UNKNOWN'].map((status) => {
    const item = pullRequest(status);
    return { ...item, class: classifyItem(item) };
  });
  assert.equal(verdictCounts(items).openPullRequests, 2);
});
