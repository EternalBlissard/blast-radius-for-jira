import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { prepare, readView } from '../service/views.js';
import { mapImpact } from '../service/mapImpact.js';
import { createDemoData } from './demo.js';

// PROBE CODE. Throwaway: answers the day-1 questions in PROBES.md.
// Every probe returns the raw platform answer so nothing is interpreted away.

const resolver = new Resolver();

// Admin page placeholder from the template. Kept so the admin module still renders.
resolver.define('getText', () => 'Blast Radius admin page (Coverage Doctor goes here).');

// The three curated Teamwork Graph fields the design depends on (sources S3 to S5).
const CURATED = {
  pullRequests: 'jiraWorkItemLinkedExternalPullRequests',
  deployments: 'jiraWorkItemLinkedExternalDeployments',
  goals: 'jiraWorkItemGoals',
};

// Curated queries are fields on the root Query type and take an ARI as `id`.
// We select only __typename because the node field lists are not documented.
// The graph rejects any operation not named `[company]_[operation]` (found by probe P1).
const curatedQuery = (field) => `
  query BlastRadius_${field}($id: ID!) {
    ${field}(id: $id, first: 25) {
      edges { node { __typename } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

// The work item ARI format is not stated in the docs. This is the standard Jira issue ARI.
const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

// Run one graph call as the signed-in user and capture everything we can observe.
const graphAsUser = async (query, variables) => {
  const started = Date.now();
  try {
    const response = await api.asUser().requestTeamworkGraph(query, variables);
    const text = await response.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch (e) {
      body = { unparsed: text.slice(0, 2000) };
    }
    return { ok: response.ok, status: response.status, ms: Date.now() - started, body };
  } catch (error) {
    return { threw: true, ms: Date.now() - started, message: String(error && error.message), name: error && error.name };
  }
};

// P1a: does the graph answer from a resolver using api.asUser()?
resolver.define('p1a', async ({ context }) => {
  const cloudId = context.cloudId;
  const issue = context.extension && context.extension.issue;
  const id = issueAri(cloudId, issue.id);
  const out = { accountId: context.accountId, cloudId, issueKey: issue.key, ari: id };
  out.echo = await graphAsUser('query BlastRadius_Echo { echo }');
  for (const [name, field] of Object.entries(CURATED)) {
    out[name] = await graphAsUser(curatedQuery(field), { id });
  }
  return out;
});

// Schema discovery: which root fields exist, and what does a pull request node look like?
resolver.define('introspect', async () => {
  const rootFields = await graphAsUser(`
    query BlastRadius_RootFields { __schema { queryType { fields { name args { name type { kind name ofType { kind name } } } } } } }`);
  const nodeTypes = {};
  for (const typeName of ['ExternalPullRequest', 'ExternalDeployment', 'AtlassianGoal']) {
    nodeTypes[typeName] = await graphAsUser(
      `query BlastRadius_Type${typeName} { __type(name: "${typeName}") { name fields { name type { kind name ofType { kind name } } } } }`
    );
  }
  // Shrink the root field list to `name(arg: Type, ...)` strings so it fits in the logs.
  const typeName = (t) => (t ? t.name || `${typeName(t.ofType)}${t.kind === 'NON_NULL' ? '!' : ''}` : '?');
  try {
    const fields = rootFields.body.data.__schema.queryType.fields;
    rootFields.body = { compact: fields.map((f) => `${f.name}(${f.args.map((a) => `${a.name}: ${typeName(a.type)}`).join(', ')})`) };
  } catch (e) {
    // Leave the raw body in place: the error itself is the finding.
  }
  return { rootFields, nodeTypes };
});

// P7: does issuelinks name a linked work item, and what does reading each linked item return?
resolver.define('p7', async ({ context }) => {
  const issue = context.extension.issue;
  const root = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}?fields=issuelinks,summary`);
  const rootBody = await root.json();
  const links = (rootBody.fields && rootBody.fields.issuelinks) || [];
  const linked = [];
  for (const link of links.slice(0, 25)) {
    const other = link.outwardIssue || link.inwardIssue;
    if (!other) {
      linked.push({ linkId: link.id, note: 'link has no outwardIssue or inwardIssue object' });
      continue;
    }
    const read = await api.asUser().requestJira(route`/rest/api/3/issue/${other.key}?fields=summary,status,project`);
    linked.push({
      key: other.key,
      direction: link.outwardIssue ? 'outward' : 'inward',
      type: link.type,
      summaryInLinkList: other.fields ? other.fields.summary : null,
      readStatus: read.status,
    });
  }
  const remote = await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/remotelink`);
  return {
    rootStatus: root.status,
    linkCount: links.length,
    linked,
    remoteLinkStatus: remote.status,
    remoteLinks: remote.ok ? await remote.json() : null,
  };
});

// P4 (second half): fire many graph calls quickly and record what a limited response looks like.
// Sends `count` echo calls in parallel batches. Echo is the cheapest documented query.
resolver.define('p4burst', async ({ payload }) => {
  const count = Math.min((payload && payload.count) || 150, 200);
  const started = Date.now();
  const results = await Promise.all(
    Array.from({ length: count }, () => graphAsUser('query BlastRadius_LimitProbe { echo }'))
  );
  const tally = {};
  const samples = {};
  for (const r of results) {
    const key = r.threw ? `threw:${r.name}` : `http:${r.status}:${r.body && r.body.errors ? 'errors' : 'ok'}`;
    tally[key] = (tally[key] || 0) + 1;
    if (!samples[key]) samples[key] = r;
  }
  return { count, totalMs: Date.now() - started, tally, samples };
});

// Write a probe result to the Forge logs in chunks, so it can be read with `forge logs`.
const logResult = (name, value) => {
  const text = JSON.stringify(value);
  const size = 3000;
  const parts = Math.ceil(text.length / size) || 1;
  for (let i = 0; i < parts; i += 1) {
    console.log(`PROBE|${name}|${i + 1}/${parts}|${text.slice(i * size, (i + 1) * size)}`);
  }
};

// The panel sends every probe result here (including bridge results the backend never sees).
resolver.define('report', ({ payload }) => {
  logResult(payload.name, payload.value);
  return true;
});

// Consistency check: run each curated query three times from the resolver.
// Probe P1a saw "User is not permitted to query this organization" on some fields but not others.
resolver.define('repeat', async ({ context }) => {
  const id = issueAri(context.cloudId, context.extension.issue.id);
  const fields = { ...CURATED, designs: 'jiraWorkItemLinkedExternalDesigns', devArtifacts: 'jiraWorkItemDevelopmentArtifacts' };
  const out = {};
  for (const [name, field] of Object.entries(fields)) {
    out[name] = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await graphAsUser(curatedQuery(field), { id });
      const errors = r.body && r.body.errors ? r.body.errors.map((e) => e.message.slice(0, 80)) : null;
      const data = r.body && r.body.data ? r.body.data[field] : undefined;
      out[name].push({ status: r.status, ms: r.ms, errors, edges: data ? data.edges.length : data });
    }
  }
  return out;
});

// P3 setup: write a marker to Forge storage, then read it back. The validator and the Rovo action read it later.
resolver.define('seed', async ({ context }) => {
  const marker = { writtenAt: new Date().toISOString(), by: context.accountId };
  await kvs.set('probe-marker', marker);
  return { wrote: marker, readBack: await kvs.get('probe-marker') };
});

// ---- App resolvers (not probe code) ----

// Jira REST as the calling user, in the shape the adapters in src/jira expect.
// The paths are built inside src/jira with every user-supplied part URL-encoded.
const jiraAsUser = async (path) => {
  const response = await api.asUser().requestJira(assumeTrustedRoute(path), { headers: { Accept: 'application/json' } });
  let json = null;
  try {
    json = await response.json();
  } catch (error) {
    json = null;
  }
  return { status: response.status, json };
};

// Only `context` is passed on. The payload is ignored on purpose: identity and the open work item
// must come from the platform, never from what the browser sends.
resolver.define('prepare', ({ context }) => prepare({ context }));
resolver.define('readView', ({ context }) => readView({ context, request: jiraAsUser, kv: kvs, now: new Date().toISOString() }));
// Only `payload.graph` is passed on, and it is cleaned inside mapImpact before use.
resolver.define('mapImpact', ({ context, payload }) => mapImpact({ context, graph: payload && payload.graph, request: jiraAsUser, kv: kvs, now: new Date().toISOString() }));

// Jira REST as the calling user with a method and a JSON body, for the demo data writes.
// Needs scope write:jira-work, which the manifest does not declare yet (task 1.12).
const jiraWriteAsUser = async (path, { method = 'GET', body } = {}) => {
  const options = { method, headers: { Accept: 'application/json' } };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await api.asUser().requestJira(assumeTrustedRoute(path), options);
  let json = null;
  try {
    json = await response.json();
  } catch (error) {
    json = null;
  }
  return { status: response.status, json };
};

// Demo data is offered on the admin page only. The panels share this resolver function, so a call
// from any other module is refused here. Jira still applies the caller's own create permission.
resolver.define('createDemoData', ({ context, payload }) => {
  if (!context || !context.extension || context.extension.type !== 'jira:adminPage') {
    return { rootKey: null, created: [], notes: [], errorText: 'Demo data can be created from the admin page only' };
  }
  return createDemoData({ context, payload: { projectKey: payload && payload.projectKey }, request: jiraWriteAsUser });
});

export const handler = resolver.getDefinitions();
