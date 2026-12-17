import { aggregate, BUCKET } from '../core/buckets.js';
import { verdictLine } from '../core/text.js';
import { isRootChanged, readFor } from '../store/snapshots.js';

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
  return { ok: true, versionId, total: found.length, more, ...result, verdictText: releaseVerdict(result) };
};

/**
 * Register the release view calls on a Forge resolver.
 * @param {{define: Function}} resolver
 * @param {{request: Function, kv: object, now?: () => string}} deps
 */
export const defineReleaseResolvers = (resolver, { request, kv, now = () => new Date().toISOString() }) => {
  // Identity and project come from the context; only the version id is taken from the payload.
  resolver.define('releaseVersions', ({ context }) => releaseVersions({ context, request }));
  resolver.define('releaseView', ({ context, payload }) =>
    releaseView({ context, payload: { versionId: payload && payload.versionId }, request, kv, now: now() }),
  );
};
