import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toElements } from './layout.js';
import {
  MAP_STYLE,
  NOT_MAPPED,
  REREAD_GAP_MS,
  hasRoom,
  mapCaption,
  mapElements,
  mapMessage,
  needsReread,
  nodeAction,
  viewStamp,
} from './map.js';

const snapshot = (items) => ({
  version: 1,
  issueId: '10001',
  issueKey: 'PAY-3',
  accountId: 'ACCOUNT_ID',
  collectedAt: '2026-12-01T10:00:00.000Z',
  rootUpdatedAt: '2026-12-01T09:00:00.000Z',
  coverage: {},
  items,
});

const workItem = (n, cls) => ({
  kind: 'workItem',
  source: 'S1',
  id: String(20000 + n),
  key: `PAY-${100 + n}`,
  title: `Invented item ${n}`,
  url: `https://example.invalid/browse/PAY-${100 + n}`,
  status: 'In Progress',
  done: false,
  link: { type: 'Blocks', direction: 'outward', phrase: 'blocks' },
  class: cls,
});

const hidden = (n) => ({ kind: 'hidden', source: 'S1', id: String(30000 + n), class: 'Hidden' });

const nodes = (elements) => elements.filter((e) => e.group === 'nodes');
const edges = (elements) => elements.filter((e) => e.group === 'edges');
const key = (p) => `${p.x},${p.y}`;

const forty = () => [
  ...Array.from({ length: 20 }, (_, i) => workItem(i, 'Affected')),
  ...Array.from({ length: 4 }, (_, i) => hidden(i)),
  ...Array.from({ length: 14 }, (_, i) => workItem(100 + i, 'Upstream')),
  workItem(200, 'Context'),
  workItem(201, 'Context'),
];

test('stylesheet: a colour for every class, a shape for every kind, all as Cytoscape style objects', () => {
  const selectors = MAP_STYLE.map((rule) => rule.selector);
  for (const cls of ['Root', 'Affected', 'In flight', 'Upstream', 'Related', 'Context', 'Hidden', 'Unmapped status']) {
    const rule = MAP_STYLE.find((r) => r.selector === `node[class = "${cls}"]`);
    assert.ok(rule && rule.style['background-color'], cls);
  }
  for (const kind of ['workItem', 'pullRequest', 'deployment', 'goal', 'remoteLink', 'hidden']) {
    const rule = MAP_STYLE.find((r) => r.selector === `node[kind = "${kind}"]`);
    assert.ok(rule && rule.style.shape, kind);
  }
  assert.ok(selectors.includes('node') && selectors.includes('edge'));
  for (const rule of MAP_STYLE) assert.equal(typeof rule.style, 'object');
});

test('click: item opens its url, group expands, hidden and root do nothing', () => {
  assert.deepEqual(nodeAction({ id: 'item-0', url: 'https://example.invalid/browse/PAY-1' }), {
    type: 'open',
    url: 'https://example.invalid/browse/PAY-1',
  });
  assert.deepEqual(nodeAction({ id: 'group-right-workItem', group: true }), { type: 'expand', id: 'group-right-workItem' });
  assert.deepEqual(nodeAction({ id: 'item-1', hidden: true, url: 'https://example.invalid/x' }), { type: 'none' });
  assert.deepEqual(nodeAction({ id: 'root', root: true }), { type: 'none' });
  assert.deepEqual(nodeAction({ id: 'item-2' }), { type: 'none' });
  assert.deepEqual(nodeAction({ id: 'item-3', url: 'javascript:alert(1)' }), { type: 'none' });
});

test('invented snapshots of 1, 12 and 40 items: nothing expanded draws exactly toElements', () => {
  for (const items of [[workItem(1, 'Affected')], Array.from({ length: 12 }, (_, i) => workItem(i, 'Related')), forty()]) {
    const s = snapshot(items);
    assert.deepEqual(mapElements(s), toElements(s));
    assert.deepEqual(mapElements(s, ['group-nowhere']), toElements(s));
  }
});

test('invented forty items: expanding a group draws its members with unique ids and free positions', () => {
  const s = snapshot(forty());
  const before = toElements(s);
  const group = nodes(before).find((e) => e.data.group && e.data.side === 'right' && e.data.kind === 'workItem');
  assert.equal(group.data.count, 20);

  const after = mapElements(s, [group.data.id]);
  const shown = nodes(after);
  assert.equal(shown.find((e) => e.data.id === group.data.id), undefined, 'the group node is replaced');
  const members = shown.filter((e) => e.data.side === 'right' && e.data.kind === 'workItem');
  assert.equal(members.length, 20);
  assert.ok(members.every((m) => m.data.url && m.data.key && !m.data.group));
  assert.deepEqual(members.map((m) => m.data.id), Array.from({ length: 20 }, (_, i) => `item-${i}`));

  const ids = shown.map((e) => e.data.id);
  assert.equal(new Set(ids).size, ids.length, 'node ids are unique');
  const positions = shown.map((e) => key(e.position));
  assert.equal(new Set(positions).size, positions.length, 'no two nodes share a position');
  assert.ok(members.every((m) => m.position.x > 0), 'members stay right of the root');

  const nodeIds = new Set(ids);
  assert.ok(edges(after).every((e) => nodeIds.has(e.data.source) && nodeIds.has(e.data.target)));
  assert.equal(edges(after).length, shown.length - 1, 'one edge per node besides the root');
  const edge = edges(after).find((e) => e.data.target === 'item-0');
  assert.equal(edge.data.label, 'blocks');

  const left = nodes(after).filter((e) => e.data.side === 'left');
  assert.deepEqual(left, nodes(before).filter((e) => e.data.side === 'left'), 'other sides are untouched');
});

