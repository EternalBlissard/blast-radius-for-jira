import api from '@forge/api';
import { kvs } from '@forge/kvs';

// PROBE CODE for P2 (Rovo action) and P3 (workflow validator). Throwaway.

// Write a probe result to the Forge logs in chunks, readable with `forge logs`.
const logResult = (name, value) => {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (e) {
    text = JSON.stringify({ unserialisable: String(e && e.message) });
  }
  const size = 3000;
  const parts = Math.ceil(text.length / size) || 1;
  for (let i = 0; i < parts; i += 1) {
    console.log(`PROBE|${name}|${i + 1}/${parts}|${text.slice(i * size, (i + 1) * size)}`);
  }
};

// Run an async step and capture either its value or its error text.
const attempt = async (fn) => {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error: String(error && error.message), name: error && error.name };
  }
};

// One graph call as the user; returns status, error messages and whether data came back.
const graphOnce = async (query, variables) => {
  const response = await api.asUser().requestTeamworkGraph(query, variables);
  const body = await response.json();
  return {
    status: response.status,
    errors: body.errors ? body.errors.map((e) => String(e.message).slice(0, 100)) : null,
    data: body.data,
  };
};

// P2a + P2b: called by the Rovo agent.
// Records exactly what the platform passes in, then tries the graph and storage.
export const probeAction = async (payload, context) => {
  const out = {
    payloadKeys: payload ? Object.keys(payload) : null,
    payload,
    contextArg: context === undefined ? 'undefined' : context,
  };
  out.echo = await attempt(() => graphOnce('query BlastRadius_ActionEcho { echo }'));
  // Three tries, because the resolver path was intermittent in probe P1a.
  out.goals = [];
  const cloudId = payload && payload.context && payload.context.cloudId;
  const issueId = payload && payload.context && payload.context.jira && payload.context.jira.issueId;
  out.derived = { cloudId: cloudId || null, issueId: issueId || null };
  if (cloudId && issueId) {
    const id = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
    for (let i = 0; i < 3; i += 1) {
      out.goals.push(
        await attempt(() =>
          graphOnce(
            `query BlastRadius_ActionGoals($id: ID!) { jiraWorkItemGoals(id: $id, first: 25) { edges { node { __typename } } } }`,
            { id }
          )
        )
      );
    }
  }
  out.storageRead = await attempt(() => kvs.get('probe-marker'));
  logResult('P2 rovo action', out);
  // The agent shows this text to the user, so the probe is visible in chat as well.
  return {
    message: 'Blast Radius probe action ran.',
    sawAccountId: Boolean(payload && payload.context && payload.context.accountId) || Boolean(context && context.accountId),
    echoOk: out.echo.ok && !out.echo.value.errors,
    storageMarker: out.storageRead.ok ? out.storageRead.value || null : out.storageRead.error,
  };
};

// P3: workflow validator. Reads the marker from Forge storage and always allows the transition.
export const probeValidator = async (event, context) => {
  const out = { event, contextArg: context === undefined ? 'undefined' : context };
  const started = Date.now();
  out.storageRead = await attempt(() => kvs.get('probe-marker'));
  out.storageMs = Date.now() - started;
  logResult('P3 validator', out);
  return { result: true };
};
