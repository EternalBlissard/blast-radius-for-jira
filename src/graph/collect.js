import { GRAPH_SOURCES, PAGE_CAP } from '../core/sources.js';
import { readGraphAnswer } from '../core/classify.js';
import { buildQuery } from './query.js';

export const RETRY_TRIES = 3;
export const RETRY_WAITS = [300, 900];

// Most graph calls one run can make. Per source: PAGE_CAP pages of RETRY_TRIES attempts each, then,
// only when the last page ended the list empty (no overCap), one canary read of RETRY_TRIES attempts.
export const MAX_CALLS_PER_RUN = GRAPH_SOURCES.length * (PAGE_CAP + 1) * RETRY_TRIES;

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const endCursorOf = (response, field) => {
  const connection = response && response.data && response.data[field];
  return (connection && connection.pageInfo && connection.pageInfo.endCursor) || null;
};

// A refusal can pass within seconds; a limit must reach the cross-source rule at once, and null records
// have proved to persist, so neither of those is worth another call.
const isTransient = (answer) => answer.status === 'error' && !(answer.nullNodes > 0);

/**
 * Run one graph call, repeating it while it fails with a transient error.
 * @param {() => Promise<{status: string, nullNodes?: number}>} attempt  one call, already read by readGraphAnswer
 * @param {{tries?: number, waits?: number[], sleep?: (ms: number) => Promise<void>}} [options]
 * @returns {Promise<{value: object, calls: number}>}  the last attempt's value, untouched, and how many calls ran
 */
export const withRetry = async (attempt, { tries = RETRY_TRIES, waits = RETRY_WAITS, sleep = realSleep } = {}) => {
  let calls = 0;
  for (;;) {
    const value = await attempt();
    calls += 1;
    if (!isTransient(value) || calls >= tries) return { value, calls };
    await sleep(waits[Math.min(calls - 1, waits.length - 1)] || 0);
  }
};

const readPage = (request, query, field, variables, retry) =>
  withRetry(async () => {
    const response = await request(query, variables);
    return { ...readGraphAnswer(response, field), cursor: endCursorOf(response, field) };
  }, retry);

/**
 * Read one graph source for one work item, page by page, up to PAGE_CAP pages, each page with retries.
 * @param {(query: string, variables: object) => Promise<object>} request  the bridge graph call
 * @param {{tries?: number, waits?: number[], sleep?: (ms: number) => Promise<void>}} [retry]
 * @returns {Promise<{status: 'data'|'empty'|'error'|'limit', items: object[], overCap: boolean, calls: number,
 *   errorText?: string, nullNodes?: number}>}  `calls` counts every attempt made
 */
export const collectSource = async (request, sourceId, ari, retry = {}) => {
  const { query, field } = buildQuery(sourceId);
  const items = [];
  let after = null;
  let calls = 0;
  for (let page = 1; page <= PAGE_CAP; page += 1) {
    const { value: answer, calls: used } = await readPage(request, query, field, { id: ari, after }, retry);
    calls += used;
    if (answer.status === 'error' || answer.status === 'limit') {
      const failed = { status: answer.status, items: [], overCap: false, calls, errorText: answer.errorText };
      return answer.nullNodes ? { ...failed, nullNodes: answer.nullNodes } : failed;
    }
    items.push(...answer.items);
    if (!answer.hasNextPage) return { status: items.length > 0 ? 'data' : 'empty', items, overCap: false, calls };
    after = answer.cursor;
  }
  // The cap was reached and the graph still reports a further page.
  return { status: items.length > 0 ? 'data' : 'empty', items, overCap: true, calls };
};

// Re-read the canary item with one page of the same query; only its status and null-edge count count.
const readCanary = async (request, sourceId, canaryAri, retry) => {
  const { query, field } = buildQuery(sourceId);
  const { value, calls } = await readPage(request, query, field, { id: canaryAri, after: null }, retry);
  const { status, errorText, nullNodes } = value;
  const out = errorText ? { status, errorText } : { status };
  return { canary: nullNodes ? { ...out, nullNodes } : out, calls };
};

const proveEmpty = async (request, sourceId, canaries, retry) => {
  if ((canaries.notBrowsable || []).includes(sourceId)) return { canary: { status: 'cannotBrowse' }, calls: 0 };
  const canaryAri = canaries[sourceId];
  if (!canaryAri) return { canary: { status: 'none' }, calls: 0 };
  return readCanary(request, sourceId, canaryAri, retry);
};

/**
 * Read S3 to S5 for one work item, with a canary re-read for each source that answered empty.
 * Never more than MAX_CALLS_PER_RUN graph calls.
 * @param {(query: string, variables: object) => Promise<object>} request
 * @param {string} ari  work item ARI
 * @param {{S3?: string, S4?: string, S5?: string, notBrowsable?: string[]}} canaries  canaries the caller can browse
 * @param {{tries?: number, waits?: number[], sleep?: (ms: number) => Promise<void>}} [retry]
 * @returns {Promise<Record<string, {answer: object, canary?: {status: string, errorText?: string,
 *   nullNodes?: number}, calls: number}> & {calls: number}>}  input for classifyRun; each source's `calls` and
 *   the top-level `calls` total count every graph call, retries and canary reads included
 */
export const collectGraph = async (request, ari, canaries = {}, retry = {}) => {
  const entries = await Promise.all(
    GRAPH_SOURCES.map(async ({ id }) => {
      const answer = await collectSource(request, id, ari, retry);
      if (answer.status !== 'empty' || answer.overCap) return [id, { answer, calls: answer.calls }];
      const { canary, calls } = await proveEmpty(request, id, canaries, retry);
      return [id, { answer, canary, calls: answer.calls + calls }];
    }),
  );
  const calls = entries.reduce((sum, [, entry]) => sum + entry.calls, 0);
  return { ...Object.fromEntries(entries), calls };
};
