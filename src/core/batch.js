import { BUCKET } from './buckets.js';
import { GRAPH_SOURCES } from './sources.js';

// Release batch: maps several work items one after another, one run per item, under a graph budget.
export const BATCH_CAP = 50;
export const BUDGET_CALLS = 60;
export const BUDGET_WINDOW_MS = 20000;
// Graph calls one run is assumed to need before it starts; the calls it reports replace this afterwards.
export const RUN_RESERVE = 15;

export const RATE_LIMITED_TEXT = 'Rate limited. Retry in 30 seconds';

const MISSING = new Set([BUCKET.STALE, BUCKET.MAPPED_BY_SOMEONE_ELSE, BUCKET.NOT_MAPPED]);

/**
 * Items the batch should map: every item not mapped by the caller, plus the caller's own maps that have
 * a source Not checked. Page order is kept; at most BATCH_CAP items.
 * @param {{key: string, bucket: string, incomplete?: boolean}[]} rows  the `items` of the release view
 * @returns {{key: string, bucket: string, incomplete?: boolean}[]}
 */
export const selectForBatch = (rows) =>
  (rows || [])
    .filter((row) => Boolean(row) && (MISSING.has(row.bucket) || (row.bucket === BUCKET.MAPPED_BY_YOU && row.incomplete === true)))
    .slice(0, BATCH_CAP);

/**
 * True when a browser graph collection (output of collectGraph) met a limit in any source or canary read.
 * @param {Record<string, {answer?: {status: string}, canary?: {status: string}}>} graph
 */
export const graphLimited = (graph) =>
  GRAPH_SOURCES.some(({ id }) => {
    const entry = graph && graph[id];
    if (!entry) return false;
    return (entry.answer && entry.answer.status === 'limit') || (entry.canary && entry.canary.status === 'limit') || false;
  });

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const callsOf = (report) => {
  const calls = Number(report && report.calls);
  return Number.isFinite(calls) && calls > 0 ? calls : 0;
};

// Calls spent inside the window that ends at `at`. Each run is counted at the time it finished.
const spentAt = (spent, at) => spent.filter((entry) => at - entry.at < BUDGET_WINDOW_MS);

// How long to wait until `reserve` more calls fit in the window, given the runs still inside it.
const waitFor = (inWindow, at, reserve, budget) => {
  let used = inWindow.reduce((sum, entry) => sum + entry.calls, 0);
  if (used + reserve <= budget) return 0;
  for (const entry of inWindow) {
    used -= entry.calls;
    if (used + reserve <= budget) return entry.at + BUDGET_WINDOW_MS - at;
  }
  return inWindow.length > 0 ? inWindow[inWindow.length - 1].at + BUDGET_WINDOW_MS - at : 0;
};

/**
 * Map items one at a time, in order. Before each run, waits until the run's reserve fits in the graph
 * budget of the last BUDGET_WINDOW_MS. Stops at once when a run reports a limit; runs already finished
 * keep what they stored.
 * @param {object} args
 * @param {{key: string}[]} args.items  at most BATCH_CAP are run
 * @param {(item: {key: string}) => Promise<{calls: number, limited?: boolean}>} args.runOne  one full run
 *   for one item; `calls` counts its graph calls, `limited` is true when any of them met a limit
 * @param {() => number} [args.now]  milliseconds
 * @param {(ms: number) => Promise<void>} [args.sleep]
 * @param {(progress: {done: number, total: number, key: string, limited: boolean}) => void} [args.onProgress]
 *   called after each run, the limited one included
 * @param {{budget?: number, reserve?: number}} [args.limits]
 * @returns {Promise<{done: number, total: number, stoppedAt: number|null, reason: 'complete'|'limited'|'failed',
 *   key?: string, error?: unknown}>}  `done` counts runs that finished without a limit; `stoppedAt` is the
 *   index of the item whose run stopped the batch
 */
export const runBatch = async ({ items, runOne, now = Date.now, sleep = realSleep, onProgress, limits = {} }) => {
  const budget = limits.budget || BUDGET_CALLS;
  const reserve = Math.min(limits.reserve || RUN_RESERVE, budget);
  const queue = (items || []).slice(0, BATCH_CAP);
  const total = queue.length;
  let spent = [];
  let done = 0;
  for (let index = 0; index < total; index += 1) {
    const item = queue[index];
    for (;;) {
      const at = now();
      spent = spentAt(spent, at);
      const ms = waitFor(spent, at, reserve, budget);
      if (ms <= 0) break;
      await sleep(ms);
    }
    let report;
    try {
      report = await runOne(item);
    } catch (error) {
      return { done, total, stoppedAt: index, reason: 'failed', key: item.key, error };
    }
    spent.push({ at: now(), calls: callsOf(report) });
    const limited = Boolean(report && report.limited);
    if (!limited) done += 1;
    if (onProgress) onProgress({ done, total, key: item.key, limited });
    if (limited) return { done, total, stoppedAt: index, reason: 'limited', key: item.key };
  }
  return { done, total, stoppedAt: null, reason: 'complete' };
};
