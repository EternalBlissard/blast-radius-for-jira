import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../core/classify.js';
import { panelState, truncate, GROUPS, TITLE_LIMIT, GROUP_LIMIT, LOG_TEXT_LIMIT } from './panelState.js';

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

test('refused view shows one sentence and nothing about the item (invented view)', () => {
  assert.deepEqual(panelState({ state: 'refused' }, opts), {
    kind: 'refused',
    message: 'You cannot view this work item, so there is nothing to map.',
  });
});

test('failed view with tooLarge: fixed sentence, no Retry, nothing to log (invented view)', () => {
  assert.deepEqual(panelState({ state: 'failed', reason: 'tooLarge' }, opts), {
    kind: 'failed',
    message: 'This map is too large to store, so nothing was saved.',
  });
});

test('failed view with badIssueId: fixed sentence, no Retry, nothing to log (invented view)', () => {
  assert.deepEqual(panelState({ state: 'failed', reason: 'badIssueId' }, opts), {
    kind: 'failed',
    message: 'This work item could not be identified, so nothing was saved.',
  });
});

test('failed view with raw error text: fallback with Retry, text only in logText (invented view)', () => {
  const result = panelState({ state: 'failed', errorText: 'boom from the network' }, opts);
  assert.deepEqual(result, {
    kind: 'failed',
    message: 'The map could not be made. Try again.',
    action: 'retry',
    logText: 'boom from the network',
  });
  assert.equal(result.message.includes('boom'), false);
});

test('failed view with an unknown reason code: fallback with Retry and the code logged (invented view)', () => {
  for (const reason of ['noAccount', 'prepare', 'constructor', '__proto__']) {
    const result = panelState({ state: 'failed', reason }, opts);
    assert.equal(result.message, 'The map could not be made. Try again.');
    assert.equal(result.action, 'retry');
    assert.equal(result.logText, reason);
  }
});

test('failed view with a reason code wrapped in a sentence is not matched (invented view)', () => {
  const result = panelState({ state: 'failed', errorText: 'The map could not be stored (tooLarge)' }, opts);
  assert.equal(result.message, 'The map could not be made. Try again.');
  assert.equal(result.action, 'retry');
});

test('failed view log text is cut to the limit (invented view)', () => {
  const result = panelState({ state: 'failed', errorText: 'e'.repeat(1000) }, opts);
  assert.equal(result.logText.length, LOG_TEXT_LIMIT);
});

