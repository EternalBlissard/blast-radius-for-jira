import { classifyRun } from '../core/classify.js';
import { classifyItem, latestByEnvironment } from '../core/impact.js';
import { GRAPH_SOURCES, PAGE_SIZE } from '../core/sources.js';
import { readLinked, readRemoteLinks, readRoot, toClassifierInput } from '../jira/read.js';
import { saveSnapshot } from '../store/snapshots.js';
import { callerCanaries, callerOf, graphMode, readDefaultSettings } from './views.js';

// Write-side call of the panel: one run for one work item and one user.
// Nothing here imports the Forge client; `request` (Jira REST as the calling user) and `kv`
// (app storage) are passed in.
//
// Write filter: who is calling, which work item is open and whether graph sources are on come
// from the resolver context and the settings. The browser supplies the graph answers only, and
// those are cleaned to a known shape before anything reads them.

const ERROR_TEXT_MAX = 300;
const ANSWER_STATUSES = ['data', 'empty', 'error', 'limit'];
const NO_ANSWER = 'No graph answer received';
const NO_CANARY_ANSWER = 'No canary answer received';
// A null-node error stops collection on the page it arrives, so one page bounds the count.
const NULL_NODES_MAX = PAGE_SIZE;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0;
const isHttps = (value) => typeof value === 'string' && value.startsWith('https://');

const noAnswer = () => ({ status: 'error', items: [], overCap: false, errorText: NO_ANSWER });

// Count of linked items the graph returned as null; only meaningful on an error.
const cleanNullNodes = (status, nullNodes) =>
  status === 'error' && Number.isInteger(nullNodes) && nullNodes > 0 && nullNodes <= NULL_NODES_MAX ? nullNodes : 0;

const cleanAnswer = (answer) => {
  if (!isObject(answer) || !ANSWER_STATUSES.includes(answer.status) || !Array.isArray(answer.items)) return noAnswer();
  const failed = answer.status === 'error' || answer.status === 'limit';
  // Null edges are real (the graph returns them); a node with no id cannot become an Item.
  const items = failed ? [] : answer.items.filter((node) => isObject(node) && isText(node.id));
  const out = {
    // Whether there is data is decided by the nodes that survived, not by the claimed status.
    status: failed ? answer.status : items.length > 0 ? 'data' : 'empty',
    items,
    overCap: answer.overCap === true,
  };
  if (typeof answer.errorText === 'string') out.errorText = answer.errorText.slice(0, ERROR_TEXT_MAX);
  const nullNodes = cleanNullNodes(answer.status, answer.nullNodes);
  if (nullNodes > 0) out.nullNodes = nullNodes;
  return out;
};

/**
 * Proof for one empty answer. Which canary applies is decided here, from the settings and a browse
 * check as the caller; the browser supplies only what the graph said when it re-read that canary.
 * A result sent for a source with no canary, or with a canary the caller cannot browse, is ignored.
 */
const cleanCanary = (sent, sourceId, canaries) => {
  if ((canaries.notBrowsable || []).includes(sourceId)) return { status: 'cannotBrowse' };
  if (!isText(canaries[sourceId])) return { status: 'none' };
  if (!isObject(sent) || !ANSWER_STATUSES.includes(sent.status)) return { status: 'error', errorText: NO_CANARY_ANSWER };
  if (sent.status === 'data' || sent.status === 'empty') return { status: sent.status };
  const out = { status: sent.status };
  if (typeof sent.errorText === 'string') out.errorText = sent.errorText.slice(0, ERROR_TEXT_MAX);
  const nullNodes = cleanNullNodes(sent.status, sent.nullNodes);
  if (nullNodes > 0) out.nullNodes = nullNodes;
  return out;
};

/**
 * Bring the graph answers sent by the browser to the shape classifyRun expects.
 * A source with a missing or malformed answer becomes an error, so it reads as Not checked.
 * An empty answer gets a canary result only for a source listed in `canaries`; with none passed,
 * an empty answer never counts as proven.
 * @param {unknown} graph  payload value, untrusted
 * @param {{S3?: string, S4?: string, S5?: string, notBrowsable?: string[]}} [canaries]  from callerCanaries
 * @returns {Record<string, {answer: object, canary?: {status: string, errorText?: string, nullNodes?: number}}>}
 */
export const cleanGraph = (graph, canaries = {}) => {
  const sent = isObject(graph) ? graph : {};
  const out = {};
  for (const { id } of GRAPH_SOURCES) {
    const answer = cleanAnswer(isObject(sent[id]) ? sent[id].answer : undefined);
    out[id] = answer.status === 'empty' ? { answer, canary: cleanCanary(sent[id].canary, id, canaries) } : { answer };
  }
  return out;
};

