import { SOURCES } from './sources.js';
import { STATE } from './classify.js';

// Every sentence the panel and agent show lives here.

const KIND_PHRASES = [
  ['blockedWorkItems', 'blocked work item', 'blocked work items'],
  ['openPullRequests', 'open pull request', 'open pull requests'],
  ['inFlightDeployments', 'in-flight deployment', 'in-flight deployments'],
];

const SINGULAR = { S1: 'issue link', S2: 'remote link', S3: 'pull request', S4: 'deployment', S5: 'goal' };
const PLURAL = { S1: 'issue links', S2: 'remote links', S3: 'pull requests', S4: 'deployments', S5: 'goals' };
const sourceName = (id) => (SOURCES.find((s) => s.id === id) || { name: id }).name;
const isGraph = (id) => id === 'S3' || id === 'S4' || id === 'S5';

const formatTime = (iso) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

/**
 * One line of counts by kind, never a single sum. Zero counts are left out.
 * @param {Record<string, number>} counts  keyed by the kinds listed in KIND_PHRASES
 * @param {Record<string, {state: string}>} coverage
 */
export const verdictLine = (counts, coverage) => {
  const parts = [];
  for (const [kind, one, many] of KIND_PHRASES) {
    const n = (counts && counts[kind]) || 0;
    if (n > 0) parts.push(`${n} ${n === 1 ? one : many}`);
  }
  const entries = Object.values(coverage || {});
  const notSeen = entries.filter((e) => e.state !== STATE.SEEN).length;
  if (notSeen > 0) parts.push(`${notSeen} ${notSeen === 1 ? 'source' : 'sources'} not seen`);
  if (parts.length === 0) {
    return `Nothing found in ${entries.length} of ${entries.length} sources`;
  }
  return parts.join(' · ');
};

const canaryLinksText = (sourceId, n) => `${n} ${n === 1 ? SINGULAR[sourceId] : PLURAL[sourceId]}`;

const seenBase = (sourceId, entry, canaryKey) => {
  const canary = `canary ${canaryKey ? `${canaryKey} ` : ''}`;
  if (entry.reason === 'emptyCanaryProof') return `Nothing found. Source reachable (${canary}answered)`;
  if (entry.reason === 'emptyCanaryLinks' && Number.isInteger(entry.canaryLinks) && entry.canaryLinks > 0) {
    return `Nothing found. Source reachable (${canary}lists ${canaryLinksText(sourceId, entry.canaryLinks)})`;
  }
  return 'Seen';
};

export const sourceLabel = (sourceId, entry, { canaryKey } = {}) => {
  if (entry.state === STATE.SEEN) {
    const base = seenBase(sourceId, entry, canaryKey);
    return isGraph(sourceId) ? `${base} · only what your access can open` : base;
  }
  if (entry.state === STATE.NOT_PERMITTED) return 'Not permitted';
  if (entry.state === STATE.UNKNOWN) return 'Unknown';
  return 'Not checked';
};

// Jira leaves out links to items the reader cannot open, so a Seen issue-link source says so.
// Depends on the source state alone: never on the reader, a count or the items.
export const ISSUE_LINKS_SEEN_CAPTION = 'Links to items you cannot open are not shown by Jira.';

/**
 * A quiet line shown under a source's meter row, or null when there is none.
 * @returns {string|null}
 */
export const sourceCaption = (sourceId, entry) =>
  sourceId === 'S1' && entry && entry.state === STATE.SEEN ? ISSUE_LINKS_SEEN_CAPTION : null;

// The graph counted linked items but returned each of them as null.
const nullNodesText = (sourceId, n) =>
  n === 1
    ? `Jira knows 1 ${SINGULAR[sourceId]} is linked but did not return it`
    : `Jira knows ${n} ${PLURAL[sourceId]} are linked but did not return them`;

/**
 * The fixed next step for a source, or null when the source was Seen.
 * Raw error text is never part of the returned text; it stays in the stored coverage entry.
 * @param {object} ctx  lead, projectKey, itemKey, installLink, scope
 * @returns {{text: string, action?: 'retry'|'copy'}|null}
 */
