import { SOURCES } from '../src/core/sources.js';

// Pure layout: a stored snapshot in, Cytoscape elements (with preset positions) out.
// No DOM and no Cytoscape import, so it runs under node:test.

export const SIDE = { LEFT: 'left', RIGHT: 'right', BELOW: 'below' };

// Which side of the root each item class is drawn on.
// 'Hidden' and 'Unmapped status' sit on the right: their impact is unknown, so they stay
// beside the items that may be affected instead of being pushed down with context.
const SIDE_BY_CLASS = {
  Upstream: SIDE.LEFT,
  Affected: SIDE.RIGHT,
  'In flight': SIDE.RIGHT,
  Related: SIDE.RIGHT,
  Hidden: SIDE.RIGHT,
  'Unmapped status': SIDE.RIGHT,
  Context: SIDE.BELOW,
};

// More nodes than this on one side collapse into one group node per kind.
export const GROUP_THRESHOLD = 12;

export const HIDDEN_LABEL = 'Hidden item';

const KIND_ORDER = ['workItem', 'pullRequest', 'deployment', 'goal', 'remoteLink', 'hidden'];

const KIND_NOUN = {
  workItem: ['work item', 'work items'],
  pullRequest: ['pull request', 'pull requests'],
  deployment: ['deployment', 'deployments'],
  goal: ['goal', 'goals'],
  remoteLink: ['remote link', 'remote links'],
  hidden: ['hidden item', 'hidden items'],
};

// Spacing in model pixels; the renderer fits the viewport around them.
const SIDE_X = 320;
const BELOW_Y = 260;
const ROW_GAP = 64;
const COLUMN_GAP = 150;

const sourceName = (id) => {
  const source = SOURCES.find((s) => s.id === id);
  return source ? source.name : '';
};

export const sideOf = (cls) => SIDE_BY_CLASS[cls] || SIDE.BELOW;

const isHidden = (item) => item.kind === 'hidden' || item.class === 'Hidden';

const itemLabel = (item) => {
  if (isHidden(item)) return HIDDEN_LABEL;
  return item.key || item.title || item.id || '';
};

const edgeLabel = (item) => (item.link && item.link.phrase) || sourceName(item.source);

const kindNoun = (kind, count) => {
  const noun = KIND_NOUN[kind] || [kind, kind];
  return `${count} ${count === 1 ? noun[0] : noun[1]}`;
};

// Hidden items keep nothing that names them: no key, title, url or item id.
const itemNode = (item, nodeId) => {
  const data = { id: nodeId, label: itemLabel(item), kind: item.kind, class: item.class, source: item.source };
  if (isHidden(item)) {
    data.hidden = true;
    return data;
  }
  if (item.id !== undefined) data.itemId = item.id;
  if (item.key) data.key = item.key;
  if (item.title) data.title = item.title;
  if (item.url) data.url = item.url;
  if (item.status !== undefined) data.status = item.status;
  if (item.done !== undefined) data.done = item.done;
  if (item.environment !== undefined) data.environment = item.environment;
  return data;
};

const kindRank = (kind) => {
  const i = KIND_ORDER.indexOf(kind);
  return i === -1 ? KIND_ORDER.length : i;
};

// One group node per kind; class is kept only when every member shares it.
const groupNodes = (side, entries) => {
  const byKind = new Map();
  for (const entry of entries) {
    const list = byKind.get(entry.item.kind) || [];
    list.push(entry);
    byKind.set(entry.item.kind, list);
  }
  const kinds = [...byKind.keys()].sort((a, b) => kindRank(a) - kindRank(b));
  return kinds.map((kind) => {
    const members = byKind.get(kind);
    const classes = [...new Set(members.map((m) => m.item.class))];
    const labels = [...new Set(members.map((m) => edgeLabel(m.item)))];
    const sources = [...new Set(members.map((m) => m.item.source))];
    return {
      data: {
        id: `group-${side}-${kind}`,
        label: kindNoun(kind, members.length),
        kind,
        class: classes.length === 1 ? classes[0] : null,
        classes,
        group: true,
        count: members.length,
        side,
      },
      edgeLabel: labels.length === 1 ? labels[0] : sources.map(sourceName).join(', '),
    };
  });
};

const placeColumn = (count, index, x) => ({ x, y: (index - (count - 1) / 2) * ROW_GAP });
const placeRow = (count, index) => ({ x: (index - (count - 1) / 2) * COLUMN_GAP, y: BELOW_Y });

const place = (side, count, index) => {
  if (side === SIDE.LEFT) return placeColumn(count, index, -SIDE_X);
  if (side === SIDE.RIGHT) return placeColumn(count, index, SIDE_X);
  return placeRow(count, index);
};

/**
 * Turn a snapshot into Cytoscape elements with preset positions.
 * Nodes carry `class` and `kind` in data for styling; the root has `root: true`.
 * @returns {{group: 'nodes'|'edges', data: object, position?: {x: number, y: number}}[]}
 */
export const toElements = (snapshot) => {
  const rootLabel = (snapshot && snapshot.issueKey) || '';
  const elements = [
    { group: 'nodes', data: { id: 'root', label: rootLabel, kind: 'workItem', class: 'Root', root: true }, position: { x: 0, y: 0 } },
  ];
  const items = (snapshot && Array.isArray(snapshot.items) ? snapshot.items : []).filter(Boolean);

  const bySide = { [SIDE.LEFT]: [], [SIDE.RIGHT]: [], [SIDE.BELOW]: [] };
  items.forEach((item, index) => {
    bySide[sideOf(item.class)].push({ item, nodeId: `item-${index}` });
  });

  for (const side of [SIDE.LEFT, SIDE.RIGHT, SIDE.BELOW]) {
    const entries = bySide[side];
    const shown = entries.length > GROUP_THRESHOLD
      ? groupNodes(side, entries)
      : entries.map(({ item, nodeId }) => ({ data: { ...itemNode(item, nodeId), side }, edgeLabel: edgeLabel(item) }));
    shown.forEach(({ data, edgeLabel: label }, index) => {
      elements.push({ group: 'nodes', data, position: place(side, shown.length, index) });
      elements.push({
        group: 'edges',
        data: { id: `edge-${data.id}`, source: 'root', target: data.id, label, class: data.class, kind: data.kind },
      });
    });
  }
  return elements;
};
