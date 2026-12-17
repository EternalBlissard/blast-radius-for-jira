import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STATE, classifyRun } from '../core/classify.js';
import { LINK_CAP } from '../core/sources.js';
import { canBrowseIssue, readLinked, readProjectLead, readRemoteLinks, readRoot, toClassifierInput } from './read.js';

const probe = JSON.parse(readFileSync(new URL('../../fixtures/jira-links.json', import.meta.url))).value;

// Builds the raw REST bodies from the recorded probe: the link list as Jira returns it on the root.
const rootBody = (linked) => ({
  id: '10000',
  key: 'PAY-0',
  fields: {
    summary: 'Root item',
    updated: '2026-12-04T11:00:00.000+0000',
    issuelinks: linked.map((l, i) => ({
      id: String(20000 + i),
      type: l.type,
      [l.direction === 'outward' ? 'outwardIssue' : 'inwardIssue']: {
        id: String(10001 + i),
        key: l.key,
        fields: { summary: l.summaryInLinkList },
      },
    })),
  },
});

const linkedBody = (key, summary, category = 'new') => ({
  id: `id-${key}`,
  key,
  fields: {
    summary,
    status: { name: category === 'done' ? 'Done' : 'To Do', statusCategory: { key: category } },
    project: { key: key.split('-')[0] },
  },
});

// Fake request: maps a path to a response; unknown paths answer 500.
const fakeRequest = (routes) => {
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    const route = routes(path);
    return route || { status: 500, json: { errorMessages: ['unexpected path'] } };
  };
  return { request, calls };
};

const relatesType = probe.linked[0].type;
const relatesTo = (key, summaryInList, direction = 'inward') => ({
  key,
  type: relatesType.name,
  direction,
  phrase: direction === 'outward' ? relatesType.outward : relatesType.inward,
  summaryInList,
});

test('recorded link list: root reads both links with phrase and summary', async () => {
  const { request, calls } = fakeRequest(() => ({ status: probe.rootStatus, json: rootBody(probe.linked) }));
  const root = await readRoot(request, 'PAY-0');
  assert.equal(root.status, 'ok');
  assert.equal(calls[0], '/rest/api/3/issue/PAY-0?fields=issuelinks,summary,updated');
  assert.equal(root.issue.updated, '2026-12-04T11:00:00.000+0000');
  assert.equal(root.issue.links.length, probe.linkCount);
  assert.deepEqual(root.issue.links[0], {
    key: 'PAY-1',
    type: 'Relates',
    direction: 'inward',
    phrase: 'relates to',
    summaryInList: 'Ledger export',
  });
});

test('outward link takes the outward phrase (invented link type)', async () => {
  const type = { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
  const body = rootBody([{ key: 'PAY-9', direction: 'outward', type, summaryInLinkList: 'x' }]);
  const root = await readRoot(async () => ({ status: 200, json: body }), 'PAY-0');
  assert.equal(root.issue.links[0].phrase, 'blocks');
  assert.equal(root.issue.links[0].direction, 'outward');
});

test('recorded link list: both linked items read as work items', async () => {
  const links = probe.linked.map((l) => relatesTo(l.key, l.summaryInLinkList));
  const { request, calls } = fakeRequest((path) => {
    const l = probe.linked.find((x) => path.startsWith(`/rest/api/3/issue/${x.key}?`));
    return l && { status: l.readStatus, json: linkedBody(l.key, l.summaryInLinkList, l.key === 'PAY-2' ? 'done' : 'new') };
  });
  const linked = await readLinked(request, links);
  assert.equal(calls[0], '/rest/api/3/issue/PAY-1?fields=summary,status,project');
  assert.equal(linked.status, 'ok');
  assert.equal(linked.refusedCount, 0);
  assert.equal(linked.overCap, false);
  assert.deepEqual(
    linked.items.map((i) => [i.kind, i.source, i.key, i.title, i.done, i.link.phrase]),
    [
      ['workItem', 'S1', 'PAY-1', 'Ledger export', false, 'relates to'],
      ['workItem', 'S1', 'PAY-2', 'Chargeback alert', true, 'relates to'],
    ],
  );
});

for (const status of [403, 404]) {
  test(`refused linked item (${status}, invented) loses key and title, summary appears nowhere`, async () => {
    const links = [relatesTo('PAY-1', 'Ledger export'), relatesTo('SEC-7', 'Secret merger plan')];
    const { request } = fakeRequest((path) => {
      if (path.startsWith('/rest/api/3/issue/PAY-1?')) return { status: 200, json: linkedBody('PAY-1', 'Ledger export') };
      if (path.startsWith('/rest/api/3/issue/SEC-7?')) return { status, json: { errorMessages: ['Issue does not exist'] } };
      return null;
    });
    const linked = await readLinked(request, links);
    assert.equal(linked.status, 'ok');
    assert.equal(linked.refusedCount, 1);
    const hidden = linked.items[1];
    assert.equal(hidden.kind, 'hidden');
    assert.equal(hidden.key, undefined);
    assert.equal(hidden.title, undefined);
    assert.equal(hidden.url, undefined);
    const output = JSON.stringify(linked);
    assert.ok(!output.includes('Secret merger plan'));
    assert.ok(!output.includes('SEC-7'));
    const coverage = classifyRun({
      graphMode: 'off',
      ...toClassifierInput({ root: { status: 'ok' }, linked, remote: { status: 'ok', items: [], overCap: false } }),
    });
    assert.equal(coverage.S1.state, STATE.NOT_PERMITTED);
  });
}

test('other status on one linked item is an error for the whole source (invented 500)', async () => {
  const links = [relatesTo('PAY-1', 'Ledger export'), relatesTo('PAY-2', 'Chargeback alert')];
  const { request } = fakeRequest((path) =>
    path.startsWith('/rest/api/3/issue/PAY-1?') ? { status: 200, json: linkedBody('PAY-1', 'Ledger export') } : null,
  );
  const linked = await readLinked(request, links);
  assert.equal(linked.status, 'error');
  assert.deepEqual(linked.items, []);
  assert.match(linked.errorText, /500/);
});

test('26 links (invented): first 25 read together, rest not drawn, over cap', async () => {
  const links = Array.from({ length: LINK_CAP + 1 }, (_, i) => relatesTo(`PAY-${i + 1}`, `Item ${i + 1}`));
  let inFlight = 0;
  let maxInFlight = 0;
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    inFlight -= 1;
    const key = path.split('/').pop().split('?')[0];
    return { status: 200, json: linkedBody(key, `Item ${key}`) };
  };
  const linked = await readLinked(request, links);
  assert.equal(calls.length, LINK_CAP);
  assert.equal(maxInFlight, LINK_CAP);
  assert.equal(linked.items.length, LINK_CAP);
  assert.ok(!calls.some((p) => p.includes('PAY-26')));
  assert.equal(linked.overCap, true);
  const coverage = classifyRun({
    graphMode: 'off',
    ...toClassifierInput({ root: { status: 'ok' }, linked, remote: { status: 'ok', items: [], overCap: false } }),
  });
  assert.equal(coverage.S1.state, STATE.NOT_CHECKED);
  assert.equal(coverage.S1.reason, 'linkCap');
});

