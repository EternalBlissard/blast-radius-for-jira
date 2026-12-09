import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../core/classify.js';
import { panelState, GROUPS, TITLE_LIMIT, GROUP_LIMIT } from './panelState.js';

const AT = '2026-12-01T10:00:00.000Z';
const seen = { state: STATE.SEEN, reason: 'answered' };
const allSeen = { S1: seen, S2: seen, S3: seen, S4: seen, S5: seen };

// Stub for the counting function the caller passes in.
const counts = (n = {}) => () => ({ blockedWorkItems: 0, openPullRequests: 0, inFlightDeployments: 0, ...n });
const opts = { verdictCounts: counts() };

const snapshotView = (items, coverage = allSeen, extra = {}) => ({
  state: 'snapshot',
  rootChanged: false,
  snapshot: {
    version: 1, issueId: '10001', issueKey: 'ABC-1', accountId: 'ACCOUNT_ID',
    collectedAt: AT, rootUpdatedAt: AT, coverage, items,
  },
  ...extra,
});

test('loading state wins over any view (invented view)', () => {
  assert.deepEqual(panelState({ state: 'none' }, { ...opts, loading: true }), { kind: 'loading' });
});

test('no map yet offers Map impact (invented view)', () => {
  assert.deepEqual(panelState({ state: 'none' }, opts), { kind: 'none', action: 'map' });
});

test('R5 expired snapshot shows the time only and Refresh (invented view)', () => {
  const result = panelState({ state: 'expired', collectedAt: AT }, opts);
  assert.deepEqual(result, { kind: 'expired', message: 'Mapped at 2026-12-01 10:00 UTC. Refresh', action: 'refresh' });
});

test('R4 mapped by someone else shows the time only and Refresh as me (invented view)', () => {
  const result = panelState({ state: 'summary', collectedAt: AT }, opts);
  assert.deepEqual(result, {
    kind: 'other',
    message: 'Mapped at 2026-12-01 10:00 UTC by another person. Refresh as me',
    action: 'refreshAsMe',
  });
});

test('refused view shows nothing about the item (invented view)', () => {
  assert.deepEqual(panelState({ state: 'refused' }, opts), { kind: 'refused' });
});

test('failed view shows the error and Retry (invented view)', () => {
  const result = panelState({ state: 'failed', errorText: 'boom' }, opts);
  assert.deepEqual(result, { kind: 'failed', message: 'Retry. Error: boom', action: 'retry' });
});

test('Jira-only mode when graph is switched off (invented view)', () => {
  const off = { state: STATE.UNKNOWN, reason: 'graphOff' };
  const result = panelState(snapshotView([], { S1: seen, S2: seen, S3: off, S4: off, S5: off }, {}), { ...opts, graphMode: 'off' });
  assert.equal(result.kind, 'jiraOnly');
  assert.equal(result.notice, 'Graph sources are switched off. A Jira admin can turn them on');
  assert.deepEqual(result.blindSpots, []);
  assert.equal(result.meter.length, 5);
});

test('Jira-only mode when the build has no graph access (invented view)', () => {
  const absent = { state: STATE.UNKNOWN, reason: 'noGraphBuild' };
  const view = snapshotView([], { S1: seen, S2: seen, S3: absent, S4: absent, S5: absent }, {
    ctx: { installLink: 'https://example.invalid/i' },
  });
  const result = panelState(view, { ...opts, graphMode: 'absent' });
  assert.equal(result.kind, 'jiraOnly');
  assert.equal(result.notice, 'This install has no graph access. An org admin can install the full app: https://example.invalid/i');
});

