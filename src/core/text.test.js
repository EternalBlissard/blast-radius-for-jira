import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from './classify.js';
import { verdictLine, sourceLabel, nextStep, stateAsOf, mappedByOther, expired } from './text.js';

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

test('next step: S1 and S2 error is a retry with the error text', () => {
  for (const id of ['S1', 'S2']) {
    const step = nextStep(id, nc('error'), ctx);
    assert.equal(step.action, 'retry');
    assert.match(step.text, /^Retry\./);
    assert.match(step.text, /boom/);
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
    const step = nextStep('S3', nc(reason), ctx);
    assert.equal(step.action, 'retry');
    assert.match(step.text, /^Retry in 30 seconds\. Error: boom$/);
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
