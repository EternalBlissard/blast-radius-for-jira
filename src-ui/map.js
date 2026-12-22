import { GROUP_THRESHOLD, SIDE, sideOf, toElements } from './layout.js';
import { REFUSED_MESSAGE, expired, failureMessage, isKnownFailure, mappedByOther, sourceLabel } from '../src/core/text.js';
import { SOURCES } from '../src/core/sources.js';
import { STATE } from '../src/core/classify.js';

// What the map draws, without Cytoscape or the bridge: the entry file wires both.
// Every colour and size lives in MAP_STYLE, which is handed to Cytoscape as its stylesheet.

const CLASS_COLOUR = {
  Root: '#0c66e4',
  Affected: '#c9372c',
  'In flight': '#e56910',
  Upstream: '#6e5dc6',
  Related: '#1f845a',
  Context: '#8590a2',
  Hidden: '#b3b9c4',
  'Unmapped status': '#b38600',
};

const KIND_SHAPE = {
  workItem: 'round-rectangle',
  pullRequest: 'diamond',
  deployment: 'hexagon',
  goal: 'star',
  remoteLink: 'ellipse',
  hidden: 'ellipse',
};

export const MAP_STYLE = [
  {
    selector: 'node',
    style: {
      label: 'data(label)',
      width: 28,
      height: 28,
      'background-color': '#626f86',
      color: '#172b4d',
      'font-size': 11,
      'text-valign': 'bottom',
      'text-margin-y': 4,
      'text-wrap': 'ellipsis',
      'text-max-width': 130,
    },
  },
  ...Object.entries(KIND_SHAPE).map(([kind, shape]) => ({ selector: `node[kind = "${kind}"]`, style: { shape } })),
  ...Object.entries(CLASS_COLOUR).map(([cls, colour]) => ({
    selector: `node[class = "${cls}"]`,
    style: { 'background-color': colour },
  })),
  { selector: 'node[?root]', style: { width: 44, height: 44, 'font-size': 13, 'font-weight': 'bold' } },
  {
    selector: 'node[?group]',
    style: { width: 40, height: 40, 'border-width': 3, 'border-style': 'double', 'border-color': '#44546f' },
  },
  { selector: 'node[?hidden]', style: { 'background-color': CLASS_COLOUR.Hidden, color: '#626f86' } },
  {
    selector: 'edge',
    style: {
      width: 1.5,
      'line-color': '#b3b9c4',
      'curve-style': 'bezier',
      label: 'data(label)',
      'font-size': 9,
      color: '#44546f',
      'text-rotation': 'autorotate',
      'text-background-color': '#ffffff',
      'text-background-opacity': 1,
    },
  },
];

const OPENABLE = /^https?:\/\//iu;

/**
 * What a click on a node does. Hidden nodes and the root do nothing; so does an item without a
 * web url (only http and https are opened).
 * @returns {{type: 'expand', id: string} | {type: 'open', url: string} | {type: 'none'}}
 */
export const nodeAction = (data) => {
  if (!data || data.root || data.hidden) return { type: 'none' };
  if (data.group) return { type: 'expand', id: data.id };
  if (typeof data.url === 'string' && OPENABLE.test(data.url)) return { type: 'open', url: data.url };
  return { type: 'none' };
};

// Spacing of nodes on a side that holds an expanded group, in model pixels.
const ROW_GAP = 64;
const COLUMN_GAP = 170;
const BELOW_COLUMN_GAP = 150;
const BELOW_ROW_GAP = 80;

// The node and edge of one item, built by toElements so hidden items keep nothing that names them.
const memberElements = (snapshot, item, index) => {
  const single = toElements({ issueKey: snapshot.issueKey, items: [item] });
  const node = single.find((e) => e.group === 'nodes' && !e.data.root);
  const edge = single.find((e) => e.group === 'edges');
  const id = `item-${index}`;
  return {
    node: { group: 'nodes', data: { ...node.data, id } },
    edge: { group: 'edges', data: { ...edge.data, id: `edge-${id}`, target: id } },
  };
};

const membersOf = (items, group) =>
  items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => sideOf(item.class) === group.side && item.kind === group.kind);

// Columns of at most GROUP_THRESHOLD rows, growing away from the root.
const placeSide = (side, count, index, base) => {
  const perLine = GROUP_THRESHOLD;
  const line = Math.floor(index / perLine);
  const inLine = Math.min(perLine, count - line * perLine);
  const offset = (index % perLine) - (inLine - 1) / 2;
  if (side === SIDE.BELOW) return { x: offset * BELOW_COLUMN_GAP, y: base.y + line * BELOW_ROW_GAP };
  const outward = side === SIDE.LEFT ? -1 : 1;
  return { x: base.x + outward * line * COLUMN_GAP, y: offset * ROW_GAP };
};

