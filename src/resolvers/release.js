import { aggregate, BUCKET } from '../core/buckets.js';
import { verdictLine } from '../core/text.js';
import { isRootChanged, readFor } from '../store/snapshots.js';
import { mapImpactLine, prepareLine } from '../service/logLines.js';
import { mapImpact } from '../service/mapImpact.js';
import { prepare, readDefaultSettings } from '../service/views.js';

// Release view: one fix version of the open project, as far as the caller has mapped it.
// Nothing here imports the Forge client: `request` is Jira REST as the calling user and `kv` is app
// storage, both passed in, so tests replace them.
// Only the caller's own fresh snapshots add to the counts; every other item shows its key and bucket.

export const PROJECT_PAGE = 'jira:projectPage';
export const SEARCH_MAX = 50;

export const PROJECT_PAGE_ONLY_TEXT = 'The release view can be opened from the project page only.';
export const BAD_VERSION_TEXT = 'Pick a version of this project.';
export const SEARCH_FAILED_TEXT = 'The items of this version could not be read. Try again.';
export const VERSIONS_FAILED_TEXT = 'The versions of this project could not be read. Try again.';
export const EMPTY_VERSION_TEXT = 'This version has no work items.';
export const BAD_ITEM_TEXT = 'Pick a work item of this project.';
export const ITEM_NOT_AVAILABLE_TEXT = 'This work item cannot be mapped from this version.';

const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const NUMERIC_ID = /^\d+$/;

const refuse = (reason, text) => ({ ok: false, reason, text });

/** Project key of the project page the call comes from, or null for any other module. */
export const projectOf = (context) => {
  const extension = context && context.extension;
  if (!extension || extension.type !== PROJECT_PAGE) return null;
  const key = extension.project && extension.project.key;
  return typeof key === 'string' && PROJECT_KEY_PATTERN.test(key) ? key : null;
};

// A thrown request (network, timeout) becomes a response with no status.
const call = async (request, path) => {
  try {
    const response = await request(path);
    return { status: response && response.status, json: response && response.json };
  } catch (error) {
    return { status: null, json: null };
  }
};

/**
 * Versions of the project, unreleased first. Archived versions are left out.
 * @returns {Promise<{ok: false, reason: string, text: string}
 *   | {ok: true, projectKey: string, versions: {id: string, name: string, released: boolean}[]}>}
 */
export const releaseVersions = async ({ context, request }) => {
  const projectKey = projectOf(context);
  if (!projectKey || !context.accountId) return refuse('projectPageOnly', PROJECT_PAGE_ONLY_TEXT);
  const response = await call(request, `/rest/api/3/project/${encodeURIComponent(projectKey)}/versions`);
  if (response.status !== 200 || !Array.isArray(response.json)) return refuse('versionsFailed', VERSIONS_FAILED_TEXT);
  const versions = response.json
    .filter((raw) => raw && !raw.archived && NUMERIC_ID.test(String(raw.id)))
    .map((raw) => ({ id: String(raw.id), name: String(raw.name || raw.id), released: Boolean(raw.released) }));
  const unreleased = versions.filter((version) => !version.released);
  const released = versions.filter((version) => version.released).reverse();
  return { ok: true, projectKey, versions: [...unreleased, ...released] };
};

const searchPath = (projectKey, versionId) => {
  const jql = `project = "${projectKey}" AND fixVersion = ${versionId} ORDER BY key ASC`;
  return `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=updated&maxResults=${SEARCH_MAX}`;
};

const toEntry = (raw) => ({
  issueId: String(raw.id),
  key: raw.key,
  updated: raw.fields ? raw.fields.updated : undefined,
});

const KIND_FIELDS = ['blockedWorkItems', 'openPullRequests', 'inFlightDeployments'];

/**
 * The verdict line of the version: counts by kind over the caller's fresh maps, then how many of
 * those maps have a source that was not checked.
 */
