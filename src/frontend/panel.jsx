import React, { useState } from 'react';
import ForgeReconciler, { Button, ButtonGroup, CodeBlock, Stack, Text, useProductContext } from '@forge/react';
import { invoke, requestTeamworkGraph } from '@forge/bridge';

// PROBE PANEL. Throwaway: one button per day-1 probe, raw answer shown below.

// Same query the resolver uses, so P1a (backend) and P1b (bridge) are comparable.
const bridgeQuery = (field) => `
  query BlastRadius_Bridge_${field}($id: ID!) {
    ${field}(id: $id, first: 25) {
      edges { node { __typename } }
      pageInfo { hasNextPage endCursor }
    }
  }`;

const BRIDGE_FIELDS = [
  'jiraWorkItemLinkedExternalPullRequests',
  'jiraWorkItemLinkedExternalDeployments',
  'jiraWorkItemGoals',
  'jiraWorkItemLinkedExternalDesigns',
  'jiraWorkItemDevelopmentArtifacts',
];

const App = () => {
  const context = useProductContext();
  const [label, setLabel] = useState('nothing run yet');
  const [result, setResult] = useState('');

  // Run a probe and show whatever comes back, including thrown errors.
  const run = async (name, fn) => {
    setLabel(`${name}: running`);
    setResult('');
    try {
      const value = await fn();
      setResult(JSON.stringify(value, null, 2));
      // Copy the result into the Forge logs so it does not have to be pasted by hand.
      await invoke('report', { name, value });
      setLabel(`${name}: returned and logged`);
    } catch (error) {
      const value = { threw: true, message: String(error && error.message) };
      setResult(JSON.stringify(value, null, 2));
      await invoke('report', { name, value }).catch(() => {});
      setLabel(`${name}: threw (logged)`);
    }
  };

  // P1b: the same graph query through the frontend bridge, as the signed-in user.
  const bridgeProbe = async () => {
    const issueId = context.extension.issue.id;
    const id = `ari:cloud:jira:${context.cloudId}:issue/${issueId}`;
    const echo = await requestTeamworkGraph('query BlastRadius_BridgeEcho { echo }');
    // Each field three times, to compare with the resolver's "repeat" probe.
    const fields = {};
    for (const field of BRIDGE_FIELDS) {
      fields[field] = [];
      for (let i = 0; i < 3; i += 1) {
        const r = await requestTeamworkGraph(bridgeQuery(field), { id });
        fields[field].push({
          errors: r.errors ? r.errors.map((e) => String(e.message).slice(0, 80)) : null,
          edges: r.data && r.data[field] ? r.data[field].edges.length : r.data ? r.data[field] : r.data,
        });
      }
    }
    return { ari: id, echo, fields };
  };

  // P4 (data half): ask for real pull request and deployment fields, plus the catch-all development artifacts.
  const dataProbe = async () => {
    const id = `ari:cloud:jira:${context.cloudId}:issue/${context.extension.issue.id}`;
    const pullRequests = await requestTeamworkGraph(
      `query BlastRadius_DataPullRequests($id: ID!) {
        jiraWorkItemLinkedExternalPullRequests(id: $id, first: 25) {
          edges { node { __typename ... on ExternalPullRequest { id title status url displayId lastUpdatedAt } } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { id }
    );
    const deployments = await requestTeamworkGraph(
      `query BlastRadius_DataDeployments($id: ID!) {
        jiraWorkItemLinkedExternalDeployments(id: $id, first: 25) {
          edges { node { __typename ... on ExternalDeployment { id displayName state url lastUpdatedAt } } }
        }
      }`,
      { id }
    );
    const devArtifacts = await requestTeamworkGraph(
      `query BlastRadius_DataDevArtifacts($id: ID!) {
        jiraWorkItemDevelopmentArtifacts(id: $id, first: 25) {
          edges { node { __typename ... on ExternalPullRequest { id title status url } } }
        }
      }`,
      { id }
    );
    return { ari: id, pullRequests, deployments, devArtifacts };
  };

  // P4 (rate-limit shape) on the bridge path: `count` echo calls at once, tally the answers.
  const bridgeBurst = async (count, curated) => {
    const started = Date.now();
    // Echo may not count against graph limits, so the curated variant sends a real work item query.
    const id = `ari:cloud:jira:${context.cloudId}:issue/${context.extension.issue.id}`;
    const call = curated
      ? () => requestTeamworkGraph(bridgeQuery('jiraWorkItemLinkedExternalPullRequests'), { id })
      : () => requestTeamworkGraph('query BlastRadius_BridgeLimitProbe { echo }');
    const results = await Promise.all(
      Array.from({ length: count }, () =>
        call().then(
          (r) => ({ key: r.errors ? `errors:${String(r.errors[0].message).slice(0, 120)}` : 'ok', raw: r }),
          (e) => ({ key: `threw:${String(e && e.message).slice(0, 120)}`, raw: null })
        )
      )
    );
    const tally = {};
    const samples = {};
    for (const r of results) {
      tally[r.key] = (tally[r.key] || 0) + 1;
      if (!samples[r.key]) samples[r.key] = r.raw;
    }
    return { count, totalMs: Date.now() - started, tally, samples };
  };

  return (
    <Stack space="space.200">
      <Text>Day-1 probes. Results go into PROBES.md.</Text>
      <ButtonGroup>
        <Button onClick={() => run('P1a resolver graph', () => invoke('p1a'))}>P1a resolver</Button>
        <Button onClick={() => run('P1b bridge graph', bridgeProbe)} isDisabled={!context}>P1b bridge</Button>
        <Button onClick={() => run('Repeat resolver x3', () => invoke('repeat'))}>Repeat x3</Button>
        <Button onClick={() => run('Introspect', () => invoke('introspect'))}>Introspect</Button>
        <Button onClick={() => run('P7 links', () => invoke('p7'))}>P7 links</Button>
        <Button onClick={() => run('P4 data', dataProbe)} isDisabled={!context}>P4 data</Button>
        <Button onClick={() => run('P3 seed storage', () => invoke('seed'))}>P3 seed storage</Button>
        <Button onClick={() => run('P4 bridge burst 150', () => bridgeBurst(150, false))}>P4 bridge burst</Button>
        <Button onClick={() => run('P4 curated burst 150', () => bridgeBurst(150, true))}>P4 curated burst</Button>
      </ButtonGroup>
      <Text>{label}</Text>
      {result ? <CodeBlock language="json" text={result} /> : null}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
