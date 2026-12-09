import { GRAPH_SOURCES } from '../core/sources.js';
import { issueAri } from '../graph/query.js';

// Coverage Doctor settings: the graph switch and one canary work item per graph source.
// `kv` is injected: `{ get(key), set(key, value) }`, sync or async.

export const SETTINGS_KEY = 'settings';

const GRAPH_IDS = GRAPH_SOURCES.map((source) => source.id);

export const defaultSettings = () => ({ graph: 'on', canaries: {} });

const isIssueId = (issueId) => /^\d+$/.test(String(issueId));

const cleanCanary = (canary) => {
  if (!canary || typeof canary !== 'object') return undefined;
  if (!isIssueId(canary.issueId) || typeof canary.issueKey !== 'string' || !canary.issueKey) return undefined;
  return { issueId: String(canary.issueId), issueKey: canary.issueKey };
};

/** Keep only known fields: graph 'on' or 'off', canaries for S3 to S5 with a numeric issue id and a key. */
const cleanSettings = (settings) => {
  const source = settings && typeof settings === 'object' ? settings : {};
  const canaries = {};
  for (const id of GRAPH_IDS) {
    const canary = cleanCanary(source.canaries && source.canaries[id]);
    if (canary) canaries[id] = canary;
  }
  return { graph: source.graph === 'off' ? 'off' : 'on', canaries };
};

/** Stored settings, or the defaults (graph on, no canaries) when nothing is stored. */
export const readSettings = async (kv) => cleanSettings(await kv.get(SETTINGS_KEY));

/**
 * Store settings after cutting them to the known fields.
 * @returns {Promise<{graph: 'on'|'off', canaries: object}>} what was stored
 */
export const writeSettings = async (kv, settings) => {
  const stored = cleanSettings(settings);
  await kv.set(SETTINGS_KEY, stored);
  return stored;
};

const browsable = async (canBrowse, canary) => {
  try {
    return (await canBrowse({ issueId: canary.issueId, issueKey: canary.issueKey })) === true;
  } catch {
    return false;
  }
};

/**
 * Canary items the caller may re-read in the graph. A canary the caller cannot browse appears only
 * as its source id in `notBrowsable`: its key and id are left out. Each distinct item is checked once.
 * @param {{canaries?: object}} settings
 * @param {(canary: {issueId: string, issueKey: string}) => Promise<boolean>} canBrowse  Jira check as the caller;
 *   anything other than `true`, a throw included, counts as not browsable
 * @param {string} cloudId
 * @returns {Promise<{S3?: string, S4?: string, S5?: string, notBrowsable: string[]}>}  graph ids by source
 */
export const canariesFor = async (settings, canBrowse, cloudId) => {
  const { canaries } = cleanSettings(settings);
  const checked = new Map();
  const out = { notBrowsable: [] };
  for (const id of GRAPH_IDS) {
    const canary = canaries[id];
    if (!canary) continue;
    if (!checked.has(canary.issueId)) checked.set(canary.issueId, await browsable(canBrowse, canary));
    if (checked.get(canary.issueId)) out[id] = issueAri(cloudId, canary.issueId);
    else out.notBrowsable.push(id);
  }
  return out;
};