export const releaseVerdict = (result) => {
  const mapped = result.buckets[BUCKET.MAPPED_BY_YOU];
  if (mapped === 0) return 'None of these items has a fresh map of yours.';
  const anyCount = KIND_FIELDS.some((kind) => (result.verdict[kind] || 0) > 0);
  const parts = [anyCount ? verdictLine(result.verdict, {}) : `Nothing found in your ${mapped} fresh ${mapped === 1 ? 'map' : 'maps'}`];
  const n = result.incomplete;
  if (n > 0) parts.push(`${n} ${n === 1 ? 'map has' : 'maps have'} a source not checked`);
  return parts.join(' · ');
};

/**
 * One fix version as the caller has mapped it. The items come from a single JQL search as the
 * caller, so every item listed is one the caller can open; storage is read only for those.
 * @param {{versionId: string}} payload
 * @returns {Promise<{ok: false, reason: string, text: string} | {ok: true, versionId: string,
 *   total: number, more: boolean, buckets: Record<string, number>, incomplete: number,
 *   verdict: object, verdictText: string, items: {key: string, bucket: string, incomplete?: boolean}[]}>}
 */
export const releaseView = async ({ context, payload, request, kv, now }) => {
  const projectKey = projectOf(context);
  const accountId = context && context.accountId;
  if (!projectKey || !accountId) return refuse('projectPageOnly', PROJECT_PAGE_ONLY_TEXT);
  const versionId = payload && payload.versionId !== undefined ? String(payload.versionId) : '';
  if (!NUMERIC_ID.test(versionId)) return refuse('badVersion', BAD_VERSION_TEXT);

  const response = await call(request, searchPath(projectKey, versionId));
  if (response.status !== 200 || !response.json || !Array.isArray(response.json.issues)) {
    return refuse('searchFailed', SEARCH_FAILED_TEXT);
  }
  const found = response.json.issues
    .filter((raw) => raw && NUMERIC_ID.test(String(raw.id)) && typeof raw.key === 'string')
    .slice(0, SEARCH_MAX)
    .map(toEntry);
  const more = Boolean(response.json.nextPageToken) || response.json.isLast === false;

  const entries = await Promise.all(
    found.map(async ({ issueId, key, updated }) => {
      const readResult = await readFor(kv, { issueId, accountId, now });
      const rootChanged = readResult.kind === 'snapshot' && isRootChanged(readResult.snapshot, updated);
      return { key, readResult, rootChanged };
    }),
  );
  const result = aggregate(entries);
  const verdictText = found.length === 0 ? EMPTY_VERSION_TEXT : releaseVerdict(result);
  return { ok: true, versionId, total: found.length, more, ...result, verdictText };
};

const ISSUE_KEY_PATTERN = /^([A-Z][A-Z0-9_]*)-[1-9][0-9]*$/;

const itemSearchPath = (projectKey, versionId, issueKey) => {
  const jql = `project = "${projectKey}" AND fixVersion = ${versionId} AND key = "${issueKey}"`;
  return `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=updated&maxResults=1`;
};

/**
 * The work item a batch run is for, checked as the caller: the call comes from the project page with a
 * signed-in user, and one search as that user finds the item in the page's project and in the version.
 * The id and key returned are the ones Jira gave back, never the ones sent by the browser. An item that
 * does not exist, is outside the version or cannot be opened gives the same refusal.
 * @param {{versionId?: unknown, issueKey?: unknown}} payload
 * @returns {Promise<{ok: false, reason: string, text: string} | {ok: true, accountId: string, issueId: string, issueKey: string}>}
 */
