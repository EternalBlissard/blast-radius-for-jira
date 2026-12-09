import { SOURCES } from '../core/sources.js';
import { STATE } from '../core/classify.js';
import { verdictLine, sourceLabel, nextStep, stateAsOf, mappedByOther, expired } from '../core/text.js';

// Decides what the list panel shows for one view. No UI code here, so every state is testable.

export const TITLE_LIMIT = 80;
export const GROUP_LIMIT = 12;

// Screen order of the item groups, keyed by the item's `class`.
export const GROUPS = ['Affected', 'In flight', 'Upstream', 'Related', 'Context', 'Hidden', 'Unmapped status'];

const STATE_AS_OF_KINDS = new Set(['pullRequest', 'deployment', 'goal']);
const JIRA_ONLY_REASONS = new Set(['graphOff', 'noGraphBuild']);

export const truncate = (text, limit = TITLE_LIMIT) => {
  if (typeof text !== 'string' || text.length <= limit) return text;
  return `${text.slice(0, limit - 1)}…`;
};

const toRow = (item, collectedAt) => {
  if (item.kind === 'hidden') return { kind: 'hidden', source: item.source, id: item.id };
  const row = { kind: item.kind, source: item.source, id: item.id };
  if (item.key) row.key = item.key;
  if (item.title) row.title = truncate(item.title);
  if (item.url) row.url = item.url;
  if (item.link) row.phrase = item.link.phrase;
  if (item.environment) row.environment = item.environment;
  if (STATE_AS_OF_KINDS.has(item.kind) && item.status) row.status = stateAsOf(item.status, collectedAt);
  else if (item.status) row.status = item.status;
  return row;
};

const groupItems = (items, collectedAt) =>
  GROUPS.map((label) => {
    const rows = items.filter((item) => item.class === label).map((item) => toRow(item, collectedAt));
    return { label, rows, collapsed: rows.length > GROUP_LIMIT };
  }).filter((group) => group.rows.length > 0);

const sourceCtx = (ctx, sourceId) => ({
  ...ctx,
  scope: ctx.scopes ? ctx.scopes[sourceId] : ctx.scope,
});

const snapshotBody = (view, verdictCounts, jiraOnly) => {
  const { snapshot } = view;
  const ctx = view.ctx || {};
  const coverage = snapshot.coverage || {};
  const items = snapshot.items || [];
  const meter = SOURCES.map(({ id, name }) => {
    const entry = coverage[id] || { state: STATE.NOT_CHECKED, reason: 'error' };
    const canaryKey = ctx.canaryKeys ? ctx.canaryKeys[id] : undefined;
    return { source: id, name, state: entry.state, label: sourceLabel(id, entry, { canaryKey }), time: snapshot.collectedAt };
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
 *   | {state: 'snapshot', snapshot, rootChanged, ctx?} | {state: 'refused'} | {state: 'failed', errorText}
 * @param {{verdictCounts: Function, graphMode?: 'on'|'off'|'absent', loading?: boolean}} options
 */
export const panelState = (view, { verdictCounts, graphMode = 'on', loading = false } = {}) => {
  if (loading || !view) return { kind: 'loading' };
  switch (view.state) {
    case 'failed':
      return {
        kind: 'failed',
        message: nextStep('S1', { state: STATE.NOT_CHECKED, reason: 'error', errorText: view.errorText }).text,
        action: 'retry',
      };
    case 'refused':
      // The caller cannot open the work item: nothing about it is shown, not even whether a map exists.
      return { kind: 'refused' };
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
      return { kind: 'failed', message: nextStep('S1', { state: STATE.NOT_CHECKED, reason: 'error' }).text, action: 'retry' };
  }
};
