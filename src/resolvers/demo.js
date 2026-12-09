// Builds a small demo set of work items so a fresh site has something to map.
// `request` is `(path, { method, body }) => Promise<{ status, json }>`, Jira REST as the calling
// user; the resolver file wraps the real Forge client, tests pass a fake.

export const ROOT_TITLE = 'Blast Radius demo: start here';
export const DEMO_PAGE_URL = 'https://www.atlassian.com/software/jira';

// The five items around the root. `link` names the link and its direction seen from the root.
export const DEMO_ITEMS = [
  { title: 'Blast Radius demo: blocked by the root (1)', link: 'rootBlocks' },
  { title: 'Blast Radius demo: blocked by the root (2)', link: 'rootBlocks' },
  { title: 'Blast Radius demo: blocked by the root, done', link: 'rootBlocks', done: true },
  { title: 'Blast Radius demo: blocks the root', link: 'blocksRoot' },
  { title: 'Blast Radius demo: related to the root', link: 'relates' },
];

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,254}$/;

const describe = (status, json) => {
  const messages = json && Array.isArray(json.errorMessages) ? json.errorMessages.filter(Boolean) : [];
  const fieldErrors = json && json.errors && typeof json.errors === 'object' ? Object.values(json.errors) : [];
  const first = messages[0] || fieldErrors[0];
  return first ? `HTTP ${status}: ${first}` : `HTTP ${status}`;
};

// A thrown request (network, timeout) becomes a response with no status.
const call = async (request, path, method = 'GET', body) => {
  try {
    const response = await request(path, body === undefined ? { method } : { method, body });
    return { status: response && response.status, json: response && response.json };
  } catch (error) {
    return { status: null, json: null, errorText: String((error && error.message) || error) };
  }
};

const ok = (response) => typeof response.status === 'number' && response.status >= 200 && response.status < 300;
const failureText = (what, response) => `${what} failed: ${response.errorText || describe(response.status, response.json)}`;

const sameName = (a, b) => typeof a === 'string' && a.trim().toLowerCase() === b;

/** Pick the link type whose outward name is `outward`, else the first one, with a note. */
export const pickLinkType = (types, outward) => {
  const found = types.find((t) => sameName(t.outward, outward));
  if (found) return { type: found };
  const first = types[0];
  return first
    ? { type: first, note: `No link type named "${outward}" on this site; used "${first.name}" instead.` }
    : { type: null };
};

/** First transition that ends in a Done-category status, or undefined. */
export const pickDoneTransition = (transitions) =>
  transitions.find((t) => t && t.to && t.to.statusCategory && t.to.statusCategory.key === 'done');

/** Standard (not sub-task) issue type for new items; prefers one named Task. */
export const pickIssueType = (issueTypes) => {
  const standard = issueTypes.filter((t) => !t.subtask);
  return standard.find((t) => sameName(t.name, 'task')) || standard[0];
};

const findExistingRoot = async (request, projectKey) => {
  const jql = `project = "${projectKey}" AND summary ~ "\\"${ROOT_TITLE}\\""`;
  const path = `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary&maxResults=50`;
  const response = await call(request, path);
  if (!ok(response)) return { errorText: failureText('Search for an existing demo root', response) };
  const issues = (response.json && response.json.issues) || [];
  const match = issues.find((i) => i.fields && i.fields.summary === ROOT_TITLE);
  return { key: match && match.key };
};

// Jira's create-link call reads `inwardIssue` as the item the outward phrase starts from:
// { inwardIssue: A, outwardIssue: B } with "blocks" reads "A blocks B".
const linkBody = (type, fromKey, toKey) => ({
  type: { id: type.id },
  inwardIssue: { key: fromKey },
  outwardIssue: { key: toKey },
});

/**
 * Create the demo set in one project as the calling user.
 * The account id is read from the resolver context only; the payload carries just the project key.
 * Stops at the first failed call and returns what was created so far with the error text.
 * @returns {Promise<{rootKey: string|null, created: string[], notes: string[], errorText?: string}>}
 */
export const createDemoData = async ({ context, payload, request }) => {
  const created = [];
  const notes = [];
  let rootKey = null;
  const fail = (errorText) => ({ rootKey, created, notes, errorText });

  if (!context || !context.accountId) return fail('No signed-in user in context');
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (!PROJECT_KEY.test(projectKey)) return fail('Pick a project key, for example DEMO');

  const existing = await findExistingRoot(request, projectKey);
  if (existing.errorText) return fail(existing.errorText);
  if (existing.key) {
    rootKey = existing.key;
    notes.push(`Demo data already exists in ${projectKey}; nothing was created. Open ${existing.key}.`);
    return { rootKey, created, notes };
  }

  const project = await call(request, `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  if (!ok(project)) return fail(failureText(`Reading project ${projectKey}`, project));
  const issueType = pickIssueType((project.json && project.json.issueTypes) || []);
  if (!issueType) return fail(`Project ${projectKey} has no issue type for new work items`);

  const typesResponse = await call(request, '/rest/api/3/issueLinkType');
  if (!ok(typesResponse)) return fail(failureText('Reading link types', typesResponse));
  const types = (typesResponse.json && typesResponse.json.issueLinkTypes) || [];
  const blocks = pickLinkType(types, 'blocks');
  if (!blocks.type) return fail('This site has no issue link types');
  if (blocks.note) notes.push(blocks.note);
  const relates = pickLinkType(types, 'relates to');
  if (relates.note) notes.push(relates.note);

  const createItem = async (summary) => {
    const response = await call(request, '/rest/api/3/issue', 'POST', {
      fields: { project: { key: projectKey }, summary, issuetype: { id: issueType.id } },
    });
    if (!ok(response) || !response.json || !response.json.key) {
      return { errorText: failureText(`Creating "${summary}"`, response) };
    }
    created.push(response.json.key);
    return { key: response.json.key };
  };

  const root = await createItem(ROOT_TITLE);
  if (root.errorText) return fail(root.errorText);
  rootKey = root.key;

  const others = [];
  for (const item of DEMO_ITEMS) {
    const made = await createItem(item.title);
    if (made.errorText) return fail(made.errorText);
    others.push({ ...item, key: made.key });
  }

  for (const item of others) {
    const type = item.link === 'relates' ? relates.type : blocks.type;
    const body = item.link === 'blocksRoot' ? linkBody(type, item.key, rootKey) : linkBody(type, rootKey, item.key);
    const response = await call(request, '/rest/api/3/issueLink', 'POST', body);
    if (!ok(response)) return fail(failureText(`Linking ${rootKey} and ${item.key}`, response));
  }

  const remote = await call(request, `/rest/api/3/issue/${encodeURIComponent(rootKey)}/remotelink`, 'POST', {
    object: { url: DEMO_PAGE_URL, title: 'Blast Radius demo page' },
  });
  if (!ok(remote)) return fail(failureText(`Adding a remote link to ${rootKey}`, remote));

  for (const item of others.filter((i) => i.done)) {
    const path = `/rest/api/3/issue/${encodeURIComponent(item.key)}/transitions`;
    const list = await call(request, path);
    if (!ok(list)) return fail(failureText(`Reading transitions of ${item.key}`, list));
    const transition = pickDoneTransition((list.json && list.json.transitions) || []);
    if (!transition) {
      notes.push(`No transition to a Done status from ${item.key}; it was left open.`);
      continue;
    }
    const moved = await call(request, path, 'POST', { transition: { id: transition.id } });
    if (!ok(moved)) return fail(failureText(`Moving ${item.key} to Done`, moved));
  }

  return { rootKey, created, notes };
};