export const releaseItem = async ({ context, payload, request }) => {
  const projectKey = projectOf(context);
  const accountId = context && context.accountId;
  if (!projectKey || !accountId) return refuse('projectPageOnly', PROJECT_PAGE_ONLY_TEXT);
  const versionId = payload && payload.versionId !== undefined ? String(payload.versionId) : '';
  if (!NUMERIC_ID.test(versionId)) return refuse('badVersion', BAD_VERSION_TEXT);
  const issueKey = payload && typeof payload.issueKey === 'string' ? payload.issueKey : '';
  const match = ISSUE_KEY_PATTERN.exec(issueKey);
  if (!match || match[1] !== projectKey) return refuse('badItem', BAD_ITEM_TEXT);

  const response = await call(request, itemSearchPath(projectKey, versionId, issueKey));
  const issues = response.status === 200 && response.json && Array.isArray(response.json.issues) ? response.json.issues : [];
  const found = issues[0];
  if (!found || !NUMERIC_ID.test(String(found.id)) || typeof found.key !== 'string' || !ISSUE_KEY_PATTERN.test(found.key)) {
    return refuse('itemNotAvailable', ITEM_NOT_AVAILABLE_TEXT);
  }
  return { ok: true, accountId, issueId: String(found.id), issueKey: found.key };
};

// Context for the panel services: the account from the platform, the work item from the search.
// Cloud id and site URL are the platform's too; the services need them for canaries and links.
const serviceContext = (context, item) => {
  const out = { accountId: item.accountId, extension: { issue: { id: item.issueId, key: item.issueKey } } };
  if (typeof context.cloudId === 'string') out.cloudId = context.cloudId;
  if (typeof context.siteUrl === 'string') out.siteUrl = context.siteUrl;
  return out;
};

/**
 * First call of one batch run: the panel's prepare, for a checked item of the version. Also returns the
 * item's id and key, so the browser can name it to the graph.
 */
export const releasePrepare = async ({ context, payload, request, readSettings }) => {
  const item = await releaseItem({ context, payload, request });
  if (!item.ok) return item;
  const prepared = await prepare({ context: serviceContext(context, item), request, readSettings });
  return prepared && prepared.ok ? { ...prepared, issueId: item.issueId, issueKey: item.issueKey } : prepared;
};

/**
 * Second call of one batch run: the panel's mapImpact, for a checked item of the version. Only the
 * graph answers are taken from the payload; mapImpact cleans them.
 */
export const releaseMapImpact = async ({ context, payload, request, kv, now, readSettings }) => {
  const item = await releaseItem({ context, payload, request });
  if (!item.ok) return { state: 'failed', ...item };
  return mapImpact({ context: serviceContext(context, item), graph: payload && payload.graph, request, kv, now, readSettings });
};

// One `BR|` line per call. A log line never changes the result and never throws.
const logged = (log, buildLine, issueKey, result) => {
  try {
    log(buildLine({ issueKey: typeof issueKey === 'string' && ISSUE_KEY_PATTERN.test(issueKey) ? issueKey : undefined, result }));
  } catch (error) {
    // A log line is never worth a failed call.
  }
  return result;
};

/**
 * Register the release view calls on a Forge resolver.
 * @param {{define: Function}} resolver
 * @param {{request: Function, kv: object, now?: () => string, readSettings?: () => Promise<object>,
 *   log?: (line: string) => void}} deps
 */
export const defineReleaseResolvers = (
  resolver,
  { request, kv, now = () => new Date().toISOString(), readSettings = readDefaultSettings, log = console.log },
) => {
  // Identity and project come from the context; only the version id, the item key and the graph
  // answers are taken from the payload, and each is checked before use.
  resolver.define('releaseVersions', ({ context }) => releaseVersions({ context, request }));
  resolver.define('releaseView', ({ context, payload }) =>
    releaseView({ context, payload: { versionId: payload && payload.versionId }, request, kv, now: now() }),
  );
  resolver.define('releasePrepare', async ({ context, payload }) => {
    const sent = { versionId: payload && payload.versionId, issueKey: payload && payload.issueKey };
    const result = await releasePrepare({ context, payload: sent, request, readSettings });
    return logged(log, prepareLine, result.issueKey, result);
  });
  resolver.define('releaseMapImpact', async ({ context, payload }) => {
    const sent = { versionId: payload && payload.versionId, issueKey: payload && payload.issueKey, graph: payload && payload.graph };
    const result = await releaseMapImpact({ context, payload: sent, request, kv, now: now(), readSettings });
    const issueKey = result && result.snapshot ? result.snapshot.issueKey : undefined;
    return logged(log, mapImpactLine, issueKey, result);
  });
};