test('unknown view state shows the fallback with Retry (invented view)', () => {
  assert.deepEqual(panelState({ state: 'strange' }, opts), {
    kind: 'failed',
    message: 'The map could not be made. Try again.',
    action: 'retry',
  });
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
  assert.deepEqual(result.meter[0], {
    source: 'S1', name: 'Issue links', state: 'Seen', label: 'Seen', time: AT,
    caption: 'Links to items you cannot open are not shown by Jira.',
  });
  assert.equal(result.meter[3].label, 'Not checked');
  const pr = result.groups[1].rows[0];
  assert.equal(pr.status, 'OPEN as of 2026-12-01 10:00 UTC');
  assert.equal(result.groups[0].rows[0].status, 'In Progress');
  assert.deepEqual(result.groups[2].rows[0], { kind: 'hidden', source: 'S1', id: 'h1' });
  assert.deepEqual(result.blindSpots, [{
    source: 'S4', name: 'Deployments', state: 'Not checked',
    step: { text: 'Retry in 30 seconds', action: 'retry' },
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

test('truncate cuts at the last whole word and never exceeds the limit (invented text)', () => {
  const text = `${'word '.repeat(20)}end`;
  const result = truncate(text);
  assert.ok(result.length <= TITLE_LIMIT);
  assert.ok(result.endsWith('word…'));
  assert.equal(result, `${'word '.repeat(16).trimEnd()}…`);
});

test('truncate keeps a string of exactly the limit unchanged (invented text)', () => {
  const exact = `${'abcd '.repeat(15)}abcde`;
  assert.equal(exact.length, TITLE_LIMIT);
  assert.equal(truncate(exact), exact);
});

test('truncate keeps the last word when it ends exactly at the room left (invented text)', () => {
  const text = `${'a'.repeat(TITLE_LIMIT - 1)} tail`;
  assert.equal(truncate(text), `${'a'.repeat(TITLE_LIMIT - 1)}…`);
});

test('truncate cuts one long word hard (invented text)', () => {
  const result = truncate('z'.repeat(200));
  assert.equal(result, `${'z'.repeat(TITLE_LIMIT - 1)}…`);
});

test('truncate drops trailing punctuation and spaces before the ellipsis (invented text)', () => {
  const comma = `${'b'.repeat(70)} xxxxx, ${'y'.repeat(20)}`;
  assert.equal(truncate(comma), `${'b'.repeat(70)} xxxxx…`);
  const dash = `${'c'.repeat(70)} xxxx - ${'y'.repeat(20)}`;
  assert.equal(truncate(dash), `${'c'.repeat(70)} xxxx…`);
});

test('truncate leaves short and non-string titles alone', () => {
  assert.equal(truncate('short'), 'short');
  assert.equal(truncate(undefined), undefined);
});

const S1_CAPTION = 'Links to items you cannot open are not shown by Jira.';

test('issue links caption sits on the S1 meter row when S1 is Seen, no other row has one (invented view)', () => {
  const result = panelState(snapshotView([]), opts);
  assert.equal(result.meter[0].caption, S1_CAPTION);
  for (const row of result.meter.slice(1)) assert.equal('caption' in row, false);
});

test('issue links caption is absent in every other S1 state, next step unchanged (invented view)', () => {
  const others = [
    [{ state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' },
      { text: 'Ask Ada of project ABC whether ABC-1 affects their linked work', action: 'copy' }],
    [{ state: STATE.NOT_CHECKED, reason: 'error' }, { text: 'Retry', action: 'retry' }],
    [{ state: STATE.NOT_CHECKED, reason: 'linkCap' },
      { text: "First 25 links verified. Open the work item's links in Jira to see the rest" }],
    [{ state: STATE.UNKNOWN, reason: 'limit' }, { text: 'Retry', action: 'retry' }],
  ];
  const ctx = { lead: 'Ada', projectKey: 'ABC', itemKey: 'ABC-1' };
  for (const [entry, step] of others) {
    const result = panelState(snapshotView([], { ...allSeen, S1: entry }, { ctx }), opts);
    for (const row of result.meter) assert.equal('caption' in row, false);
    assert.deepEqual(result.blindSpots, [{ source: 'S1', name: 'Issue links', state: entry.state, step }]);
  }
});

test('issue links caption is the same for snapshots that differ only in items (invented view)', () => {
  const few = [];
  const many = [
    { kind: 'workItem', source: 'S1', id: '1', key: 'XYZ-1', title: 'One', class: 'Related',
      link: { type: 'Relates', direction: 'outward', phrase: 'relates to' } },
    { kind: 'remoteLink', source: 'S2', id: 'r1', title: 'Doc', url: 'https://example.invalid/d', class: 'Context' },
  ];
  const a = panelState(snapshotView(few), opts);
  const b = panelState(snapshotView(many), opts);
  assert.equal(a.meter[0].caption, S1_CAPTION);
  assert.deepEqual(a.meter, b.meter);
});

test('zero items with every source Seen says nothing found in 5 of 5 sources (invented view)', () => {
  const result = panelState(snapshotView([]), opts);
  assert.equal(result.verdict, 'Nothing found in 5 of 5 sources');
  assert.deepEqual(result.groups, []);
});

test('zero items with one source Unknown says 1 source not seen, no groups (invented view)', () => {
  const coverage = { ...allSeen, S4: { state: STATE.UNKNOWN, reason: 'error' } };
  const result = panelState(snapshotView([], coverage), opts);
  assert.equal(result.verdict, '1 source not seen');
  assert.deepEqual(result.groups, []);
});

const rowOf = (item) => panelState(snapshotView([{ source: 'S3', class: 'Related', ...item }]), opts).groups[0].rows[0];

test('row without key or title is named by its kind, never by its id (invented view)', () => {
  const id = 'ari:cloud:jira:CLOUD_ID:pull-request/1';
  assert.equal(rowOf({ kind: 'pullRequest', id }).name, 'Pull request');
  assert.equal(rowOf({ kind: 'deployment', id }).name, 'Deployment');
  assert.equal(rowOf({ kind: 'goal', id }).name, 'Goal');
  assert.equal(rowOf({ kind: 'remoteLink', id }).name, 'Link');
  assert.equal(rowOf({ kind: 'workItem', id, key: 'ABC-2' }).name, 'ABC-2');
  assert.equal(rowOf({ kind: 'pullRequest', id, title: 'Fix it' }).name, 'Fix it');
});

test('an 81-character title is cut to 80 characters with an ellipsis in the row name (invented view)', () => {
  const row = rowOf({ kind: 'pullRequest', id: 'x', title: 'a'.repeat(81) });
  assert.equal(row.name.length, 80);
  assert.equal(row.name.endsWith('…'), true);
  assert.equal(row.title, row.name);
});

test('rows of a group are sorted by project and key number, rows without a key last (invented view)', () => {
  const items = [
    { source: 'S1', class: 'Related', kind: 'workItem', id: 'a', key: 'PAY-10' },
    { source: 'S3', class: 'Related', kind: 'pullRequest', id: 'b', title: 'Fix rounding' },
    { source: 'S1', class: 'Related', kind: 'workItem', id: 'c', key: 'PAY-2' },
    { source: 'S1', class: 'Related', kind: 'workItem', id: 'd', key: 'OPS-30' },
    { source: 'S3', class: 'Related', kind: 'deployment', id: 'e' },
    { source: 'S1', class: 'Related', kind: 'workItem', id: 'f', key: 'PAY-3' },
  ];
  const rows = panelState(snapshotView(items), opts).groups[0].rows;
  assert.deepEqual(rows.map((row) => row.id), ['d', 'c', 'f', 'a', 'b', 'e']);
});

test('a blind canary names the scope of its own source without any scope in the view (invented view)', () => {
  const blind = { state: STATE.NOT_CHECKED, reason: 'canaryBlind' };
  const result = panelState(snapshotView([], { ...allSeen, S3: blind, S4: blind, S5: blind }), opts);
  assert.deepEqual(result.blindSpots.map(({ step }) => /grant the (\S+) scope/.exec(step.text)[1]), [
    'read:graph:pull-request:external',
    'read:graph:deployment:external',
    'read:graph:goal:atlassian',
  ]);
});
