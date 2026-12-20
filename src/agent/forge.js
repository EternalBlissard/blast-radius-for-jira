import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';
import { action } from './action.js';
import { describeInvocation } from './probe.js';

// Wires the real Forge clients into the Rovo action. Jira is read as the calling user only.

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

export const agentAction = (payload, context) =>
  action(payload, context, { request: jiraAsUser, kv: kvs, now: new Date().toISOString() });

// Task 3.1 probe, exposed only through the MCP server. Logs shapes and where an account id was
// found, never the id itself; returns the same description so the MCP client sees it too.
export const mcpProbe = async (payload, context) => {
  let myself = { status: 'not called' };
  try {
    myself = await jiraAsUser('/rest/api/3/myself');
  } catch (error) {
    myself = { status: `threw ${error && error.name}` };
  }
  const myselfId = myself.json && myself.json.accountId;
  const described = { ...describeInvocation(payload, context, myselfId), asUserMyselfStatus: myself.status };
  console.log(`MCP_PROBE|${JSON.stringify(described)}`);
  return described;
};
