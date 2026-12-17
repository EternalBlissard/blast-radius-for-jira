import { GRAPH_SOURCES } from './sources.js';

// Coverage meter: four states per source. `reason` selects the next step shown to the user.
export const STATE = {
  SEEN: 'Seen',
  NOT_PERMITTED: 'Not permitted',
  UNKNOWN: 'Unknown',
  NOT_CHECKED: 'Not checked',
};

// Provisional: no limited graph response has been observed (PROBES.md, P4).
const LIMIT_PATTERN = /rate.?limit|too many requests|\b429\b/i;

const isLimitError = (error) =>
  LIMIT_PATTERN.test(String(error && error.message)) ||
  (error && error.extensions && error.extensions.statusCode === 429);

const NULL_NODE = 'NullValueInNonNullableField';

// Edges the graph counted but returned as null: every error is a null-value error on an edge of
// `field`, and the connection itself is present. Returns the number of null edges, or 0.
const countNullNodes = (response, field) => {
  const connection = response.data && response.data[field];
  if (!connection || !Array.isArray(connection.edges)) return 0;
  const pathOf = (error) =>
    Array.isArray(error.path) ? error.path.map(String) : String(error.path || '').split('/').filter(Boolean);
  const onEdge = (error) => {
    if (!error || !error.extensions || error.extensions.classification !== NULL_NODE) return false;
    const path = pathOf(error);
    return path[0] === field && path[1] === 'edges';
  };
  if (!response.errors.every(onEdge)) return 0;
  return connection.edges.filter((edge) => edge === null || (edge && edge.node == null)).length;
};

/**
 * Turn one raw Teamwork Graph response into a status the classifier understands.
 * Graph errors arrive as HTTP 200 with an `errors` array, so the HTTP status is never read.
 * `nullNodes` is set when the graph counted linked items but returned them as null.
 * @returns {{status: 'data'|'empty'|'error'|'limit', items: object[], hasNextPage: boolean,
 *   errorText?: string, nullNodes?: number}}
 */
export const readGraphAnswer = (response, field) => {
  const fail = (status, errorText) => ({ status, items: [], hasNextPage: false, errorText });
  if (!response || typeof response !== 'object') return fail('error', 'No response from the graph');
  if (Array.isArray(response.errors) && response.errors.length > 0) {
    const limited = response.errors.some(isLimitError);
    const out = fail(limited ? 'limit' : 'error', String(response.errors[0].message));
    const nullNodes = limited ? 0 : countNullNodes(response, field);
    return nullNodes > 0 ? { ...out, nullNodes } : out;
  }
  const connection = response.data && response.data[field];
  if (!connection || !Array.isArray(connection.edges)) return fail('error', `No data for ${field}`);
  const items = connection.edges.map((edge) => edge.node);
  const hasNextPage = Boolean(connection.pageInfo && connection.pageInfo.hasNextPage);
  return { status: items.length > 0 ? 'data' : 'empty', items, hasNextPage };
};

const seen = (reason) => ({ state: STATE.SEEN, reason });
const notChecked = (reason, errorText, nullNodes) => ({
  state: STATE.NOT_CHECKED,
  reason,
  ...(errorText ? { errorText } : {}),
  ...(nullNodes > 0 ? { nullNodes } : {}),
});

const classifyLinks = (links) => {
  if (links.status === 'error') return notChecked('error', links.errorText);
  // Not checked wins over Not permitted when both apply.
  if (links.overCap) return notChecked('linkCap');
  if (links.refusedCount > 0) return { state: STATE.NOT_PERMITTED, reason: 'hiddenLinked' };
  return seen('answered');
};

const classifyRemoteLinks = (remote) => {
  if (remote.status === 'error') return notChecked('error', remote.errorText);
  if (remote.overCap) return notChecked('overCap');
  return seen('answered');
};

const classifyGraphSource = ({ answer, canary }, anyLimit) => {
  if (answer.status === 'limit') return notChecked('limit', answer.errorText);
  if (answer.status === 'error') return notChecked('error', answer.errorText, answer.nullNodes);
  if (answer.overCap) return notChecked('overCap');
  if (answer.status === 'data') return seen('items');
  // Empty answer from here on: it needs proof before it counts.
  if (anyLimit) return notChecked('limitElsewhere');
  const proof = canary ? canary.status : 'none';
  if (proof === 'none') return { state: STATE.UNKNOWN, reason: 'noCanary' };
  if (proof === 'cannotBrowse') return { state: STATE.UNKNOWN, reason: 'canaryNotBrowsable' };
  if (proof === 'data') return seen('emptyCanaryProof');
  if (proof === 'empty') return notChecked('canaryBlind');
  // The canary's links were listed but its records came back null: listing works for the caller.
  if (proof === 'error' && Number.isInteger(canary.nullNodes) && canary.nullNodes > 0) {
    return { ...seen('emptyCanaryLinks'), canaryLinks: canary.nullNodes };
  }
  return notChecked('canaryError', canary.errorText);
};

/**
 * Decide the state of all five sources for one run (one work item, one user).
 * @param {object} run
 * @param {'on'|'off'|'absent'} run.graphMode  admin switch off, or the build without graph scopes
 * @param {{status: 'ok'|'error', overCap?: boolean, refusedCount?: number, errorText?: string}} run.links  S1
 * @param {{status: 'ok'|'error', overCap?: boolean, errorText?: string}} run.remoteLinks  S2
 * @param {Record<string, {answer: object, canary?: {status: string, errorText?: string, nullNodes?: number}}>} run.graph
 *   S3 to S5
 */
export const classifyRun = ({ graphMode, links, remoteLinks, graph }) => {
  const result = { S1: classifyLinks(links), S2: classifyRemoteLinks(remoteLinks) };
  if (graphMode !== 'on') {
    const reason = graphMode === 'off' ? 'graphOff' : 'noGraphBuild';
    for (const source of GRAPH_SOURCES) result[source.id] = notChecked(reason);
    return result;
  }
  // A limit on any graph call in the run, canary reads included, distrusts every empty answer.
  const anyLimit = GRAPH_SOURCES.some(({ id }) => {
    const entry = graph[id];
    return entry.answer.status === 'limit' || (entry.canary && entry.canary.status === 'limit');
  });
  for (const source of GRAPH_SOURCES) result[source.id] = classifyGraphSource(graph[source.id], anyLimit);
  return result;
};
