import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from './classify.js';
import {
  verdictLine,
  sourceLabel,
  sourceCaption,
  ISSUE_LINKS_SEEN_CAPTION,
  nextStep,
  stateAsOf,
  mappedByOther,
  expired,
  expiredElsewhere,
  mappedByOtherElsewhere,
  failureMessage,
  isKnownFailure,
  REFUSED_MESSAGE,
} from './text.js';

const seen = { state: STATE.SEEN, reason: 'answered' };
const allSeen = { S1: seen, S2: seen, S3: seen, S4: seen, S5: seen };
const nc = (reason, extra = {}) => ({ state: STATE.NOT_CHECKED, reason, ...extra });
const unk = (reason) => ({ state: STATE.UNKNOWN, reason });
const ctx = { lead: 'Ada', projectKey: 'ABC', itemKey: 'XYZ-1', installLink: 'https://example.invalid/i', scope: 'read:graph:deployment:external', errorText: 'boom' };

test('R7 verdict line lists counts by kind', () => {
  const coverage = { ...allSeen, S3: unk('noCanary'), S4: nc('error') };
  assert.equal(
    verdictLine({ blockedWorkItems: 2, openPullRequests: 1, inFlightDeployments: 0 }, coverage),
    '2 blocked work items · 1 open pull request · 2 sources not seen',
  );
});

test('verdict: all seen and nothing counted', () => {
  assert.equal(verdictLine({}, allSeen), 'Nothing found in 5 of 5 sources');
});

test('verdict never says nothing depends while a source is not seen', () => {
  const line = verdictLine({}, { ...allSeen, S5: unk('noCanary') });
  assert.equal(line, '1 source not seen');
  assert.doesNotMatch(line, /nothing/i);
});

test('R6 label for empty answer with canary proof', () => {
  assert.equal(
    sourceLabel('S3', { state: STATE.SEEN, reason: 'emptyCanaryProof' }, { canaryKey: 'CAN-1' }),
    'Nothing found. Source reachable (canary CAN-1 answered) · only what your access can open',
  );
  assert.equal(
    sourceLabel('S3', { state: STATE.SEEN, reason: 'emptyCanaryProof' }),
    'Nothing found. Source reachable (canary answered) · only what your access can open',
  );
});

