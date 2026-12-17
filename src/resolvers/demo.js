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

// Larger sets for checking the map at more nodes. Counts are links seen from the root.
// Issue links stay at or under LINK_CAP (25) so a run can still verify all of them; the rest of
// the 40 are web links on the root.
export const LARGER_SETS = {
  12: { rootTitle: 'Blast Radius demo: 12 linked items', relates: 6, rootBlocks: 4, blocksRoot: 2, webLinks: 0 },
  40: { rootTitle: 'Blast Radius demo: 40 linked items', relates: 16, rootBlocks: 6, blocksRoot: 2, webLinks: 16 },
};
export const SIZES = [5, 12, 40];
export const CONCURRENCY = 6;
export const BULK_LIMIT = 50;

const LINK_WORDS = { relates: 'related to the root', rootBlocks: 'blocked by the root', blocksRoot: 'blocks the root' };

/** Numbered items of a larger set, in creation order: relates, then root blocks, then blocks root. */
export const largerItems = (size) => {
  const set = LARGER_SETS[size];
  const kinds = [
    ...Array(set.relates).fill('relates'),
    ...Array(set.rootBlocks).fill('rootBlocks'),
    ...Array(set.blocksRoot).fill('blocksRoot'),
  ];
  return kinds.map((link, i) => ({ title: `Blast Radius demo: set of ${size}, item ${i + 1}, ${LINK_WORDS[link]}`, link }));
};

/** Web links on the root of a larger set: distinct titles and URLs. */
export const largerWebLinks = (size) =>
  Array.from({ length: LARGER_SETS[size].webLinks }, (_, i) => ({
    url: `${DEMO_PAGE_URL}?page=${i + 1}`,
    title: `Blast Radius demo page ${i + 1}`,
  }));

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

export const DEMO_FAILED_TEXT = 'Demo data could not be created. Try again.';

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

// The text search is fuzzy and the three root titles share a prefix, so only an exact title counts.
const findExistingRoot = async (request, projectKey, rootTitle) => {
  const jql = `project = "${projectKey}" AND summary ~ "\\"${rootTitle}\\""`;
  const path = `/rest/api/3/search/jql?jql=${encodeURIComponent(jql)}&fields=summary&maxResults=50`;
  const response = await call(request, path);
  if (!ok(response)) return { errorText: failureText('Search for an existing demo root', response) };
  const issues = (response.json && response.json.issues) || [];
  const match = issues.find((i) => i.fields && i.fields.summary === rootTitle);
  return { key: match && match.key };
};

// Jira's create-link call reads `inwardIssue` as the item the outward phrase starts from:
// { inwardIssue: A, outwardIssue: B } with "blocks" reads "A blocks B".
const linkBody = (type, fromKey, toKey) => ({
  type: { id: type.id },
  inwardIssue: { key: fromKey },
  outwardIssue: { key: toKey },
});

const bulkFailureText = (response, expected) => {
  const errors = (response.json && Array.isArray(response.json.errors) && response.json.errors) || [];
  const first = errors.find(Boolean);
  if (first) {
    const element = first.elementErrors || {};
    const status = typeof first.status === 'number' ? first.status : response.status;
    const where = typeof first.failedElementNumber === 'number' ? ` (item ${first.failedElementNumber + 1})` : '';
    return `Creating the demo items failed${where}: ${describe(status, element)}`;
  }
  if (!ok(response)) return failureText('Creating the demo items', response);
  const got = (response.json && Array.isArray(response.json.issues) && response.json.issues.length) || 0;
  return `Creating the demo items failed: Jira returned ${got} of ${expected} items`;
};

// Runs `work` over `list` at most `size` at a time, chunk after chunk. Returns the first error text
// in list order, or undefined; no later chunk starts after a failure.
const inChunks = async (list, size, work) => {
  for (let i = 0; i < list.length; i += size) {
    const results = await Promise.all(list.slice(i, i + size).map(work));
    const failed = results.find(Boolean);
    if (failed) return failed;
  }
  return undefined;
};

const buildLargerSet = async ({ request, projectKey, issueType, size, rootKey, created, relates, blocks }) => {
  const items = largerItems(size);
  const made = [];
  for (let i = 0; i < items.length; i += BULK_LIMIT) {
    const slice = items.slice(i, i + BULK_LIMIT);
    const response = await call(request, '/rest/api/3/issue/bulk', 'POST', {
      issueUpdates: slice.map((item) => ({
        fields: { project: { key: projectKey }, summary: item.title, issuetype: { id: issueType.id } },
      })),
    });
    const issues = (response.json && Array.isArray(response.json.issues) && response.json.issues) || [];
    const keys = issues.map((issue) => issue && issue.key).filter(Boolean);
    created.push(...keys);
    const errors = (response.json && Array.isArray(response.json.errors) && response.json.errors) || [];
    if (!ok(response) || errors.length > 0 || keys.length !== slice.length) {
      return bulkFailureText(response, slice.length);
    }
    slice.forEach((item, j) => made.push({ ...item, key: keys[j] }));
  }

  const linkError = await inChunks(made, CONCURRENCY, async (item) => {
    const type = item.link === 'relates' ? relates.type : blocks.type;
    const body = item.link === 'blocksRoot' ? linkBody(type, item.key, rootKey) : linkBody(type, rootKey, item.key);
    const response = await call(request, '/rest/api/3/issueLink', 'POST', body);
    return ok(response) ? undefined : failureText(`Linking ${rootKey} and ${item.key}`, response);
  });
  if (linkError) return linkError;

  const path = `/rest/api/3/issue/${encodeURIComponent(rootKey)}/remotelink`;
  return inChunks(largerWebLinks(size), CONCURRENCY, async (object) => {
    const response = await call(request, path, 'POST', { object });
    return ok(response) ? undefined : failureText(`Adding a remote link to ${rootKey}`, response);
  });
};

