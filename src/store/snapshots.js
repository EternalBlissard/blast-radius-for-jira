// Snapshot store. A full snapshot is keyed by issue and account, so only its collector reads it.
// The shared summary holds the collection time and nothing else.
// `kv` is injected: `{ get(key), set(key, value) }`, sync or async.

export const MAX_BYTES = 200000;
export const TITLE_MAX = 200;
export const DETAIL_TTL_MS = 24 * 60 * 60 * 1000;

const ITEM_FIELDS = ['kind', 'source', 'id', 'key', 'title', 'url', 'status', 'done', 'environment', 'class'];
const HIDDEN_DROPS = ['key', 'title', 'url'];
const LINK_FIELDS = ['type', 'direction', 'phrase'];
const CONTEXT_CLASS = 'Context';

const safeAccount = (accountId) => String(accountId).replace(/:/g, '_');

export const snapshotKey = (issueId, accountId) => `snap:${issueId}:${safeAccount(accountId)}`;
export const summaryKey = (issueId) => `sum:${issueId}`;

const pick = (source, fields) => {
  const out = {};
  for (const field of fields) {
    if (source[field] !== undefined) out[field] = source[field];
  }
  return out;
};

const trimItem = (item) => {
  const out = pick(item, ITEM_FIELDS);
  if (out.kind === 'hidden') {
    for (const field of HIDDEN_DROPS) delete out[field];
  }
  if (typeof out.title === 'string' && out.title.length > TITLE_MAX) out.title = out.title.slice(0, TITLE_MAX);
  if (out.kind === 'workItem' && item.link && typeof item.link === 'object') out.link = pick(item.link, LINK_FIELDS);
  return out;
};

const trimSnapshot = (snapshot) => ({
  version: snapshot.version,
  issueId: snapshot.issueId,
  issueKey: snapshot.issueKey,
  accountId: snapshot.accountId,
  collectedAt: snapshot.collectedAt,
  rootUpdatedAt: snapshot.rootUpdatedAt,
  coverage: snapshot.coverage,
  items: (snapshot.items || []).map(trimItem),
});

const byteSize = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

const isIssueId = (issueId) => /^\d+$/.test(String(issueId));

/**
 * Store one snapshot for its collector and overwrite the shared summary.
 * Items are cut to the contract fields. When the JSON is too large, Context items are dropped;
 * if it is still too large, nothing is written.
 * @returns {Promise<{ok: true, snapshot: object} | {ok: false, reason: 'tooLarge'|'badIssueId'}>}
 */
export const saveSnapshot = async (kv, snapshot) => {
  if (!isIssueId(snapshot.issueId)) return { ok: false, reason: 'badIssueId' };
  let stored = trimSnapshot(snapshot);
  if (byteSize(stored) > MAX_BYTES) {
    stored = { ...stored, items: stored.items.filter((item) => item.class !== CONTEXT_CLASS) };
    if (byteSize(stored) > MAX_BYTES) return { ok: false, reason: 'tooLarge' };
  }
  await kv.set(snapshotKey(stored.issueId, stored.accountId), stored);
  await kv.set(summaryKey(stored.issueId), { issueId: stored.issueId, collectedAt: stored.collectedAt });
  return { ok: true, snapshot: stored };
};

const toMs = (time) => new Date(time).getTime();

/**
 * Read what this caller may see for one work item.
 * The caller must already have checked, with a Jira call as this user, that the user can browse
 * the root work item. This function does not check it.
 * @param {{issueId: string, accountId: string, now: Date|string|number}} request
 * @returns {Promise<{kind: 'snapshot', snapshot: object} | {kind: 'expired', collectedAt: string}
 *   | {kind: 'summary', collectedAt: string} | {kind: 'none'}>}
 */
export const readFor = async (kv, { issueId, accountId, now }) => {
  const own = await kv.get(snapshotKey(issueId, accountId));
  if (own && own.accountId === accountId) {
    const age = toMs(now) - toMs(own.collectedAt);
    if (age < DETAIL_TTL_MS) return { kind: 'snapshot', snapshot: own };
    return { kind: 'expired', collectedAt: own.collectedAt };
  }
  const summary = await kv.get(summaryKey(issueId));
  if (summary && summary.collectedAt) return { kind: 'summary', collectedAt: summary.collectedAt };
  return { kind: 'none' };
};

/** True when the root work item was updated after the snapshot was collected. */
export const isRootChanged = (snapshot, rootUpdatedAt) => {
  if (!snapshot || !rootUpdatedAt) return false;
  const updated = toMs(rootUpdatedAt);
  const collected = toMs(snapshot.collectedAt);
  if (Number.isNaN(updated) || Number.isNaN(collected)) return false;
  return updated > collected;
};
