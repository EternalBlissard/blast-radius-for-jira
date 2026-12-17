import { SOURCES } from '../core/sources.js';
import { STATE } from '../core/classify.js';
import { CLASS, verdictCounts } from '../core/impact.js';
import { verdictLine, sourceLabel, nextStep, stateAsOf, mappedByOther, expired } from '../core/text.js';

// What the Rovo agent reads. Built only from the caller's own read result, so the agent has no
// other facts to repeat. Nothing here calls Jira, the graph or storage.

export const noMapMessage = (issueKey) => `No impact map for ${issueKey}. Open the work item and press Map impact`;

// Order in which item classes are listed, most urgent first.
const CLASS_ORDER = [
  CLASS.AFFECTED,
  CLASS.IN_FLIGHT,
  CLASS.UPSTREAM,
  CLASS.RELATED,
  CLASS.CONTEXT,
  CLASS.HIDDEN,
  CLASS.UNMAPPED,
];

const STATE_AS_OF_KINDS = new Set(['pullRequest', 'deployment', 'goal']);
const BASE_SCOPE = 'read:graph:issue:jira';

const projectOf = (issueKey) => {
  const match = /^([A-Za-z][A-Za-z0-9_]*)-\d+$/.exec(String(issueKey || ''));
  return match ? match[1] : undefined;
};

const scopeOf = (source) => (source.scopes || []).find((scope) => scope !== BASE_SCOPE);

// A hidden item keeps its source and class only: no id, key, title, url or status.
const toItem = (item, collectedAt) => {
  if (item.kind === 'hidden') return { kind: 'hidden', class: CLASS.HIDDEN, source: item.source };
  const out = { kind: item.kind, class: item.class, source: item.source };
  if (item.key) out.key = item.key;
  if (item.title) out.title = item.title;
  if (item.url) out.url = item.url;
  if (item.link && item.link.phrase) out.phrase = item.link.phrase;
  if (item.environment) out.environment = item.environment;
  if (STATE_AS_OF_KINDS.has(item.kind) && item.status) out.stateAsOf = stateAsOf(item.status, collectedAt);
  else if (item.status) out.status = item.status;
  return out;
};

const rank = (cls) => {
  const index = CLASS_ORDER.indexOf(cls);
  return index === -1 ? CLASS_ORDER.length : index;
};

const snapshotAnswer = (snapshot, { issueKey, rootChanged }) => {
  const coverage = snapshot.coverage || {};
  const items = snapshot.items || [];
  const key = snapshot.issueKey || issueKey;
  const ctx = { itemKey: key, projectKey: projectOf(key) };
  const sources = [];
  const notSeen = [];
  for (const source of SOURCES) {
    const entry = coverage[source.id] || { state: STATE.NOT_CHECKED, reason: 'error' };
    // Canary keys are left out: the agent never re-checks whether the caller may browse them.
    const label = sourceLabel(source.id, entry);
    sources.push({ source: source.id, name: source.name, state: entry.state, label });
    if (entry.state === STATE.SEEN) continue;
    const step = nextStep(source.id, entry, { ...ctx, scope: scopeOf(source) });
    notSeen.push({ source: source.id, name: source.name, state: entry.state, label, nextStep: step ? step.text : null });
  }
  const listed = items
    .map((item, index) => ({ item: toItem(item, snapshot.collectedAt), index }))
    .sort((a, b) => rank(a.item.class) - rank(b.item.class) || a.index - b.index)
    .map(({ item }) => item);
  return {
    kind: 'snapshot',
    issueKey: key,
    collectedAt: snapshot.collectedAt,
    stale: Boolean(rootChanged),
    verdict: verdictLine(verdictCounts(items), coverage),
    sources,
    notSeen,
    items: listed,
  };
};

/**
 * The agent's answer for one work item.
 * @param {{kind: 'snapshot'|'expired'|'summary'|'none', snapshot?: object, collectedAt?: string}} readResult
 *   as returned by `readFor`
 * @param {{issueKey: string, rootChanged?: boolean}} options
 * @returns {object} for `snapshot` the map; for every other kind `{kind, issueKey, message}` only
 */
export const buildAnswer = (readResult, { issueKey, rootChanged = false } = {}) => {
  const kind = readResult && readResult.kind;
  switch (kind) {
    case 'snapshot':
      return snapshotAnswer(readResult.snapshot || {}, { issueKey, rootChanged });
    case 'expired':
      return { kind, issueKey, message: expired(readResult.collectedAt) };
    case 'summary':
      return { kind, issueKey, message: mappedByOther(readResult.collectedAt) };
    case 'none':
      return { kind, issueKey, message: noMapMessage(issueKey) };
    default:
      throw new TypeError(`Unknown read result: ${kind}`);
  }
};
