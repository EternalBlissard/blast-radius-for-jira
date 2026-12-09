import { readRoot } from '../jira/read.js';
import { isRootChanged, readFor } from '../store/snapshots.js';

// Read-side calls of the panel. Nothing here imports the Forge client: the resolver file passes in
// `request` (Jira REST as the calling user) and `kv` (app storage), so tests replace both.

/** Settings used until the Coverage Doctor page stores real ones: graph sources on, no canaries. */
export const DEFAULT_SETTINGS = { graph: 'on', canaries: {} };
export const readDefaultSettings = async () => DEFAULT_SETTINGS;

/**
 * Who is calling and which work item is open. Both come from the resolver context, which the
 * platform fills in. The payload is never consulted: a browser can put anything in it.
 */
export const callerOf = (context) => {
  const issue = (context && context.extension && context.extension.issue) || {};
  return { accountId: context && context.accountId, issueId: issue.id, issueKey: issue.key };
};

/**
 * Graph mode for this run.
 * 'absent': this installation has no graph scopes, so the browser must not call the graph.
 * 'off': an admin switched graph sources off. 'on': collect sources S3 to S5 in the browser.
 */
export const graphMode = (settings, graphAvailable) => {
  if (!graphAvailable) return 'absent';
  return settings && settings.graph === 'off' ? 'off' : 'on';
};

/**
 * First call of a run. Tells the browser whether to collect graph sources and which canary items
 * it may re-read. Canaries stay empty until the settings store exists.
 */
export const prepare = async ({ context, readSettings = readDefaultSettings, graphAvailable = true }) => {
  const { accountId } = callerOf(context);
  if (!accountId) return { ok: false, reason: 'noAccount' };
  const settings = await readSettings();
  return { ok: true, graph: graphMode(settings, graphAvailable), canaries: {}, notBrowsable: [] };
};

/**
 * What the caller may see for the open work item, without collecting anything.
 * Order matters: the browse check on the root item runs before storage is touched, so a user who
 * cannot open the item learns nothing, not even that a map exists.
 * @returns {Promise<{state: 'refused'|'failed'|'none'|'summary'|'expired'|'snapshot', ...}>}
 */
export const readView = async ({ context, request, kv, now }) => {
  const { accountId, issueKey } = callerOf(context);
  if (!accountId || !issueKey) return { state: 'failed', errorText: 'No signed-in user or no work item in context' };
  const root = await readRoot(request, issueKey);
  if (root.status === 'refused') return { state: 'refused' };
  if (root.status !== 'ok') return { state: 'failed', errorText: root.errorText };
  const found = await readFor(kv, { issueId: root.issue.id, accountId, now });
  if (found.kind === 'snapshot') {
    return {
      state: 'snapshot',
      snapshot: found.snapshot,
      rootChanged: isRootChanged(found.snapshot, root.issue.updated),
    };
  }
  if (found.kind === 'expired') return { state: 'expired', collectedAt: found.collectedAt };
  if (found.kind === 'summary') return { state: 'summary', collectedAt: found.collectedAt };
  return { state: 'none' };
};