/**
 * The elements to draw for a snapshot, with the groups named in `expanded` opened into their items.
 * Without expanded groups this is exactly toElements(snapshot).
 * @param {object} snapshot
 * @param {Iterable<string>} expanded  ids of group nodes the user opened
 */
export const mapElements = (snapshot, expanded = []) => {
  const base = toElements(snapshot);
  const open = new Set(expanded);
  const groups = base.filter((e) => e.group === 'nodes' && e.data.group && open.has(e.data.id));
  if (groups.length === 0) return base;

  const items = (snapshot && Array.isArray(snapshot.items) ? snapshot.items : []).filter(Boolean);
  const out = [];
  const replaced = new Map();
  for (const group of groups) {
    replaced.set(group.data.id, membersOf(items, group.data).map(({ item, index }) => memberElements(snapshot, item, index)));
  }
  const sidesTouched = new Set(groups.map((g) => g.data.side));

  // Nodes per side in drawing order, with each opened group replaced by its members.
  const bySide = new Map();
  for (const element of base) {
    if (element.group !== 'nodes') continue;
    const { side } = element.data;
    if (!sidesTouched.has(side)) {
      out.push(element);
      continue;
    }
    const list = bySide.get(side) || { base: element.position, nodes: [] };
    if (replaced.has(element.data.id)) list.nodes.push(...replaced.get(element.data.id).map((m) => m.node));
    else list.nodes.push({ group: 'nodes', data: element.data });
    bySide.set(side, list);
  }
  for (const [side, { base: first, nodes }] of bySide) {
    nodes.forEach((node, index) => out.push({ ...node, position: placeSide(side, nodes.length, index, first) }));
  }

  for (const element of base) {
    if (element.group !== 'edges') continue;
    if (replaced.has(element.data.target)) out.push(...replaced.get(element.data.target).map((m) => m.edge));
    else out.push(element);
  }
  return out;
};

export const NOT_MAPPED = 'Not mapped yet. Use Map impact in the Blast Radius panel.';

/**
 * The sentence shown instead of a map, or null when there is a snapshot to draw.
 * Only the caller's own fresh snapshot is drawn; every other view shows its sentence alone.
 */
export const mapMessage = (view) => {
  if (!view) return failureMessage().text;
  switch (view.state) {
    case 'snapshot':
      return view.snapshot ? null : failureMessage().text;
    case 'refused':
      return REFUSED_MESSAGE;
    case 'none':
      return NOT_MAPPED;
    case 'summary':
      return mappedByOther(view.collectedAt);
    case 'expired':
      return expired(view.collectedAt);
    case 'failed':
      return failureMessage(isKnownFailure(view.reason) ? view.reason : undefined).text;
    default:
      return failureMessage().text;
  }
};

/**
 * The line shown above a drawn map when a source was not seen, or null when every source was seen.
 * A map without it would read as "nothing else is touched".
 */
export const mapCaption = (snapshot) => {
  const coverage = (snapshot && snapshot.coverage) || {};
  const notSeen = SOURCES.filter(({ id }) => !coverage[id] || coverage[id].state !== STATE.SEEN);
  if (notSeen.length === 0) return null;
  const count = `${notSeen.length} ${notSeen.length === 1 ? 'source' : 'sources'} not seen`;
  const names = notSeen
    .map(({ id, name }) => `${name} (${sourceLabel(id, coverage[id] || { state: STATE.NOT_CHECKED })})`)
    .join(', ');
  return `${count}: ${names}. The map shows only what was seen.`;
};

/** True when a container box has room to draw in; a collapsed panel reports zero in either side. */
export const hasRoom = (box) => !!box && box.width > 0 && box.height > 0;

/** Shortest gap between two automatic re-reads (on focus or visibility), in milliseconds. */
export const REREAD_GAP_MS = 2000;

/**
 * What a view would put on screen, as one string: two views with the same stamp draw the same.
 * Only states and times go in, never names or keys.
 */
export const viewStamp = (view) => {
  if (!view || typeof view !== 'object') return 'none:';
  const at = view.state === 'snapshot' ? view.snapshot && view.snapshot.collectedAt : view.collectedAt;
  return `${view.state || ''}:${at || ''}:${view.reason || ''}`;
};

/**
 * Whether an automatic re-read should start now: never while one is running, never sooner than
 * REREAD_GAP_MS after the last one started, and only when the panel can be seen.
 */
export const needsReread = ({ busy, visible = true, lastReadAt, now }) => {
  if (busy || !visible) return false;
  if (typeof lastReadAt !== 'number' || typeof now !== 'number') return true;
  return now - lastReadAt >= REREAD_GAP_MS;
};