test('own snapshot carries verdict, meter, groups and blind spots in screen order (invented view)', () => {
  const items = [
    { kind: 'workItem', source: 'S1', id: '1', key: 'XYZ-1', title: 'Blocked thing', class: 'Affected',
      status: 'In Progress', done: false, link: { type: 'Blocks', direction: 'outward', phrase: 'blocks' } },
    { kind: 'pullRequest', source: 'S3', id: 'pr1', title: 'Fix', status: 'OPEN', class: 'In flight' },
    { kind: 'hidden', source: 'S1', id: 'h1', class: 'Hidden' },
  ];
  const coverage = { ...allSeen, S4: { state: STATE.NOT_CHECKED, reason: 'error', errorText: 'boom' } };
  let seenItems;
  const verdictCounts = (given) => {
    seenItems = given;
    return { blockedWorkItems: 1, openPullRequests: 1, inFlightDeployments: 0 };
  };
  const result = panelState(snapshotView(items, coverage), { verdictCounts, graphMode: 'on' });
  assert.equal(result.kind, 'own');
  assert.equal(seenItems, items);
  assert.deepEqual(Object.keys(result).slice(1, 6), ['collectedAt', 'rootChanged', 'verdict', 'meter', 'groups']);
  assert.equal(result.verdict, '1 blocked work item · 1 open pull request · 1 source not seen');
  assert.deepEqual(result.meter.map((r) => r.source), ['S1', 'S2', 'S3', 'S4', 'S5']);
  assert.deepEqual(result.meter[0], { source: 'S1', name: 'Issue links', state: 'Seen', label: 'Seen', time: AT });
  assert.equal(result.meter[3].label, 'Not checked');
  const pr = result.groups[1].rows[0];
  assert.equal(pr.status, 'OPEN as of 2026-12-01 10:00 UTC');
  assert.equal(result.groups[0].rows[0].status, 'In Progress');
  assert.deepEqual(result.groups[2].rows[0], { kind: 'hidden', source: 'S1', id: 'h1' });
  assert.deepEqual(result.blindSpots, [{
    source: 'S4', name: 'Deployments', state: 'Not checked',
    step: { text: 'Retry in 30 seconds. Error: boom', action: 'retry' },
  }]);
});

test('R6 canary proof label uses the canary key (invented view)', () => {
  const coverage = { ...allSeen, S5: { state: STATE.SEEN, reason: 'emptyCanaryProof' } };
  const result = panelState(snapshotView([], coverage, { ctx: { canaryKeys: { S5: 'CAN-1' } } }), opts);
  assert.equal(result.meter[4].label, 'Nothing found. Source reachable (canary CAN-1 answered) · only what your access can open');
});

test('groups follow Affected, In flight, Upstream, Related, Context, Hidden, then Unmapped status (invented view)', () => {
  const order = ['Unmapped status', 'Hidden', 'Context', 'Related', 'Upstream', 'In flight', 'Affected'];
  const items = order.map((cls, i) => ({ kind: 'remoteLink', source: 'S2', id: String(i), title: cls, class: cls }));
  const result = panelState(snapshotView(items), opts);
  assert.deepEqual(result.groups.map((g) => g.label),
    ['Affected', 'In flight', 'Upstream', 'Related', 'Context', 'Hidden', 'Unmapped status']);
  assert.deepEqual(result.groups.map((g) => g.label), GROUPS);
});

test('titles truncate at 80 characters (invented view)', () => {
  const long = 'x'.repeat(200);
  const exact = 'y'.repeat(TITLE_LIMIT);
  const items = [
    { kind: 'remoteLink', source: 'S2', id: '1', title: long, class: 'Related' },
    { kind: 'remoteLink', source: 'S2', id: '2', title: exact, class: 'Related' },
  ];
  const rows = panelState(snapshotView(items), opts).groups[0].rows;
  assert.equal(rows[0].title.length, TITLE_LIMIT);
  assert.ok(rows[0].title.endsWith('…'));
  assert.equal(rows[1].title, exact);
});

test('a group above 12 items is collapsed, 12 is not (invented view)', () => {
  const make = (cls, n) => Array.from({ length: n }, (_, i) => ({ kind: 'remoteLink', source: 'S2', id: `${cls}${i}`, title: 't', class: cls }));
  const result = panelState(snapshotView([...make('Related', GROUP_LIMIT + 1), ...make('Context', GROUP_LIMIT)]), opts);
  assert.equal(result.groups[0].collapsed, true);
  assert.equal(result.groups[0].rows.length, GROUP_LIMIT + 1);
  assert.equal(result.groups[1].collapsed, false);
});

test('root changed after collection is flagged on the own snapshot (invented view)', () => {
  assert.equal(panelState(snapshotView([], allSeen, { rootChanged: true }), opts).rootChanged, true);
  assert.equal(panelState(snapshotView([]), opts).rootChanged, false);
});