test('labels per state', () => {
  assert.equal(sourceLabel('S1', seen), 'Seen');
  assert.equal(sourceLabel('S3', { state: STATE.SEEN, reason: 'items' }), 'Seen · only what your access can open');
  assert.equal(sourceLabel('S1', { state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' }), 'Not permitted');
  assert.equal(sourceLabel('S3', unk('noCanary')), 'Unknown');
  assert.equal(sourceLabel('S3', nc('error')), 'Not checked');
});

test('next step: Seen is null', () => assert.equal(nextStep('S1', seen, ctx), null));

test('next step: S1 hiddenLinked with lead', () => {
  assert.deepEqual(nextStep('S1', { state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' }, ctx), {
    text: 'Ask Ada of project ABC whether XYZ-1 affects their linked work',
    action: 'copy',
  });
});

test('next step: S1 hiddenLinked without lead', () => {
  assert.equal(
    nextStep('S1', { state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' }, { ...ctx, lead: undefined }).text,
    'Ask a Jira admin who owns project ABC',
  );
});

test('next step: S1 and S2 error is a plain retry', () => {
  for (const id of ['S1', 'S2']) {
    assert.deepEqual(nextStep(id, nc('error', { errorText: 'boom' }), ctx), { text: 'Retry', action: 'retry' });
  }
});

// Invented error text in the shape the graph sends for null nodes.
const RAW = "The field at path '/jiraWorkItemLinkedExternalPullRequests/edges[0]/node' was declared as a non null type";

test('no step ever returns raw error text (invented error)', () => {
  const reasons = ['error', 'limit', 'canaryError', 'limitElsewhere', 'overCap', 'linkCap', 'noCanary', 'canaryBlind'];
  for (const id of ['S1', 'S2', 'S3', 'S4', 'S5']) {
    for (const reason of reasons) {
      const step = nextStep(id, nc(reason, { errorText: RAW }), { ...ctx, errorText: RAW });
      assert.doesNotMatch(step.text, /field at path|non null|Error:|boom/, `${id} ${reason}`);
    }
    const nulls = nextStep(id, nc('error', { errorText: RAW, nullNodes: 2 }), ctx);
    assert.doesNotMatch(nulls.text, /field at path|non null|Error:/);
  }
});

test('null nodes: one item, each graph source', () => {
  const expected = {
    S3: 'Jira knows 1 pull request is linked but did not return it',
    S4: 'Jira knows 1 deployment is linked but did not return it',
    S5: 'Jira knows 1 goal is linked but did not return it',
  };
  for (const [id, text] of Object.entries(expected)) {
    assert.deepEqual(nextStep(id, nc('error', { errorText: RAW, nullNodes: 1 }), ctx), { text, action: 'retry' });
  }
});

test('null nodes: more than one item, each graph source', () => {
  const expected = {
    S3: 'Jira knows 2 pull requests are linked but did not return them',
    S4: 'Jira knows 3 deployments are linked but did not return them',
    S5: 'Jira knows 4 goals are linked but did not return them',
  };
  const counts = { S3: 2, S4: 3, S5: 4 };
  for (const [id, text] of Object.entries(expected)) {
    assert.deepEqual(nextStep(id, nc('error', { nullNodes: counts[id] }), ctx), { text, action: 'retry' });
  }
});

test('null nodes count only for a graph error, and only as a positive whole number', () => {
  assert.equal(nextStep('S3', nc('limit', { nullNodes: 1 }), ctx).text, 'Retry in 30 seconds');
  assert.equal(nextStep('S1', nc('error', { nullNodes: 1 }), ctx).text, 'Retry');
  for (const nullNodes of [0, -1, 1.5, '2']) {
    assert.equal(nextStep('S3', nc('error', { nullNodes }), ctx).text, 'Retry in 30 seconds');
  }
});

test('next step: graph noCanary', () => {
  assert.equal(
    nextStep('S4', unk('noCanary'), ctx).text,
    'Ask a Jira admin to pick a canary item that has a deployment in Coverage Doctor',
  );
});

test('R8 next step: canaryNotBrowsable never includes a key', () => {
  const step = nextStep('S3', unk('canaryNotBrowsable'), { ...ctx, canaryKey: 'CAN-1' });
  assert.equal(step.text, 'The check item for this source is not available to you. Ask a Jira admin');
  assert.doesNotMatch(step.text, /CAN-1/);
});

test('next step: graph off and scope-free build', () => {
  assert.equal(nextStep('S3', nc('graphOff'), ctx).text, 'Graph sources are switched off. A Jira admin can turn them on');
  assert.equal(
    nextStep('S3', nc('noGraphBuild'), ctx).text,
    'This install has no graph access. An org admin can install the full app: https://example.invalid/i',
  );
});

test('next step: canary read came back empty', () => {
  assert.equal(
    nextStep('S4', nc('canaryBlind'), ctx).text,
    'Your account cannot see deployments for the canary. Ask an org admin to grant the read:graph:deployment:external scope or connect the tool',
  );
});

test('next step: graph error, limit and canary error retry in 30 seconds', () => {
  for (const reason of ['error', 'limit', 'canaryError']) {
    assert.deepEqual(nextStep('S3', nc(reason, { errorText: 'boom' }), ctx), { text: 'Retry in 30 seconds', action: 'retry' });
  }
});

test('next step: limit elsewhere', () => {
  assert.deepEqual(nextStep('S5', nc('limitElsewhere'), ctx), {
    text: 'Another source was rate limited, so this empty answer is not trusted. Retry in 30 seconds',
    action: 'retry',
  });
});

test('next step: over the cap and link cap', () => {
  assert.equal(nextStep('S3', nc('overCap'), ctx).text, 'First 100 read. Open pull requests in Jira to see the rest');
  assert.equal(
    nextStep('S1', nc('linkCap'), ctx).text,
    "First 25 links verified. Open the work item's links in Jira to see the rest",
  );
});

test('R10, R4, R5 strings', () => {
  const t = '2026-12-08T10:30:00.000Z';
  assert.equal(stateAsOf('open', t), 'open as of 2026-12-08 10:30 UTC');
  assert.equal(mappedByOther(t), 'Mapped at 2026-12-08 10:30 UTC by another person. Refresh as me');
  assert.equal(expired(t), 'Mapped at 2026-12-08 10:30 UTC. Refresh');
});

test('failureMessage: own codes have fixed sentences and no retry', () => {
  assert.deepEqual(failureMessage('tooLarge'), { text: 'This map is too large to store, so nothing was saved.' });
  assert.deepEqual(failureMessage('badIssueId'), { text: 'This work item could not be identified, so nothing was saved.' });
  assert.equal(isKnownFailure('tooLarge'), true);
  assert.equal(isKnownFailure('badIssueId'), true);
});

test('failureMessage: anything else gets the fallback with retry and never echoes the text', () => {
  const RAW = 'secret-ish raw error 503';
  for (const reason of [RAW, 'prepare', 'noAccount', 'toString', undefined, null, 42]) {
    const result = failureMessage(reason);
    assert.deepEqual(result, { text: 'The map could not be made. Try again.', action: 'retry' });
    assert.equal(isKnownFailure(reason), false);
  }
  assert.equal(failureMessage(RAW).text.includes(RAW), false);
});

test('refused message says nothing about the item', () => {
  assert.equal(REFUSED_MESSAGE, 'You cannot view this work item, so there is nothing to map.');
});

test('issue links caption: only S1 Seen has it, whatever the reason', () => {
  const sentence = 'Links to items you cannot open are not shown by Jira.';
  assert.equal(ISSUE_LINKS_SEEN_CAPTION, sentence);
  assert.equal(sourceCaption('S1', seen), sentence);
  assert.equal(sourceCaption('S1', { state: STATE.SEEN, reason: 'items' }), sentence);
  for (const entry of [
    { state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' },
    nc('error'),
    nc('linkCap'),
    unk('graphOff'),
  ]) {
    assert.equal(sourceCaption('S1', entry), null);
  }
  for (const id of ['S2', 'S3', 'S4', 'S5']) assert.equal(sourceCaption(id, seen), null);
});

test('label for an empty answer whose canary lists links', () => {
  const links = (canaryLinks) => ({ state: STATE.SEEN, reason: 'emptyCanaryLinks', canaryLinks });
  const SUFFIX = ' · only what your access can open';
  assert.equal(sourceLabel('S3', links(1), { canaryKey: 'PAY-3' }), `Nothing found. Source reachable (canary PAY-3 lists 1 pull request)${SUFFIX}`);
  assert.equal(sourceLabel('S3', links(2), { canaryKey: 'PAY-3' }), `Nothing found. Source reachable (canary PAY-3 lists 2 pull requests)${SUFFIX}`);
  assert.equal(sourceLabel('S3', links(1)), `Nothing found. Source reachable (canary lists 1 pull request)${SUFFIX}`);
  assert.equal(sourceLabel('S4', links(1), { canaryKey: 'CAN-1' }), `Nothing found. Source reachable (canary CAN-1 lists 1 deployment)${SUFFIX}`);
  assert.equal(sourceLabel('S4', links(3), { canaryKey: 'CAN-1' }), `Nothing found. Source reachable (canary CAN-1 lists 3 deployments)${SUFFIX}`);
  assert.equal(sourceLabel('S5', links(2)), `Nothing found. Source reachable (canary lists 2 goals)${SUFFIX}`);
  assert.equal(nextStep('S3', links(1), ctx), null);
});

test('admin wording for expired and other-person maps names where to press the button', () => {
  const t = '2026-12-08T10:30:00.000Z';
  assert.equal(expiredElsewhere(t), 'Mapped at 2026-12-08 10:30 UTC. Too old to show. Open the item and press Refresh.');
  assert.equal(
    mappedByOtherElsewhere(t),
    'Mapped at 2026-12-08 10:30 UTC by another person. Open the item and press Map impact.',
  );
  for (const text of [expiredElsewhere(t), mappedByOtherElsewhere(t)]) {
    assert.doesNotMatch(text, /Refresh as me/);
    assert.doesNotMatch(text, /Refresh$/);
  }
});
