import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../core/classify.js';
import { SETTINGS_KEY } from '../store/settings.js';
import { saveSnapshot, snapshotKey } from '../store/snapshots.js';
import {
  ADMIN_ONLY_TEXT,
  NO_CANARY_TEXT,
  NOT_BROWSABLE_TEXT,
  NOT_MAPPED_TEXT,
  defineAdminResolvers,
  getSettings,
  saveSettings,
} from './admin.js';

// All Jira answers and stored records below are invented, shaped after the public REST documentation.

const ADMIN = { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID', extension: { type: 'jira:adminPage' } };
const PANEL = { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID', extension: { type: 'jira:issuePanel', issue: { id: '10003', key: 'PAY-3' } } };
const NOW = '2026-12-10T12:00:00.000Z';

const memoryKv = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: async (key) => data.get(key),
    set: async (key, value) => {
      data.set(key, value);
    },
  };
};

// Fake Jira as the admin: `issues` maps a key and its numeric id to the issue; others answer 404.
const fakeJira = (issues) => {
  const calls = [];
  const byRef = new Map();
  for (const issue of issues) {
    byRef.set(issue.key, issue);
    byRef.set(issue.id, issue);
  }
  const request = async (path) => {
    calls.push(path);
    const ref = decodeURIComponent(path.split('/rest/api/3/issue/')[1].split('?')[0]);
    const issue = byRef.get(ref);
    if (!issue) return { status: 404, json: { errorMessages: ['Issue does not exist or you do not have permission to see it.'] } };
    return { status: 200, json: { id: issue.id, key: issue.key, fields: { summary: 'Invented', updated: NOW, issuelinks: [] } } };
  };
  return { request, calls };
};

const PAY3 = { id: '10003', key: 'PAY-3' };

test('saveSettings rejects a key the admin cannot read and stores nothing (invented data)', async () => {
  const kv = memoryKv();
  const jira = fakeJira([PAY3]);
  const result = await saveSettings({
    context: ADMIN,
    payload: { graph: 'off', canaries: { S3: 'PAY-3', S4: 'SEC-9' } },
    request: jira.request,
    kv,
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'badCanary');
  assert.deepEqual(Object.keys(result.errors), ['S4']);
  assert.match(result.errors.S4, /SEC-9/);
  assert.equal(kv.data.has(SETTINGS_KEY), false);
  assert.ok(jira.calls.some((path) => path.includes('/issue/SEC-9')));
});

test('saveSettings stores the id Jira returns for a readable key and the graph switch (invented data)', async () => {
  const kv = memoryKv();
  const jira = fakeJira([PAY3]);
  const result = await saveSettings({
    context: ADMIN,
    payload: { graph: 'off', canaries: { S3: ' pay-3 ' } },
    request: jira.request,
    kv,
    now: NOW,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(kv.data.get(SETTINGS_KEY), { graph: 'off', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } });
  assert.equal(result.graph, 'off');
  const s3 = result.sources.find((row) => row.id === 'S3');
  assert.equal(s3.canaryKey, 'PAY-3');
  assert.equal(s3.result.text, NOT_MAPPED_TEXT);
});

test('saveSettings rejects text that is not a key without calling Jira (invented data)', async () => {
  const kv = memoryKv();
  const jira = fakeJira([PAY3]);
  const result = await saveSettings({
    context: ADMIN,
    payload: { canaries: { S5: '../myself' } },
    request: jira.request,
    kv,
    now: NOW,
  });
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.errors), ['S5']);
  assert.equal(jira.calls.length, 0);
  assert.equal(kv.data.has(SETTINGS_KEY), false);
});

test('saveSettings keeps a canary left out of the payload and clears one sent empty (invented data)', async () => {
  const kv = memoryKv({
    [SETTINGS_KEY]: {
      graph: 'on',
      canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' }, S4: { issueId: '10003', issueKey: 'PAY-3' } },
    },
  });
  const jira = fakeJira([PAY3]);
  const result = await saveSettings({ context: ADMIN, payload: { canaries: { S4: '' } }, request: jira.request, kv, now: NOW });
  assert.equal(result.ok, true);
  assert.deepEqual(kv.data.get(SETTINGS_KEY), { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } });
});

test('both calls refuse outside the admin page and leave storage alone (invented data)', async () => {
  const kv = memoryKv({ [SETTINGS_KEY]: { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } } });
  const jira = fakeJira([PAY3]);
  for (const context of [PANEL, { accountId: 'ACCOUNT_ID' }, undefined]) {
    const read = await getSettings({ context, request: jira.request, kv, now: NOW });
    assert.deepEqual(read, { ok: false, reason: 'adminPageOnly', text: ADMIN_ONLY_TEXT });
    const write = await saveSettings({ context, payload: { graph: 'off' }, request: jira.request, kv, now: NOW });
    assert.equal(write.ok, false);
  }
  assert.equal(kv.data.get(SETTINGS_KEY).graph, 'on');
  assert.equal(jira.calls.length, 0);
});

test('getSettings hides the key of a canary the admin cannot open (invented data)', async () => {
  const kv = memoryKv({ [SETTINGS_KEY]: { graph: 'on', canaries: { S5: { issueId: '20001', issueKey: 'SEC-1' } } } });
  const jira = fakeJira([PAY3]);
  const result = await getSettings({ context: ADMIN, request: jira.request, kv, now: NOW });
  const s5 = result.sources.find((row) => row.id === 'S5');
  assert.equal(s5.hidden, true);
  assert.equal(s5.canaryKey, null);
  assert.equal(s5.result.text, NOT_BROWSABLE_TEXT);
  assert.equal(JSON.stringify(result).includes('SEC-1'), false);
  assert.equal(JSON.stringify(result).includes('20001'), false);
  assert.equal(result.sources.find((row) => row.id === 'S3').result.text, NO_CANARY_TEXT);
});

