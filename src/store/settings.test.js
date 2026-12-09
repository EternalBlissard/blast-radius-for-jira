import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readSettings, writeSettings, canariesFor, SETTINGS_KEY } from './settings.js';

const memoryKv = () => {
  const map = new Map();
  return {
    map,
    get: async (key) => (map.has(key) ? structuredClone(map.get(key)) : undefined),
    set: async (key, value) => {
      map.set(key, structuredClone(value));
    },
  };
};

const ari = (issueId) => `ari:cloud:jira:CLOUD_ID:issue/${issueId}`;

test('defaults: graph on and no canaries when nothing is stored', async () => {
  const kv = memoryKv();
  assert.deepEqual(await readSettings(kv), { graph: 'on', canaries: {} });
});

test('invented: settings saved are read back, unknown fields and sources dropped', async () => {
  const kv = memoryKv();
  const stored = await writeSettings(kv, {
    graph: 'off',
    canaries: {
      S3: { issueId: '10010', issueKey: 'BR-10', extra: 'x' },
      S1: { issueId: '10011', issueKey: 'BR-11' },
      S5: { issueId: 'not-a-number', issueKey: 'BR-12' },
    },
    other: true,
  });
  const expected = { graph: 'off', canaries: { S3: { issueId: '10010', issueKey: 'BR-10' } } };
  assert.deepEqual(stored, expected);
  assert.deepEqual(kv.map.get(SETTINGS_KEY), expected);
  assert.deepEqual(await readSettings(kv), expected);
});

test('invented: an unknown graph value falls back to on', async () => {
  const kv = memoryKv();
  await kv.set(SETTINGS_KEY, { graph: 'maybe' });
  assert.deepEqual(await readSettings(kv), { graph: 'on', canaries: {} });
});

test('invented: canariesFor drops the key and id of a canary the caller cannot browse', async () => {
  const settings = {
    graph: 'on',
    canaries: {
      S3: { issueId: '10020', issueKey: 'SECRET-1' },
      S4: { issueId: '10021', issueKey: 'OPEN-1' },
    },
  };
  const canBrowse = async ({ issueKey }) => issueKey !== 'SECRET-1';
  const result = await canariesFor(settings, canBrowse, 'CLOUD_ID');
  assert.deepEqual(result, { S4: ari('10021'), notBrowsable: ['S3'] });
  const text = JSON.stringify(result);
  assert.ok(!text.includes('SECRET-1'));
  assert.ok(!text.includes('10020'));
});

test('invented: a canary check that throws or answers non-true counts as not browsable', async () => {
  const settings = {
    canaries: {
      S3: { issueId: '10030', issueKey: 'BR-30' },
      S4: { issueId: '10031', issueKey: 'BR-31' },
    },
  };
  const canBrowse = async ({ issueId }) => {
    if (issueId === '10030') throw new Error('boom');
    return 'yes';
  };
  assert.deepEqual(await canariesFor(settings, canBrowse, 'CLOUD_ID'), { notBrowsable: ['S3', 'S4'] });
});

test('invented: one item serving several sources is checked once and given to each', async () => {
  const settings = {
    canaries: {
      S3: { issueId: '10040', issueKey: 'BR-40' },
      S4: { issueId: '10040', issueKey: 'BR-40' },
      S5: { issueId: '10040', issueKey: 'BR-40' },
    },
  };
  let calls = 0;
  const canBrowse = async () => {
    calls += 1;
    return true;
  };
  const result = await canariesFor(settings, canBrowse, 'CLOUD_ID');
  assert.equal(calls, 1);
  assert.deepEqual(result, { S3: ari('10040'), S4: ari('10040'), S5: ari('10040'), notBrowsable: [] });

  const refused = await canariesFor(settings, async () => false, 'CLOUD_ID');
  assert.deepEqual(refused, { notBrowsable: ['S3', 'S4', 'S5'] });
});

test('no canaries set: empty result without any browse check', async () => {
  const canBrowse = async () => assert.fail('must not be called');
  assert.deepEqual(await canariesFor({ graph: 'on', canaries: {} }, canBrowse, 'CLOUD_ID'), { notBrowsable: [] });
  assert.deepEqual(await canariesFor(undefined, canBrowse, 'CLOUD_ID'), { notBrowsable: [] });
});
