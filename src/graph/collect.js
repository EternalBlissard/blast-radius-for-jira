import { GRAPH_SOURCES, PAGE_CAP } from '../core/sources.js';
import { readGraphAnswer } from '../core/classify.js';
import { buildQuery } from './query.js';

const endCursorOf = (response, field) => {
  const connection = response && response.data && response.data[field];
  return (connection && connection.pageInfo && connection.pageInfo.endCursor) || null;
};

/**
 * Read one graph source for one work item, page by page, up to PAGE_CAP pages.
 * @param {(query: string, variables: object) => Promise<object>} request  the bridge graph call
 * @returns {Promise<{status: 'data'|'empty'|'error'|'limit', items: object[], overCap: boolean, errorText?: string,
 *   nullNodes?: number}>}
 */
export const collectSource = async (request, sourceId, ari) => {
  const { query, field } = buildQuery(sourceId);
  const items = [];
  let after = null;
  for (let page = 1; page <= PAGE_CAP; page += 1) {
    const response = await request(query, { id: ari, after });
    const answer = readGraphAnswer(response, field);
    if (answer.status === 'error' || answer.status === 'limit') {
      const failed = { status: answer.status, items: [], overCap: false, errorText: answer.errorText };
      return answer.nullNodes ? { ...failed, nullNodes: answer.nullNodes } : failed;
    }
    items.push(...answer.items);
    if (!answer.hasNextPage) return { status: items.length > 0 ? 'data' : 'empty', items, overCap: false };
    after = endCursorOf(response, field);
  }
  // The cap was reached and the graph still reports a further page.
  return { status: items.length > 0 ? 'data' : 'empty', items, overCap: true };
};

// Re-read the canary item with one page of the same query; only its status and null-edge count count.
const readCanary = async (request, sourceId, canaryAri) => {
  const { query, field } = buildQuery(sourceId);
  const response = await request(query, { id: canaryAri, after: null });
  const { status, errorText, nullNodes } = readGraphAnswer(response, field);
  const out = errorText ? { status, errorText } : { status };
  return nullNodes ? { ...out, nullNodes } : out;
};

const proveEmpty = async (request, sourceId, canaries) => {
  if ((canaries.notBrowsable || []).includes(sourceId)) return { status: 'cannotBrowse' };
  const canaryAri = canaries[sourceId];
  if (!canaryAri) return { status: 'none' };
  return readCanary(request, sourceId, canaryAri);
};

/**
 * Read S3 to S5 for one work item, with a canary re-read for each source that answered empty.
 * @param {(query: string, variables: object) => Promise<object>} request
 * @param {string} ari  work item ARI
 * @param {{S3?: string, S4?: string, S5?: string, notBrowsable?: string[]}} canaries  canaries the caller can browse
 * @returns {Promise<Record<string, {answer: object, canary?: {status: string, errorText?: string,
 *   nullNodes?: number}}>>}  input for classifyRun
 */
export const collectGraph = async (request, ari, canaries = {}) => {
  const entries = await Promise.all(
    GRAPH_SOURCES.map(async ({ id }) => {
      const answer = await collectSource(request, id, ari);
      if (answer.status !== 'empty' || answer.overCap) return [id, { answer }];
      return [id, { answer, canary: await proveEmpty(request, id, canaries) }];
    }),
  );
  return Object.fromEntries(entries);
};
