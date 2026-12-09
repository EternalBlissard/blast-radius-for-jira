import cytoscape from 'cytoscape';
import { invoke, requestTeamworkGraph, view } from '@forge/bridge';

// PROBE P6: does Cytoscape.js load and draw inside a Forge Custom UI iframe under the default CSP?
const status = document.getElementById('status');
const say = (text) => {
  status.textContent = text;
};

const main = async () => {
  const result = { step: 'start' };
  try {
    const cy = cytoscape({
      container: document.getElementById('cy'),
      elements: [
        { data: { id: 'root', label: 'PAY-3' } },
        { data: { id: 'a', label: 'PAY-1' } },
        { data: { id: 'b', label: 'PAY-2' } },
        { data: { id: 'pr', label: 'PR #12' } },
        { data: { source: 'root', target: 'a' } },
        { data: { source: 'root', target: 'b' } },
        { data: { source: 'root', target: 'pr' } },
      ],
      style: [
        { selector: 'node', style: { label: 'data(label)', 'background-color': '#0c66e4', color: '#172b4d', 'font-size': 12 } },
        { selector: 'edge', style: { width: 2, 'line-color': '#8590a2' } },
      ],
      layout: { name: 'concentric' },
    });
    result.step = 'drawn';
    result.nodes = cy.nodes().length;
    result.edges = cy.edges().length;
    // A PNG export proves the canvas really rendered and is readable.
    result.pngBytes = cy.png({ output: 'base64' }).length;
    const canvas = document.querySelector('#cy canvas');
    result.canvas = canvas ? { width: canvas.width, height: canvas.height } : null;
  } catch (error) {
    result.error = String(error && error.message);
  }
  try {
    const context = await view.getContext();
    result.contextKeys = Object.keys(context);
    result.issueKey = context.extension && context.extension.issue && context.extension.issue.key;
  } catch (error) {
    result.contextError = String(error && error.message);
  }
  say(JSON.stringify(result));
  try {
    await invoke('report', { name: 'P6 cytoscape custom ui', value: result });
    say(`logged: ${JSON.stringify(result)}`);
  } catch (error) {
    say(`not logged (${String(error && error.message)}): ${JSON.stringify(result)}`);
  }
  await bridgeGraphProbe();
};

// Send a result to the Forge logs through the resolver and show it under the map.
const report = async (name, value) => {
  try {
    await invoke('report', { name, value });
    say(`${status.textContent}\n${name} logged: ${JSON.stringify(value).slice(0, 600)}`);
  } catch (error) {
    say(`${status.textContent}\n${name} NOT logged (${String(error && error.message)})`);
  }
};

// Graph errors arrive with HTTP 200, so keep the errors array beside the data.
const graph = async (query, variables) => {
  try {
    const r = await requestTeamworkGraph(query, variables);
    return { data: r.data, errors: r.errors ? r.errors.map((e) => String(e.message).slice(0, 200)) : null };
  } catch (error) {
    return { thrown: String(error && error.message) };
  }
};

// TASK 1.1 (B1): one Teamwork Graph call through the bridge from inside this Custom UI iframe.
// Until now the bridge was only proven from the UI Kit panel.
const bridgeGraphProbe = async () => {
  const value = { step: 'start' };
  try {
    const context = await view.getContext();
    const issue = context.extension.issue;
    value.issueKey = issue.key;
    const id = `ari:cloud:jira:${context.cloudId}:issue/${issue.id}`;
    const r = await graph(
      `query BlastRadius_CustomUiPullRequests($id: ID!) {
        jiraWorkItemLinkedExternalPullRequests(id: $id, first: 25) {
          edges { node { __typename ... on ExternalPullRequest { id title status url displayId lastUpdatedAt } } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { id }
    );
    value.errors = r.errors || null;
    value.thrown = r.thrown || null;
    const field = r.data && r.data.jiraWorkItemLinkedExternalPullRequests;
    value.pullRequestCount = field ? field.edges.length : null;
    value.pullRequests = field ? field.edges.map((e) => ({ displayId: e.node.displayId, status: e.node.status, title: e.node.title })) : null;
    // Task 1.3 pages with an `after` cursor of type String. Confirm the graph accepts that argument.
    const paged = await graph(
      `query BlastRadius_CustomUiPaged($id: ID!, $after: String) {
        jiraWorkItemLinkedExternalPullRequests(id: $id, first: 25, after: $after) {
          edges { node { __typename } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { id, after: null }
    );
    const pagedField = paged.data && paged.data.jiraWorkItemLinkedExternalPullRequests;
    value.afterArgument = {
      errors: paged.errors || paged.thrown || null,
      edges: pagedField ? pagedField.edges.length : null,
      pageInfo: pagedField ? pagedField.pageInfo : null,
    };
    value.step = 'done';
  } catch (error) {
    value.error = String(error && error.message);
  }
  await report('B1 bridge graph custom ui', value);
};

// TASK 1.2 (B8): list the values the status fields can take, by introspection.
// Introspection needs a Company_Operation name like every other graph operation.
const TYPE_REF = 'kind name ofType { kind name ofType { kind name ofType { kind name } } }';
const namedType = (ref) => {
  let t = ref;
  while (t && t.ofType) t = t.ofType;
  return t ? { kind: t.kind, name: t.name } : null;
};
const describeType = async (name) => {
  const r = await graph(
    `query BlastRadius_Type${name} {
      __type(name: "${name}") { kind name enumValues { name } fields { name type { ${TYPE_REF} } } }
    }`
  );
  return { errors: r.errors || r.thrown || null, type: r.data ? r.data.__type : null };
};
const introspectStatuses = async () => {
  const value = {};
  const wanted = { ExternalPullRequest: ['status'], ExternalDeployment: ['state', 'environment'] };
  for (const [typeName, fieldNames] of Object.entries(wanted)) {
    const parent = await describeType(typeName);
    if (!parent.type) {
      value[typeName] = { errors: parent.errors };
      continue;
    }
    for (const fieldName of fieldNames) {
      const field = (parent.type.fields || []).find((f) => f.name === fieldName);
      const target = field ? namedType(field.type) : null;
      const entry = { fieldType: target };
      if (target && target.name && target.kind !== 'SCALAR') {
        const detail = await describeType(target.name);
        entry.errors = detail.errors;
        entry.enumValues = detail.type && detail.type.enumValues ? detail.type.enumValues.map((v) => v.name) : null;
        entry.fields = detail.type && detail.type.fields
          ? detail.type.fields.map((f) => ({ name: f.name, type: namedType(f.type) }))
          : null;
        // One level deeper for object fields that are enums themselves (for example an environment type).
        for (const sub of entry.fields || []) {
          if (sub.type && sub.type.kind === 'ENUM') {
            const subDetail = await describeType(sub.type.name);
            sub.enumValues = subDetail.type && subDetail.type.enumValues ? subDetail.type.enumValues.map((v) => v.name) : null;
          }
        }
      }
      value[`${typeName}.${fieldName}`] = entry;
    }
  }
  await report('B8 status values', value);
};
document.getElementById('introspect').addEventListener('click', () => {
  introspectStatuses();
});

// Record CSP violations too: they are the failure this probe is looking for.
document.addEventListener('securitypolicyviolation', (e) => {
  invoke('report', { name: 'P6 csp violation', value: { directive: e.violatedDirective, blocked: e.blockedURI } }).catch(() => {});
});

main();