test('invented hidden items in an expanded group keep nothing that names them', () => {
  const s = snapshot(forty());
  const group = nodes(toElements(s)).find((e) => e.data.group && e.data.kind === 'hidden');
  const after = mapElements(s, [group.data.id]);
  const shownHidden = nodes(after).filter((e) => e.data.kind === 'hidden');
  assert.equal(shownHidden.length, 4);
  for (const node of shownHidden) {
    assert.equal(node.data.hidden, true);
    assert.equal(node.data.label, 'Hidden item');
    for (const field of ['key', 'title', 'url', 'itemId']) assert.equal(node.data[field], undefined, field);
    assert.deepEqual(nodeAction(node.data), { type: 'none' });
  }
});

test('invented forty items: expanding every group shows all forty items', () => {
  const s = snapshot(forty());
  const groupIds = nodes(toElements(s)).filter((e) => e.data.group).map((e) => e.data.id);
  const after = mapElements(s, groupIds);
  assert.equal(nodes(after).length, 41);
  const positions = nodes(after).map((e) => key(e.position));
  assert.equal(new Set(positions).size, positions.length);
});

test('views other than a snapshot show their sentence and no map', () => {
  assert.equal(mapMessage({ state: 'snapshot', snapshot: snapshot([]), rootChanged: false }), null);
  assert.equal(mapMessage({ state: 'refused' }), 'You cannot view this work item, so there is nothing to map.');
  assert.equal(mapMessage({ state: 'none' }), NOT_MAPPED);
  assert.equal(
    mapMessage({ state: 'summary', collectedAt: '2026-12-01T10:00:00.000Z' }),
    'Mapped at 2026-12-01 10:00 UTC by another person. Refresh as me',
  );
  assert.equal(mapMessage({ state: 'expired', collectedAt: '2026-12-01T10:00:00.000Z' }), 'Mapped at 2026-12-01 10:00 UTC. Refresh');
  const raw = mapMessage({ state: 'failed', errorText: 'secret raw text 500' });
  assert.ok(!raw.includes('secret'), 'raw error text is never shown');
  assert.equal(typeof mapMessage(undefined), 'string');
});

test('hasRoom is true only when both sides are above zero', () => {
  assert.equal(hasRoom({ width: 300, height: 360 }), true);
  assert.equal(hasRoom({ width: 0, height: 360 }), false);
  assert.equal(hasRoom({ width: 300, height: 0 }), false);
  assert.equal(hasRoom(null), false);
});

test('viewStamp: same snapshot time gives the same stamp, a newer map a different one (invented views)', () => {
  const old = { state: 'snapshot', snapshot: snapshot([]) };
  const again = { state: 'snapshot', snapshot: snapshot([workItem(1, 'Affected')]) };
  const newer = { state: 'snapshot', snapshot: { ...snapshot([]), collectedAt: '2026-12-17T10:00:00.000Z' } };
  assert.equal(viewStamp(old), viewStamp(again));
  assert.notEqual(viewStamp(old), viewStamp(newer));
});

test('viewStamp: an expired sentence and the fresh map differ; names and keys stay out (invented views)', () => {
  const expiredView = { state: 'expired', collectedAt: '2026-12-09T17:40:00.000Z' };
  const fresh = { state: 'snapshot', snapshot: { ...snapshot([workItem(1, 'Affected')]), collectedAt: '2026-12-17T10:00:00.000Z' } };
  assert.notEqual(viewStamp(expiredView), viewStamp(fresh));
  assert.doesNotMatch(viewStamp(fresh), /PAY|ACCOUNT_ID|Invented/u);
  assert.notEqual(viewStamp({ state: 'failed', reason: 'a' }), viewStamp({ state: 'failed', reason: 'b' }));
  assert.equal(viewStamp(undefined), viewStamp(null));
  assert.notEqual(viewStamp({ state: 'none' }), viewStamp({ state: 'summary', collectedAt: '2026-12-09T17:40:00.000Z' }));
});

test('needsReread: not while a read runs, not when hidden, not too soon', () => {
  assert.equal(needsReread({ busy: true, lastReadAt: 0, now: 10 * REREAD_GAP_MS }), false);
  assert.equal(needsReread({ busy: false, visible: false, lastReadAt: 0, now: 10 * REREAD_GAP_MS }), false);
  assert.equal(needsReread({ busy: false, lastReadAt: 1000, now: 1000 + REREAD_GAP_MS - 1 }), false);
  assert.equal(needsReread({ busy: false, lastReadAt: 1000, now: 1000 + REREAD_GAP_MS }), true);
  assert.equal(needsReread({ busy: false, now: 5 }), true);
});

test('map caption names each source not seen, and none when all were seen (invented snapshots)', () => {
  const seen = { state: 'Seen', reason: 'answered' };
  const all = { S1: seen, S2: seen, S3: seen, S4: seen, S5: seen };
  assert.equal(mapCaption({ coverage: all }), null);
  const caption = mapCaption({
    coverage: { ...all, S3: { state: 'Not checked', reason: 'error', nullNodes: 1 }, S5: { state: 'Unknown', reason: 'noCanary' } },
  });
  assert.equal(caption, '2 sources not seen: Pull requests (Not checked), Goals (Unknown). The map shows only what was seen.');
  assert.match(mapCaption({ coverage: { S1: seen } }), /^4 sources not seen/);
});

