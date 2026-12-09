import { LINK_CAP, PAGE_CAP, PAGE_SIZE } from '../core/sources.js';

// All Jira REST reads for one run, made as the user.
// `request` is `(path) => Promise<{ status, json }>`; the caller wraps the real Forge client.

const REMOTE_LINK_CAP = PAGE_SIZE * PAGE_CAP;

const isRefusal = (status) => status === 403 || status === 404;

const describe = (status, json) => {
  const messages = json && Array.isArray(json.errorMessages) ? json.errorMessages.filter(Boolean) : [];
  return messages.length > 0 ? `HTTP ${status}: ${messages[0]}` : `HTTP ${status}`;
};

// A thrown request (network, timeout) becomes a response with no status.
const call = async (request, path) => {
  try {
    const response = await request(path);
    return { status: response && response.status, json: response && response.json };
  } catch (error) {
    return { status: null, json: null, errorText: String((error && error.message) || error) };
  }
};

const failureText = (response) => response.errorText || describe(response.status, response.json);

const toLink = (raw) => {
  const outward = Boolean(raw.outwardIssue);
  const other = outward ? raw.outwardIssue : raw.inwardIssue;
  const type = raw.type || {};
  return {
    key: other.key,
    type: type.name,
    direction: outward ? 'outward' : 'inward',
    phrase: outward ? type.outward : type.inward,
    summaryInList: other.fields ? other.fields.summary : undefined,
  };
};

/**
 * Read the open work item. Also the browse check for the user, and the source of `rootUpdatedAt`.
 * @returns {Promise<{status: 'ok'|'refused'|'error', issue?: object, errorText?: string}>}
 */
export const readRoot = async (request, issueKey) => {
  const path = `/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=issuelinks,summary,updated`;
  const response = await call(request, path);
  if (isRefusal(response.status)) return { status: 'refused', errorText: failureText(response) };
  if (response.status !== 200 || !response.json) return { status: 'error', errorText: failureText(response) };
  const { id, key, fields = {} } = response.json;
  const links = (fields.issuelinks || []).filter((raw) => raw.outwardIssue || raw.inwardIssue).map(toLink);
  return { status: 'ok', issue: { id, key, summary: fields.summary, updated: fields.updated, links } };
};

/**
 * Whether the user can open one work item, asked by its numeric id. Used for the canary check.
 * Anything other than a plain 200, a thrown request included, counts as no.
 * @returns {Promise<boolean>}
 */
export const canBrowseIssue = async (request, issueId) => {
  const response = await call(request, `/rest/api/3/issue/${encodeURIComponent(issueId)}?fields=summary`);
  return response.status === 200;
};

const linkOf = (link) => ({ type: link.type, direction: link.direction, phrase: link.phrase });

/**
 * Read each linked work item as the user, at most LINK_CAP of them.
 * A refused item keeps only its link; its key and the summary from the link list are dropped.
 * @returns {Promise<{status: 'ok'|'error', items: object[], refusedCount: number, overCap: boolean, errorText?: string}>}
 */
export const readLinked = async (request, links) => {
  const overCap = links.length > LINK_CAP;
  const drawn = links.slice(0, LINK_CAP);
  const responses = await Promise.all(
    drawn.map((link) => call(request, `/rest/api/3/issue/${encodeURIComponent(link.key)}?fields=summary,status,project`)),
  );
  const items = [];
  let refusedCount = 0;
  for (const [index, response] of responses.entries()) {
    const link = drawn[index];
    if (isRefusal(response.status)) {
      refusedCount += 1;
      items.push({ kind: 'hidden', source: 'S1', id: `hidden-${refusedCount}`, link: linkOf(link) });
      continue;
    }
    if (response.status !== 200 || !response.json) {
      return { status: 'error', items: [], refusedCount, overCap, errorText: failureText(response) };
    }
    const { id, key, fields = {} } = response.json;
    const status = fields.status || {};
    items.push({
      kind: 'workItem',
      source: 'S1',
      id,
      key,
      title: fields.summary,
      status: status.name,
      done: Boolean(status.statusCategory && status.statusCategory.key === 'done'),
      projectKey: fields.project ? fields.project.key : undefined,
      link: linkOf(link),
    });
  }
  return { status: 'ok', items, refusedCount, overCap };
};

/**
 * Read the remote links of the open work item (Confluence pages and others).
 * A refused read is an error: this source has no Not permitted state.
 * @returns {Promise<{status: 'ok'|'error', items: object[], overCap: boolean, errorText?: string}>}
 */
export const readRemoteLinks = async (request, issueKey) => {
  const response = await call(request, `/rest/api/3/issue/${encodeURIComponent(issueKey)}/remotelink`);
  if (response.status !== 200 || !Array.isArray(response.json)) {
    return { status: 'error', items: [], overCap: false, errorText: failureText(response) };
  }
  const overCap = response.json.length > REMOTE_LINK_CAP;
  const items = response.json.slice(0, REMOTE_LINK_CAP).map((raw) => {
    const object = raw.object || {};
    return { kind: 'remoteLink', source: 'S2', id: String(raw.id), title: object.title, url: object.url };
  });
  return { status: 'ok', items, overCap };
};

/** Display name of a project's lead, or null when it cannot be read. */
export const readProjectLead = async (request, projectKey) => {
  const response = await call(request, `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  if (response.status !== 200 || !response.json) return null;
  const lead = response.json.lead;
  return (lead && lead.displayName) || null;
};

/**
 * The `links` (S1) and `remoteLinks` (S2) inputs of classifyRun.
 * A root read that failed leaves S1 in error, since no link list was seen.
 */
export const toClassifierInput = ({ root, linked, remote }) => {
  let links;
  if (!root || root.status !== 'ok') {
    links = { status: 'error', overCap: false, refusedCount: 0, errorText: root && root.errorText };
  } else {
    links = { status: linked.status, overCap: linked.overCap, refusedCount: linked.refusedCount };
    if (linked.errorText) links.errorText = linked.errorText;
  }
  const remoteLinks = { status: remote.status, overCap: remote.overCap };
  if (remote.errorText) remoteLinks.errorText = remote.errorText;
  return { links, remoteLinks };
};