const KIND = { S3: 'pullRequest', S4: 'deployment', S5: 'goal' };
// Item field -> node field, per source.
const NODE_FIELDS = {
  S3: { title: 'title', status: 'status', key: 'displayId' },
  S4: { title: 'displayName', status: 'state' },
  S5: { title: 'name', key: 'key' },
};

const environmentOf = (node) => {
  if (!isObject(node.environment)) return undefined;
  const out = {};
  for (const field of ['id', 'type']) {
    if (typeof node.environment[field] === 'string') out[field] = node.environment[field];
  }
  return out;
};

/**
 * One graph node as an Item. Only string fields are copied, and a link only when it is https.
 * @param {'S3'|'S4'|'S5'} sourceId
 * @param {object} node
 * @returns {object|null} null when the node has no string id
 */
export const toItem = (sourceId, node) => {
  const fields = NODE_FIELDS[sourceId];
  if (!fields || !isObject(node) || !isText(node.id)) return null;
  const item = { kind: KIND[sourceId], source: sourceId, id: node.id };
  for (const [to, from] of Object.entries(fields)) {
    if (typeof node[from] === 'string') item[to] = node[from];
  }
  if (isHttps(node.url)) item.url = node.url;
  if (sourceId === 'S4') {
    const environment = environmentOf(node);
    if (environment) item.environment = environment;
  }
  return item;
};

const withBrowseUrl = (item, siteUrl) =>
  item.kind === 'workItem' && isHttps(siteUrl) && isText(item.key)
    ? { ...item, url: `${siteUrl}/browse/${encodeURIComponent(item.key)}` }
    : item;

/**
 * Collect, classify and store the map of the open work item for the calling user.
 * @param {object} run
 * @param {object} run.context  resolver context: the only source of the account and the work item
 * @param {unknown} run.graph  graph answers collected in the browser, untrusted
 * @param {(path: string) => Promise<{status: number, json: object}>} run.request  Jira REST as the user
 * @param {{get: Function, set: Function}} run.kv
 * @param {string} run.now  ISO time of the run
 * @returns {Promise<{state: 'refused'} | {state: 'failed', errorText: string} | {state: 'failed', reason: 'tooLarge'|'badIssueId'}
 *   | {state: 'snapshot', snapshot: object, rootChanged: false}>}  the view readView gives right after
 */
export const mapImpact = async ({
  context,
  graph,
  request,
  kv,
  now,
  readSettings = readDefaultSettings,
  graphAvailable = true,
}) => {
  const { accountId, issueKey } = callerOf(context);
  if (!accountId || !issueKey) return { state: 'failed', errorText: 'No signed-in user or no work item in context' };

  // The browse check on the root item comes first: a refused user reads and stores nothing.
  const root = await readRoot(request, issueKey);
  if (root.status === 'refused') return { state: 'refused' };
  if (root.status !== 'ok') return { state: 'failed', errorText: root.errorText };

  const [linked, remote] = await Promise.all([
    readLinked(request, root.issue.links),
    readRemoteLinks(request, issueKey),
  ]);
  const { links, remoteLinks } = toClassifierInput({ root, linked, remote });

  const settings = await readSettings();
  const mode = graphMode(settings, graphAvailable);
  // The canary browse checks run again here, as the caller: what prepare told the browser is not trusted.
  const cleaned = mode === 'on' ? cleanGraph(graph, await callerCanaries({ context, request, settings })) : {};
  const coverage = classifyRun({ graphMode: mode, links, remoteLinks, graph: cleaned });

  const graphItems = [];
  let deploymentNodes = [];
  if (mode === 'on') {
    for (const { id } of GRAPH_SOURCES) {
      const { answer } = cleaned[id];
      if (answer.status !== 'data') continue;
      if (id === 'S4') deploymentNodes = answer.items;
      graphItems.push(...answer.items.map((node) => toItem(id, node)).filter(Boolean));
    }
  }

  const siteUrl = context && context.siteUrl;
  const classContext = { latestByEnvironment: latestByEnvironment(deploymentNodes) };
  const items = [...linked.items.map((item) => withBrowseUrl(item, siteUrl)), ...remote.items, ...graphItems].map(
    (item) => ({ ...item, class: classifyItem(item, classContext) }),
  );

  const result = await saveSnapshot(kv, {
    version: 1,
    issueId: root.issue.id,
    issueKey: root.issue.key,
    accountId,
    collectedAt: now,
    rootUpdatedAt: root.issue.updated,
    coverage,
    items,
  });
  // The store's reason code is passed bare; the panel turns it into a sentence.
  if (!result.ok) return { state: 'failed', reason: result.reason };
  return { state: 'snapshot', snapshot: result.snapshot, rootChanged: false };
};