const coverage = (s3) => ({
  S1: { state: STATE.SEEN, reason: 'answered' },
  S2: { state: STATE.SEEN, reason: 'answered' },
  S3: s3,
  S4: { state: STATE.UNKNOWN, reason: 'noCanary' },
  S5: { state: STATE.UNKNOWN, reason: 'noCanary' },
});

const snapshotOf = (accountId, collectedAt, s3) => ({
  version: 1,
  issueId: '10003',
  issueKey: 'PAY-3',
  accountId,
  collectedAt,
  rootUpdatedAt: collectedAt,
  coverage: coverage(s3),
  items: [],
});

test('getSettings shows the admin own fresh result for the canary item (invented data)', async () => {
  const kv = memoryKv({ [SETTINGS_KEY]: { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } } });
  await saveSnapshot(kv, snapshotOf('ACCOUNT_ID', '2026-12-10T11:00:00.000Z', { state: STATE.SEEN, reason: 'items' }));
  const result = await getSettings({ context: ADMIN, request: fakeJira([PAY3]).request, kv, now: NOW });
  const s3 = result.sources.find((row) => row.id === 'S3');
  assert.equal(s3.result.state, STATE.SEEN);
  assert.match(s3.result.text, /^Seen/);
  assert.equal(s3.result.step, undefined);
});

test('getSettings gives a next step for a blind result (invented data)', async () => {
  const kv = memoryKv({ [SETTINGS_KEY]: { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } } });
  await saveSnapshot(kv, snapshotOf('ACCOUNT_ID', '2026-12-10T11:00:00.000Z', { state: STATE.NOT_CHECKED, reason: 'canaryBlind' }));
  const result = await getSettings({ context: ADMIN, request: fakeJira([PAY3]).request, kv, now: NOW });
  const s3 = result.sources.find((row) => row.id === 'S3');
  assert.equal(s3.result.state, STATE.NOT_CHECKED);
  assert.match(s3.result.step, /read:graph:pull-request:external/);
});

test('getSettings shows no details from a stale or another person map (invented data)', async () => {
  const kv = memoryKv({ [SETTINGS_KEY]: { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } } });
  await saveSnapshot(kv, snapshotOf('OTHER_ACCOUNT_ID', '2026-12-10T11:00:00.000Z', { state: STATE.SEEN, reason: 'items' }));
  let s3 = (await getSettings({ context: ADMIN, request: fakeJira([PAY3]).request, kv, now: NOW })).sources[0];
  assert.equal(s3.result.state, undefined);
  assert.equal(s3.result.text, 'Mapped at 2026-12-10 11:00 UTC by another person. Open the item and press Map impact.');
  assert.equal(s3.result.step, undefined);
  assert.equal(s3.result.key, undefined);

  kv.data.set(snapshotKey('10003', 'ACCOUNT_ID'), snapshotOf('ACCOUNT_ID', '2026-12-08T11:00:00.000Z', { state: STATE.SEEN, reason: 'items' }));
  s3 = (await getSettings({ context: ADMIN, request: fakeJira([PAY3]).request, kv, now: NOW })).sources[0];
  assert.equal(s3.result.state, undefined);
  assert.equal(s3.result.text, 'Mapped at 2026-12-08 11:00 UTC. Too old to show. Open the item and press Refresh.');
  assert.equal(s3.result.step, undefined);
  assert.equal(s3.result.key, undefined);
});

test('defineAdminResolvers passes only the settings fields of the payload (invented data)', async () => {
  const handlers = {};
  const kv = memoryKv();
  defineAdminResolvers({ define: (name, fn) => { handlers[name] = fn; } }, { request: fakeJira([PAY3]).request, kv, now: () => NOW });
  assert.deepEqual(Object.keys(handlers).sort(), ['getSettings', 'saveSettings']);
  const result = await handlers.saveSettings({
    context: ADMIN,
    payload: { graph: 'off', canaries: { S3: 'PAY-3' }, accountId: 'SOMEONE_ELSE' },
  });
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(kv.data.get(SETTINGS_KEY)).sort(), ['canaries', 'graph']);
});

test('getSettings labels a canary that lists links with null records, with no next step (invented data)', async () => {
  const kv = memoryKv({ [SETTINGS_KEY]: { graph: 'on', canaries: { S3: { issueId: '10003', issueKey: 'PAY-3' } } } });
  const entry = { state: STATE.SEEN, reason: 'emptyCanaryLinks', canaryLinks: 1 };
  await saveSnapshot(kv, snapshotOf('ACCOUNT_ID', '2026-12-10T11:00:00.000Z', entry));
  assert.deepEqual(kv.data.get(snapshotKey('10003', 'ACCOUNT_ID')).coverage.S3, entry);
  const result = await getSettings({ context: ADMIN, request: fakeJira([PAY3]).request, kv, now: NOW });
  const s3 = result.sources.find((row) => row.id === 'S3');
  assert.equal(s3.result.state, STATE.SEEN);
  assert.equal(s3.result.text, 'Nothing found. Source reachable (canary PAY-3 lists 1 pull request) · only what your access can open');
  assert.equal(s3.result.step, undefined);
});
