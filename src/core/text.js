import { SOURCES } from './sources.js';
import { STATE } from './classify.js';

// Every sentence the panel and agent show lives here.

const KIND_PHRASES = [
  ['blockedWorkItems', 'blocked work item', 'blocked work items'],
  ['openPullRequests', 'open pull request', 'open pull requests'],
  ['inFlightDeployments', 'in-flight deployment', 'in-flight deployments'],
];

const SINGULAR = { S1: 'issue link', S2: 'remote link', S3: 'pull request', S4: 'deployment', S5: 'goal' };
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

export const sourceLabel = (sourceId, entry, { canaryKey } = {}) => {
  if (entry.state === STATE.SEEN) {
    const base = entry.reason === 'emptyCanaryProof'
      ? `Nothing found. Source reachable (canary ${canaryKey} answered)`
      : 'Seen';
    return isGraph(sourceId) ? `${base} · only what your access can open` : base;
  }
  if (entry.state === STATE.NOT_PERMITTED) return 'Not permitted';
  if (entry.state === STATE.UNKNOWN) return 'Unknown';
  return 'Not checked';
};

const withError = (text, errorText) => (errorText ? `${text} Error: ${errorText}` : text);

/**
 * The fixed next step for a source, or null when the source was Seen.
 * @param {object} ctx  lead, projectKey, itemKey, installLink, scope, errorText
 * @returns {{text: string, action?: 'retry'|'copy'}|null}
 */
export const nextStep = (sourceId, entry, ctx = {}) => {
  if (entry.state === STATE.SEEN) return null;
  const name = sourceName(sourceId);
  const errorText = entry.errorText || ctx.errorText;
  switch (entry.reason) {
    case 'hiddenLinked':
      if (!ctx.lead) return { text: `Ask a Jira admin who owns project ${ctx.projectKey}`, action: 'copy' };
      return {
        text: `Ask ${ctx.lead} of project ${ctx.projectKey} whether ${ctx.itemKey} affects their linked work`,
        action: 'copy',
      };
    case 'error':
    case 'limit':
      if (isGraph(sourceId)) return { text: withError('Retry in 30 seconds.', errorText), action: 'retry' };
      return { text: withError('Retry.', errorText), action: 'retry' };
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
      return { text: withError('Retry in 30 seconds.', errorText), action: 'retry' };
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
