import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toElements, GROUP_THRESHOLD, HIDDEN_LABEL, SIDE } from './layout.js';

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

const workItem = (n, cls, phrase = 'blocks') => ({
  kind: 'workItem',
  source: 'S1',
  id: String(20000 + n),
  key: `PAY-${100 + n}`,
  title: `Invented item ${n}`,
  url: `https://example.invalid/browse/PAY-${100 + n}`,
  status: 'In Progress',
  done: false,
  link: { type: 'Blocks', direction: 'outward', phrase },
  class: cls,
});

const pullRequest = (n, cls) => ({
  kind: 'pullRequest',
  source: 'S3',
  id: `pr-${n}`,
  key: `#${n}`,
  title: `Invented PR ${n}`,
  status: 'OPEN',
  class: cls,
});

const nodes = (elements) => elements.filter((e) => e.group === 'nodes');
const edges = (elements) => elements.filter((e) => e.group === 'edges');
const itemNodes = (elements) => nodes(elements).filter((e) => !e.data.root);

test('invented snapshot with one item: root in the centre, one node, one edge with the link phrase', () => {
  const elements = toElements(snapshot([workItem(1, 'Affected')]));
  const root = nodes(elements).find((e) => e.data.root);
  assert.equal(root.data.label, 'PAY-3');
  assert.deepEqual(root.position, { x: 0, y: 0 });
  const [node] = itemNodes(elements);
  assert.equal(node.data.label, 'PAY-101');
  assert.equal(node.data.class, 'Affected');
  assert.equal(node.data.kind, 'workItem');
  assert.ok(node.position.x > 0, 'affected sits right of the root');
  const [edge] = edges(elements);
  assert.equal(edge.data.source, 'root');
  assert.equal(edge.data.target, node.data.id);
  assert.equal(edge.data.label, 'blocks');
});

test('invented snapshot: sides follow the class', () => {
  const classes = ['Upstream', 'Affected', 'In flight', 'Related', 'Context', 'Hidden', 'Unmapped status'];
  const elements = toElements(snapshot(classes.map((c, i) => workItem(i, c))));
  const sideOf = (cls) => itemNodes(elements).find((e) => e.data.class === cls);
  assert.ok(sideOf('Upstream').position.x < 0);
  assert.equal(sideOf('Upstream').data.side, SIDE.LEFT);
  for (const cls of ['Affected', 'In flight', 'Related', 'Hidden', 'Unmapped status']) {
    assert.ok(sideOf(cls).position.x > 0, `${cls} on the right`);
    assert.equal(sideOf(cls).data.side, SIDE.RIGHT);
  }
  assert.ok(sideOf('Context').position.y > 0, 'context below the root');
  assert.equal(sideOf('Context').data.side, SIDE.BELOW);
});

test('invented snapshot: edge label falls back to the source name', () => {
  const elements = toElements(snapshot([pullRequest(7, 'In flight')]));
  assert.equal(edges(elements)[0].data.label, 'Pull requests');
  assert.equal(itemNodes(elements)[0].data.kind, 'pullRequest');
});

test('invented snapshot with twelve items on one side: no grouping, distinct positions', () => {
  const items = Array.from({ length: GROUP_THRESHOLD }, (_, i) => workItem(i, 'Affected'));
  const elements = toElements(snapshot(items));
  const shown = itemNodes(elements);
  assert.equal(GROUP_THRESHOLD, 12);
  assert.equal(shown.length, 12);
  assert.ok(shown.every((e) => !e.data.group));
  assert.equal(new Set(shown.map((e) => e.position.y)).size, 12);
  assert.equal(edges(elements).length, 12);
});

test('invented snapshot with thirteen items on one side: grouped per kind with a count', () => {
  const items = [
    ...Array.from({ length: 10 }, (_, i) => workItem(i, 'Affected')),
    ...Array.from({ length: 3 }, (_, i) => pullRequest(i, 'In flight')),
    workItem(50, 'Upstream'),
  ];
  const elements = toElements(snapshot(items));
  const right = itemNodes(elements).filter((e) => e.data.side === SIDE.RIGHT);
  assert.equal(right.length, 2);
  const work = right.find((e) => e.data.kind === 'workItem');
  const prs = right.find((e) => e.data.kind === 'pullRequest');
  assert.equal(work.data.group, true);
  assert.equal(work.data.count, 10);
  assert.equal(work.data.label, '10 work items');
  assert.equal(work.data.class, 'Affected');
  assert.equal(prs.data.label, '3 pull requests');
  const left = itemNodes(elements).filter((e) => e.data.side === SIDE.LEFT);
  assert.equal(left.length, 1, 'the left side stays ungrouped');
  assert.equal(left[0].data.group, undefined);
});

test('invented snapshot with forty items: each side grouped on its own', () => {
  const items = [
    ...Array.from({ length: 20 }, (_, i) => workItem(i, i % 2 ? 'Affected' : 'Related')),
    ...Array.from({ length: 5 }, (_, i) => pullRequest(i, 'In flight')),
    ...Array.from({ length: 13 }, (_, i) => workItem(100 + i, 'Upstream', 'is blocked by')),
    workItem(200, 'Context'),
    workItem(201, 'Context'),
  ];
  assert.equal(items.length, 40);
  const elements = toElements(snapshot(items));
  const shown = itemNodes(elements);
  const right = shown.filter((e) => e.data.side === SIDE.RIGHT);
  const left = shown.filter((e) => e.data.side === SIDE.LEFT);
  const below = shown.filter((e) => e.data.side === SIDE.BELOW);
  assert.equal(right.length, 2);
  const mixed = right.find((e) => e.data.kind === 'workItem');
  assert.equal(mixed.data.count, 20);
  assert.equal(mixed.data.class, null);
  assert.deepEqual([...mixed.data.classes].sort(), ['Affected', 'Related']);
  assert.equal(left.length, 1);
  assert.equal(left[0].data.label, '13 work items');
  const leftEdge = edges(elements).find((e) => e.data.target === left[0].data.id);
  assert.equal(leftEdge.data.label, 'is blocked by');
  assert.equal(below.length, 2);
  assert.equal(edges(elements).length, shown.length);
  const ids = nodes(elements).map((e) => e.data.id);
  assert.equal(new Set(ids).size, ids.length, 'node ids are unique');
});

test('invented hidden item: one grey node labelled Hidden item with nothing that names it', () => {
  const hidden = { kind: 'hidden', source: 'S1', id: '30001', class: 'Hidden' };
  const elements = toElements(snapshot([hidden]));
  const [node] = itemNodes(elements);
  assert.equal(node.data.label, HIDDEN_LABEL);
  assert.equal(node.data.label, 'Hidden item');
  assert.equal(node.data.kind, 'hidden');
  assert.equal(node.data.class, 'Hidden');
  assert.equal(node.data.hidden, true);
  for (const field of ['key', 'title', 'url', 'itemId']) {
    assert.equal(node.data[field], undefined, `no ${field}`);
  }
  assert.ok(!JSON.stringify(elements).includes('30001'), 'the hidden item id does not leak');
  assert.equal(edges(elements)[0].data.label, 'Issue links');
});

test('empty or missing snapshot yields the root only', () => {
  assert.equal(toElements(snapshot([])).length, 1);
  assert.equal(toElements(null).length, 1);
});
