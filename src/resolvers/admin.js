import { GRAPH_SOURCES } from '../core/sources.js';
import { expiredElsewhere, mappedByOtherElsewhere, nextStep, sourceLabel } from '../core/text.js';
import { canBrowseIssue, readRoot } from '../jira/read.js';
import { readSettings, writeSettings } from '../store/settings.js';
import { readFor } from '../store/snapshots.js';

// Coverage Doctor: the admin page reads and writes the settings record here.
// Nothing in this file imports the Forge client: `request` is Jira REST as the calling user and
// `kv` is app storage, both passed in, so tests replace them.
// Settings feed every run's canary proof, so both calls answer on the admin page only.

export const ADMIN_PAGE = 'jira:adminPage';

export const ADMIN_ONLY_TEXT = 'Coverage Doctor settings can be read and changed from the admin page only.';
export const NOT_BROWSABLE_TEXT = 'The check item for this source is not available to you. Ask a Jira admin';
export const NO_CANARY_TEXT = 'No canary set.';
export const NOT_MAPPED_TEXT = 'You have not mapped this item yet. Open it and press Map impact.';

const KEY_PATTERN = /^[A-Z][A-Z0-9_]*-[1-9][0-9]*$/;

/** True only when the platform says the call comes from a Jira admin page module. */
export const isAdminPage = (context) =>
  Boolean(context && context.extension && context.extension.type === ADMIN_PAGE);

const refuse = () => ({ ok: false, reason: 'adminPageOnly', text: ADMIN_ONLY_TEXT });

// The scope an org admin would grant for one graph source: the one that is not the Jira issue scope.
const sourceScope = (source) => source.scopes.find((scope) => scope !== 'read:graph:issue:jira');

const resultOf = async ({ kv, source, canary, accountId, now }) => {
  const found = await readFor(kv, { issueId: canary.issueId, accountId, now });
  if (found.kind === 'expired') return { text: expiredElsewhere(found.collectedAt) };
  if (found.kind === 'summary') return { text: mappedByOtherElsewhere(found.collectedAt) };
  if (found.kind !== 'snapshot') return { text: NOT_MAPPED_TEXT };
  const entry = found.snapshot.coverage && found.snapshot.coverage[source.id];
  if (!entry) return { text: NOT_MAPPED_TEXT };
  const result = {
    state: entry.state,
    text: sourceLabel(source.id, entry, { canaryKey: canary.issueKey }),
    collectedAt: found.snapshot.collectedAt,
  };
  const step = nextStep(source.id, entry, { scope: sourceScope(source) });
  if (step) result.step = step.text;
  return result;
};

/**
 * One row per graph source as the calling admin may see it. A canary this admin cannot open is
 * shown without its key. The result is this admin's own stored map of the canary item, read under
 * the same rules as the panel: own snapshot only, details only while it is fresh.
 */
const rowsFor = async ({ settings, request, kv, accountId, now }) => {
  const rows = [];
  const browsable = new Map();
  for (const source of GRAPH_SOURCES) {
    const canary = settings.canaries[source.id];
    const row = { id: source.id, name: source.name, canaryKey: null, hidden: false };
    if (!canary) {
      rows.push({ ...row, result: { text: NO_CANARY_TEXT } });
      continue;
    }
    if (!browsable.has(canary.issueId)) browsable.set(canary.issueId, await canBrowseIssue(request, canary.issueId));
    if (!browsable.get(canary.issueId)) {
      rows.push({ ...row, hidden: true, result: { text: NOT_BROWSABLE_TEXT } });
      continue;
    }
    const result = await resultOf({ kv, source, canary, accountId, now });
    rows.push({ ...row, canaryKey: canary.issueKey, result });
  }
  return rows;
};

/**
 * Settings for the Coverage Doctor page.
 * @returns {Promise<{ok: false, reason: string, text: string} | {ok: true, graph: 'on'|'off', sources: object[]}>}
 */
export const getSettings = async ({ context, request, kv, now }) => {
  if (!isAdminPage(context)) return refuse();
  const accountId = context.accountId;
  const settings = await readSettings(kv);
  const sources = await rowsFor({ settings, request, kv, accountId, now });
  return { ok: true, graph: settings.graph, sources };
};

const normaliseKey = (value) => (typeof value === 'string' ? value.trim().toUpperCase() : null);

// Read one key as the admin. Only a key the admin can open is accepted; its numeric id is taken
// from Jira, never from the browser.
const resolveCanary = async (request, key) => {
  if (!KEY_PATTERN.test(key)) return { ok: false, reason: 'badKey' };
  const root = await readRoot(request, key);
  if (root.status === 'refused') return { ok: false, reason: 'notReadable' };
  if (root.status !== 'ok' || !root.issue || !/^\d+$/.test(String(root.issue.id))) {
    return { ok: false, reason: 'readFailed' };
  }
  return { ok: true, canary: { issueId: String(root.issue.id), issueKey: root.issue.key } };
};

const SAVE_REASONS = {
  badKey: (key) => `${key} is not a work item key.`,
  notReadable: (key) => `You cannot open ${key}, or it does not exist.`,
  readFailed: (key) => `${key} could not be read. Try again.`,
};

/**
 * Store the graph switch and canaries. Per source in `payload.canaries`: a key sets the canary,
 * an empty string clears it, a missing entry keeps what is stored. Every new key is read as the
 * admin first; if any of them cannot be read, nothing is stored.
 * @param {{graph?: 'on'|'off', canaries?: Record<string, string>}} payload
 * @returns {Promise<{ok: false, reason: string, text: string, errors?: Record<string, string>}
 *   | {ok: true, graph: 'on'|'off', sources: object[]}>}
 */
export const saveSettings = async ({ context, payload, request, kv, now }) => {
  if (!isAdminPage(context)) return refuse();
  const input = payload && typeof payload === 'object' ? payload : {};
  const asked = input.canaries && typeof input.canaries === 'object' ? input.canaries : {};
  const stored = await readSettings(kv);
  const next = { graph: stored.graph, canaries: { ...stored.canaries } };
  if (input.graph === 'on' || input.graph === 'off') next.graph = input.graph;

  const errors = {};
  for (const source of GRAPH_SOURCES) {
    if (!Object.prototype.hasOwnProperty.call(asked, source.id)) continue;
    const key = normaliseKey(asked[source.id]);
    if (key === null) continue;
    if (key === '') {
      delete next.canaries[source.id];
      continue;
    }
    const resolved = await resolveCanary(request, key);
    if (resolved.ok) next.canaries[source.id] = resolved.canary;
    else errors[source.id] = SAVE_REASONS[resolved.reason](key);
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, reason: 'badCanary', text: 'Nothing was saved.', errors };
  }
  const written = await writeSettings(kv, next);
  const sources = await rowsFor({ settings: written, request, kv, accountId: context.accountId, now });
  return { ok: true, graph: written.graph, sources };
};

/**
 * Register the admin calls on a Forge resolver.
 * @param {{define: Function}} resolver
 * @param {{request: Function, kv: object, now?: () => string}} deps
 */
export const defineAdminResolvers = (resolver, { request, kv, now = () => new Date().toISOString() }) => {
  // Only `context` and the settings fields of the payload are used; identity comes from the context.
  resolver.define('getSettings', ({ context }) => getSettings({ context, request, kv, now: now() }));
  resolver.define('saveSettings', ({ context, payload }) =>
    saveSettings({
      context,
      payload: payload ? { graph: payload.graph, canaries: payload.canaries } : {},
      request,
      kv,
      now: now(),
    }),
  );
};