test('429 on the root (invented) is an error, not a refusal', async () => {
  const root = await readRoot(async () => ({ status: 429, json: { errorMessages: ['Rate limit exceeded'] } }), 'PAY-0');
  assert.equal(root.status, 'error');
  assert.equal(root.issue, undefined);
  assert.match(root.errorText, /429/);
  const input = toClassifierInput({ root, remote: { status: 'ok', items: [], overCap: false } });
  assert.equal(input.links.status, 'error');
  assert.equal(classifyRun({ graphMode: 'off', ...input }).S1.state, STATE.NOT_CHECKED);
});

test('root refused (invented 403 and 404) reads as refused', async () => {
  for (const status of [403, 404]) {
    const root = await readRoot(async () => ({ status, json: {} }), 'PAY-0');
    assert.equal(root.status, 'refused');
  }
});

test('thrown request (invented) is an error with its message', async () => {
  const root = await readRoot(async () => {
    throw new Error('socket hang up');
  }, 'PAY-0');
  assert.deepEqual(root, { status: 'error', errorText: 'socket hang up' });
});

test('recorded empty remote links read as Seen', async () => {
  const { request, calls } = fakeRequest(() => ({ status: probe.remoteLinkStatus, json: probe.remoteLinks }));
  const remote = await readRemoteLinks(request, 'PAY-0');
  assert.equal(calls[0], '/rest/api/3/issue/PAY-0/remotelink');
  assert.deepEqual(remote, { status: 'ok', items: [], overCap: false });
});

test('remote links map to remoteLink items (invented page)', async () => {
  const body = [{ id: 10100, object: { url: 'https://example.com/page', title: 'Runbook' } }];
  const remote = await readRemoteLinks(async () => ({ status: 200, json: body }), 'PAY-0');
  assert.deepEqual(remote.items, [
    { kind: 'remoteLink', source: 'S2', id: '10100', title: 'Runbook', url: 'https://example.com/page' },
  ]);
});

for (const status of [403, 404]) {
  test(`refused remote links (${status}, invented) are an error, never Not permitted`, async () => {
    const remote = await readRemoteLinks(async () => ({ status, json: { errorMessages: ['No permission'] } }), 'PAY-0');
    assert.equal(remote.status, 'error');
    assert.deepEqual(remote.items, []);
    const input = toClassifierInput({
      root: { status: 'ok' },
      linked: { status: 'ok', items: [], refusedCount: 0, overCap: false },
      remote,
    });
    const coverage = classifyRun({ graphMode: 'off', ...input });
    assert.equal(coverage.S2.state, STATE.NOT_CHECKED);
    assert.equal(coverage.S2.reason, 'error');
    assert.match(coverage.S2.errorText, /No permission/);
  });
}

test('more than 100 remote links (invented) is over cap', async () => {
  const body = Array.from({ length: 101 }, (_, i) => ({ id: i, object: { url: `https://example.com/${i}`, title: `P${i}` } }));
  const remote = await readRemoteLinks(async () => ({ status: 200, json: body }), 'PAY-0');
  assert.equal(remote.overCap, true);
  assert.equal(remote.items.length, 100);
});

test('project lead display name, or null when unreadable (invented)', async () => {
  const ok = async () => ({ status: 200, json: { key: 'PAY', lead: { displayName: 'Pat Lead' } } });
  assert.equal(await readProjectLead(ok, 'PAY'), 'Pat Lead');
  assert.equal(await readProjectLead(async () => ({ status: 404, json: {} }), 'PAY'), null);
  assert.equal(await readProjectLead(async () => ({ status: 200, json: { key: 'PAY' } }), 'PAY'), null);
});

test('canBrowseIssue: only a plain 200 counts as browsable (invented answers)', async () => {
  const paths = [];
  const ok = await canBrowseIssue(async (path) => {
    paths.push(path);
    return { status: 200, json: { id: '10003' } };
  }, '10003');
  assert.equal(ok, true);
  assert.deepEqual(paths, ['/rest/api/3/issue/10003?fields=summary']);
  for (const status of [401, 403, 404, 500]) {
    assert.equal(await canBrowseIssue(async () => ({ status, json: {} }), '10003'), false);
  }
  assert.equal(await canBrowseIssue(async () => { throw new Error('network'); }, '10003'), false);
});
