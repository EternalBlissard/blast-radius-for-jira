import { SOURCES } from '../core/sources.js';
import { STATE } from '../core/classify.js';
import {
  verdictLine,
  sourceLabel,
  sourceCaption,
  nextStep,
  stateAsOf,
  mappedByOther,
  expired,
  failureMessage,
  isKnownFailure,
  REFUSED_MESSAGE,
} from '../core/text.js';

// Decides what the list panel shows for one view. No UI code here, so every state is testable.

export const TITLE_LIMIT = 80;
export const GROUP_LIMIT = 12;
export const LOG_TEXT_LIMIT = 300;

// Screen order of the item groups, keyed by the item's `class`.
export const GROUPS = ['Affected', 'In flight', 'Upstream', 'Related', 'Context', 'Hidden', 'Unmapped status'];

const STATE_AS_OF_KINDS = new Set(['pullRequest', 'deployment', 'goal']);
const JIRA_ONLY_REASONS = new Set(['graphOff', 'noGraphBuild']);

// Whitespace and punctuation that should not sit right before the ellipsis.
const TRAILING = /[\s,.;:!?\-\u2013\u2014/(]+$/u;

/**
 * Shorten a title to at most `limit` characters, ellipsis included. Cuts after the last whole word
 * that fits; a first word longer than the limit is cut hard.
 */
export const truncate = (text, limit = TITLE_LIMIT) => {
  if (typeof text !== 'string' || text.length <= limit) return text;
  const room = limit - 1;
  // A space at index `room` means the first `room` characters end on a whole word.
  const space = text.slice(0, room + 1).search(/\s\S*$/u);
  const atWord = space > 0 ? text.slice(0, space).replace(TRAILING, '') : '';
  const body = atWord.length > 0 ? atWord : text.slice(0, room).replace(TRAILING, '') || text.slice(0, room);
  return `${body}…`;
};

// A failed view carries either one of the app's own reason codes (`reason`) or raw text
// (`errorText`, or a `reason` that is not ours). Raw text is never shown; it is handed back as
// `logText` so the panel can send it to the log once.
const failedState = (view) => {
  if (isKnownFailure(view.reason)) return { kind: 'failed', message: failureMessage(view.reason).text };
  const raw = view.errorText || view.reason;
  const { text, action } = failureMessage(raw);
  return {
    kind: 'failed',
    message: text,
    action,
    logText: String(raw || 'Failed without error text').slice(0, LOG_TEXT_LIMIT),
  };
};

const KIND_NOUN = { pullRequest: 'Pull request', deployment: 'Deployment', goal: 'Goal', remoteLink: 'Link' };

const toRow = (item, collectedAt) => {
  if (item.kind === 'hidden') return { kind: 'hidden', source: item.source, id: item.id };
  const row = { kind: item.kind, source: item.source, id: item.id };
  if (item.key) row.key = item.key;
  if (item.title) row.title = truncate(item.title);
  // What to call the row: key, then the cut title, then the kind noun. Never the id.
  row.name = item.key || row.title || KIND_NOUN[item.kind] || 'Work item';
  if (item.url) row.url = item.url;
  if (item.link) row.phrase = item.link.phrase;
  if (item.environment) row.environment = item.environment;
  if (STATE_AS_OF_KINDS.has(item.kind) && item.status) row.status = stateAsOf(item.status, collectedAt);
  else if (item.status) row.status = item.status;
  return row;
};

// Splits "PAY-12" into project and number, so PAY-2 comes before PAY-10. Null without a work item key.
const keyParts = (key) => {
  const match = typeof key === 'string' ? /^(.+)-(\d+)$/.exec(key) : null;
  return match ? { project: match[1], number: Number(match[2]) } : null;
};

// Rows with a key come first, by project and then by key number; the rest keep the order they came in.
const byKey = (a, b) => {
  const left = keyParts(a.key);
  const right = keyParts(b.key);
  if (!left || !right) return (left ? 0 : 1) - (right ? 0 : 1);
  if (left.project !== right.project) return left.project < right.project ? -1 : 1;
  return left.number - right.number;
};

const groupItems = (items, collectedAt) =>
  GROUPS.map((label) => {
    const rows = items.filter((item) => item.class === label).map((item) => toRow(item, collectedAt)).sort(byKey);
    return { label, rows, collapsed: rows.length > GROUP_LIMIT };
  }).filter((group) => group.rows.length > 0);

// The scope to name in a next step: the source's own one, not the work item scope every graph source shares.
const sourceCtx = (ctx, sourceId) => ({
  ...ctx,
  scope: SOURCES.find(({ id }) => id === sourceId).scopes.find((scope) => scope !== 'read:graph:issue:jira'),
});

const snapshotBody = (view, verdictCounts, jiraOnly) => {
  const { snapshot } = view;
  const ctx = view.ctx || {};
  const coverage = snapshot.coverage || {};
  const items = snapshot.items || [];
  const meter = SOURCES.map(({ id, name }) => {
    const entry = coverage[id] || { state: STATE.NOT_CHECKED, reason: 'error' };
    const canaryKey = ctx.canaryKeys ? ctx.canaryKeys[id] : undefined;
    const row = { source: id, name, state: entry.state, label: sourceLabel(id, entry, { canaryKey }), time: snapshot.collectedAt };
    const caption = sourceCaption(id, entry);
    if (caption) row.caption = caption;
    return row;
  });
  const blindSpots = [];
  for (const { id, name } of SOURCES) {
    const entry = coverage[id];
    if (!entry || entry.state === STATE.SEEN) continue;
    if (jiraOnly && JIRA_ONLY_REASONS.has(entry.reason)) continue;
    const step = nextStep(id, entry, sourceCtx(ctx, id));
    blindSpots.push({ source: id, name, state: entry.state, step });
  }
  return {
    collectedAt: snapshot.collectedAt,
    rootChanged: Boolean(view.rootChanged),
    verdict: verdictLine(verdictCounts(items), coverage),
    meter,
    groups: groupItems(items, snapshot.collectedAt),
    blindSpots,
    action: 'refresh',
  };
};

const jiraOnlyNotice = (graphMode, ctx) => {
  const reason = graphMode === 'absent' ? 'noGraphBuild' : 'graphOff';
  return nextStep('S3', { state: STATE.UNKNOWN, reason }, ctx).text;
};

/**
 * @param {object} view  what the panel's read call returns:
 *   {state: 'none'} | {state: 'summary', collectedAt} | {state: 'expired', collectedAt}
 *   | {state: 'snapshot', snapshot, rootChanged, ctx?} | {state: 'refused'}
 *   | {state: 'failed', reason?: string, errorText?: string}
 * @param {{verdictCounts: Function, graphMode?: 'on'|'off'|'absent', loading?: boolean}} options
 */
export const panelState = (view, { verdictCounts, graphMode = 'on', loading = false } = {}) => {
  if (loading || !view) return { kind: 'loading' };
  switch (view.state) {
    case 'failed':
      return failedState(view);
    case 'refused':
      // The caller cannot open the work item: nothing about it is shown, not even whether a map exists.
      return { kind: 'refused', message: REFUSED_MESSAGE };
    case 'none':
      return { kind: 'none', action: 'map' };
    case 'summary':
      return { kind: 'other', message: mappedByOther(view.collectedAt), action: 'refreshAsMe' };
    case 'expired':
      return { kind: 'expired', message: expired(view.collectedAt), action: 'refresh' };
    case 'snapshot': {
      if (graphMode !== 'on') {
        return {
          kind: 'jiraOnly',
          notice: jiraOnlyNotice(graphMode, view.ctx || {}),
          ...snapshotBody(view, verdictCounts, true),
        };
      }
      return { kind: 'own', ...snapshotBody(view, verdictCounts, false) };
    }
    default:
      return { kind: 'failed', message: failureMessage().text, action: failureMessage().action };
  }
};