export const nextStep = (sourceId, entry, ctx = {}) => {
  if (entry.state === STATE.SEEN) return null;
  const name = sourceName(sourceId);
  switch (entry.reason) {
    case 'hiddenLinked':
      if (!ctx.lead) return { text: `Ask a Jira admin who owns project ${ctx.projectKey}`, action: 'copy' };
      return {
        text: `Ask ${ctx.lead} of project ${ctx.projectKey} whether ${ctx.itemKey} affects their linked work`,
        action: 'copy',
      };
    case 'error':
    case 'limit':
      if (isGraph(sourceId) && entry.reason === 'error' && Number.isInteger(entry.nullNodes) && entry.nullNodes > 0) {
        return { text: nullNodesText(sourceId, entry.nullNodes), action: 'retry' };
      }
      if (isGraph(sourceId)) return { text: 'Retry in 30 seconds', action: 'retry' };
      return { text: 'Retry', action: 'retry' };
    case 'noCanary':
      return { text: `Ask a Jira admin to pick a canary item that has a ${SINGULAR[sourceId]} in Coverage Doctor` };
    case 'canaryNotBrowsable':
      return { text: 'The check item for this source is not available to you. Ask a Jira admin' };
    case 'graphOff':
      return { text: 'Graph sources are switched off. A Jira admin can turn them on' };
    case 'noGraphBuild':
      return { text: `This install has no graph access. An org admin can install the full app: ${ctx.installLink}` };
    case 'canaryBlind':
      return {
        text: `Your account cannot see ${name.toLowerCase()} for the canary. Ask an org admin to grant the ${ctx.scope} scope or connect the tool`,
      };
    case 'canaryError':
      return { text: 'Retry in 30 seconds', action: 'retry' };
    case 'limitElsewhere':
      return {
        text: 'Another source was rate limited, so this empty answer is not trusted. Retry in 30 seconds',
        action: 'retry',
      };
    case 'overCap':
      return { text: `First 100 read. Open ${name.toLowerCase()} in Jira to see the rest` };
    case 'linkCap':
      return { text: "First 25 links verified. Open the work item's links in Jira to see the rest" };
    default:
      return null;
  }
};

export const stateAsOf = (state, collectedAt) => `${state} as of ${formatTime(collectedAt)}`;

export const mappedByOther = (collectedAt) =>
  `Mapped at ${formatTime(collectedAt)} by another person. Refresh as me`;

export const expired = (collectedAt) => `Mapped at ${formatTime(collectedAt)}. Refresh`;

// The same two facts for a page that has no Refresh button of its own: it names where to press one.
export const expiredElsewhere = (collectedAt) =>
  `Mapped at ${formatTime(collectedAt)}. Too old to show. Open the item and press Refresh.`;

export const mappedByOtherElsewhere = (collectedAt) =>
  `Mapped at ${formatTime(collectedAt)} by another person. Open the item and press Map impact.`;

// Whole-run failures. Only the app's own reason codes have a sentence of their own; any other
// text (thrown errors, unknown reasons) gets the fallback and is never shown.
const FAILURE_SENTENCES = new Map([
  ['tooLarge', 'This map is too large to store, so nothing was saved.'],
  ['badIssueId', 'This work item could not be identified, so nothing was saved.'],
]);
const FAILURE_FALLBACK = 'The map could not be made. Try again.';

/** True when the reason is one of the app's own failure codes. */
export const isKnownFailure = (reason) => typeof reason === 'string' && FAILURE_SENTENCES.has(reason);

/**
 * The sentence for a whole-run failure. Known codes offer no retry: running again gives the same result.
 * @param {unknown} reason  reason code or raw error text
 * @returns {{text: string, action?: 'retry'}}
 */
export const failureMessage = (reason) =>
  isKnownFailure(reason) ? { text: FAILURE_SENTENCES.get(reason) } : { text: FAILURE_FALLBACK, action: 'retry' };

// The caller cannot open the work item: nothing about it is shown, not even whether a map exists.
export const REFUSED_MESSAGE = 'You cannot view this work item, so there is nothing to map.';
