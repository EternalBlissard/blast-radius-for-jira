import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute } from '@forge/api';
import { kvs } from '@forge/kvs';
import { callerOf, prepare, readView } from '../service/views.js';
import { mapImpactLine, prepareLine, readViewLine } from '../service/logLines.js';
import { mapImpact } from '../service/mapImpact.js';
import { readSettings } from '../store/settings.js';
import { defineAdminResolvers } from './admin.js';
import { createDemoData } from './demo.js';
import { defineReleaseResolvers } from './release.js';

const resolver = new Resolver();

// The map page in src-ui sends its results here; they go to the Forge logs in chunks.
const logResult = (name, value) => {
  const text = JSON.stringify(value);
  const size = 3000;
  const parts = Math.ceil(text.length / size) || 1;
  for (let i = 0; i < parts; i += 1) {
    console.log(`PROBE|${name}|${i + 1}/${parts}|${text.slice(i * size, (i + 1) * size)}`);
  }
};

resolver.define('report', ({ payload }) => {
  logResult(payload.name, payload.value);
  return true;
});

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
// Each call writes one `BR|` log line built in src/service/logLines.js. Logging never changes the
// result and never throws.
const logged = (buildLine, context, result) => {
  try {
    console.log(buildLine({ issueKey: callerOf(context).issueKey, result }));
  } catch (error) {
    // A log line is never worth a failed call.
  }
  return result;
};

// Coverage Doctor settings from app storage; the defaults apply until an admin stores any.
const storedSettings = () => readSettings(kvs);

resolver.define('prepare', async ({ context }) =>
  logged(prepareLine, context, await prepare({ context, request: jiraAsUser, readSettings: storedSettings })),
);
resolver.define('readView', async ({ context }) =>
  logged(readViewLine, context, await readView({ context, request: jiraAsUser, kv: kvs, now: new Date().toISOString() })),
);
// Only `payload.graph` is passed on, and it is cleaned inside mapImpact before use.
resolver.define('mapImpact', async ({ context, payload }) =>
  logged(
    mapImpactLine,
    context,
    await mapImpact({
      context,
      graph: payload && payload.graph,
      request: jiraAsUser,
      kv: kvs,
      now: new Date().toISOString(),
      readSettings: storedSettings,
    }),
  ),
);

// Coverage Doctor: getSettings and saveSettings. Both refuse any module but the admin page.
defineAdminResolvers(resolver, { request: jiraAsUser, kv: kvs });

// Release view: releaseVersions, releaseView, releasePrepare and releaseMapImpact. All refuse any
// module but the project page.
defineReleaseResolvers(resolver, { request: jiraAsUser, kv: kvs, readSettings: storedSettings });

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
  return createDemoData({ context, payload: { projectKey: payload && payload.projectKey, size: payload && payload.size }, request: jiraWriteAsUser });
});

export const handler = resolver.getDefinitions();
