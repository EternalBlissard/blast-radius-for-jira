import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';
import { action } from './action.js';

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
