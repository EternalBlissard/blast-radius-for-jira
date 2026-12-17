import { canBrowseIssue, readRoot } from '../jira/read.js';
import { canariesFor } from '../store/settings.js';
import { isRootChanged, readFor } from '../store/snapshots.js';

// Read-side calls of the panel. Nothing here imports the Forge client: the resolver file passes in
// `request` (Jira REST as the calling user) and `kv` (app storage), so tests replace both.

/** Settings used when the caller passes no reader: graph sources on, no canaries. */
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
 * Canary items of the settings that the calling user may re-read in the graph. Each canary is
 * browse-checked through Jira as the user on every call: nothing is cached, and a canary the user
 * cannot open is reported by source id only. With no cloud id in the context there is no way to
 * name an item to the graph, so no canary is offered.
 * @returns {Promise<{S3?: string, S4?: string, S5?: string, notBrowsable: string[]}>}
 */
export const callerCanaries = async ({ context, request, settings }) => {
  const cloudId = context && context.cloudId;
  if (typeof cloudId !== 'string' || !cloudId || !request) return { notBrowsable: [] };
  return canariesFor(settings, (canary) => canBrowseIssue(request, canary.issueId), cloudId);
};

/**
 * First call of a run. Tells the browser whether to collect graph sources and which canary items
 * it may re-read. `canaryKeys` holds the key of each canary the caller can browse, for the panel's
 * wording; the key of a canary the caller cannot browse is never returned.
 * @returns {Promise<{ok: false, reason: string} | {ok: true, graph: 'on'|'off'|'absent',
 *   canaries: Record<string, string>, canaryKeys: Record<string, string>, notBrowsable: string[]}>}
 */
export const prepare = async ({ context, request, readSettings = readDefaultSettings, graphAvailable = true }) => {
  const { accountId } = callerOf(context);
  if (!accountId) return { ok: false, reason: 'noAccount' };
  const settings = await readSettings();
  const graph = graphMode(settings, graphAvailable);
  if (graph !== 'on') return { ok: true, graph, canaries: {}, canaryKeys: {}, notBrowsable: [] };
  const { notBrowsable, ...canaries } = await callerCanaries({ context, request, settings });
  const canaryKeys = {};
  for (const id of Object.keys(canaries)) canaryKeys[id] = settings.canaries[id].issueKey;
  return { ok: true, graph, canaries, canaryKeys, notBrowsable };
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