/**
 * Create the demo set in one project as the calling user.
 * The account id is read from the resolver context only; the payload carries the project key and
 * the set size (5 when missing, or 12 or 40).
 * Stops at the first failed call and returns what was created so far with one fixed sentence;
 * the raw failure text is logged and never returned.
 * @returns {Promise<{rootKey: string|null, created: string[], notes: string[], errorText?: string}>}
 */
export const createDemoData = async ({ context, payload, request, log = console.error }) => {
  const created = [];
  const notes = [];
  let rootKey = null;
  const fail = (errorText) => ({ rootKey, created, notes, errorText });
  // A failed Jira call: its raw text goes to the Forge log, the page gets the app's own sentence.
  const stop = (rawText) => {
    log(`demo data failed: ${rawText}`);
    return fail(DEMO_FAILED_TEXT);
  };

  if (!context || !context.accountId) return fail('No signed-in user in context');
  const projectKey = payload && typeof payload.projectKey === 'string' ? payload.projectKey.trim().toUpperCase() : '';
  if (!PROJECT_KEY.test(projectKey)) return fail('Pick a project key, for example DEMO');
  const size = payload.size === undefined || payload.size === null ? 5 : payload.size;
  if (!SIZES.includes(size)) return fail('Pick a size of 5, 12 or 40 linked items');
  const rootTitle = size === 5 ? ROOT_TITLE : LARGER_SETS[size].rootTitle;

  const existing = await findExistingRoot(request, projectKey, rootTitle);
  if (existing.errorText) return stop(existing.errorText);
  if (existing.key) {
    rootKey = existing.key;
    notes.push(`Demo data already exists in ${projectKey}; nothing was created. Open ${existing.key}.`);
    return { rootKey, created, notes };
  }

  const project = await call(request, `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
  if (!ok(project)) return stop(failureText(`Reading project ${projectKey}`, project));
  const issueType = pickIssueType((project.json && project.json.issueTypes) || []);
  if (!issueType) return fail(`Project ${projectKey} has no issue type for new work items`);

  const typesResponse = await call(request, '/rest/api/3/issueLinkType');
  if (!ok(typesResponse)) return stop(failureText('Reading link types', typesResponse));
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

  const root = await createItem(rootTitle);
  if (root.errorText) return stop(root.errorText);
  rootKey = root.key;

  if (size !== 5) {
    const errorText = await buildLargerSet({ request, projectKey, issueType, size, rootKey, created, relates, blocks });
    return errorText ? stop(errorText) : { rootKey, created, notes };
  }

  const others = [];
  for (const item of DEMO_ITEMS) {
    const made = await createItem(item.title);
    if (made.errorText) return stop(made.errorText);
    others.push({ ...item, key: made.key });
  }

  for (const item of others) {
    const type = item.link === 'relates' ? relates.type : blocks.type;
    const body = item.link === 'blocksRoot' ? linkBody(type, item.key, rootKey) : linkBody(type, rootKey, item.key);
    const response = await call(request, '/rest/api/3/issueLink', 'POST', body);
    if (!ok(response)) return stop(failureText(`Linking ${rootKey} and ${item.key}`, response));
  }

  const remote = await call(request, `/rest/api/3/issue/${encodeURIComponent(rootKey)}/remotelink`, 'POST', {
    object: { url: DEMO_PAGE_URL, title: 'Blast Radius demo page' },
  });
  if (!ok(remote)) return stop(failureText(`Adding a remote link to ${rootKey}`, remote));

  for (const item of others.filter((i) => i.done)) {
    const path = `/rest/api/3/issue/${encodeURIComponent(item.key)}/transitions`;
    const list = await call(request, path);
    if (!ok(list)) return stop(failureText(`Reading transitions of ${item.key}`, list));
    const transition = pickDoneTransition((list.json && list.json.transitions) || []);
    if (!transition) {
      notes.push(`No transition to a Done status from ${item.key}; it was left open.`);
      continue;
    }
    const moved = await call(request, path, 'POST', { transition: { id: transition.id } });
    if (!ok(moved)) return stop(failureText(`Moving ${item.key} to Done`, moved));
  }

  return { rootKey, created, notes };
};
