import { STATE } from './classify.js';
import { verdictCounts } from './impact.js';

// The four buckets of the release view. Only `mappedByYou` carries details into the aggregate.
export const BUCKET = {
  MAPPED_BY_YOU: 'mappedByYou',
  STALE: 'stale',
  MAPPED_BY_SOMEONE_ELSE: 'mappedBySomeoneElse',
  NOT_MAPPED: 'notMapped',
};

/**
 * Bucket for one work item of a fix version.
 * @param {{kind: 'snapshot'|'expired'|'summary'|'none'}} readResult  as returned by `readFor`
 * @param {boolean} rootChanged  the root work item was updated after the snapshot was collected
 * @returns {'mappedByYou'|'stale'|'mappedBySomeoneElse'|'notMapped'}
 */
export const bucketFor = (readResult, rootChanged) => {
  const kind = readResult && readResult.kind;
  if (kind === 'snapshot') return rootChanged ? BUCKET.STALE : BUCKET.MAPPED_BY_YOU;
  if (kind === 'expired') return BUCKET.STALE;
  if (kind === 'summary') return BUCKET.MAPPED_BY_SOMEONE_ELSE;
  if (kind === 'none') return BUCKET.NOT_MAPPED;
  throw new TypeError(`Unknown read result: ${kind}`);
};

/** True when any source of the snapshot is Not checked. */
export const incomplete = (snapshot) => {
  const coverage = (snapshot && snapshot.coverage) || {};
  return Object.values(coverage).some((entry) => Boolean(entry) && entry.state === STATE.NOT_CHECKED);
};

const addCounts = (total, counts) => {
  for (const [name, value] of Object.entries(counts)) total[name] = (total[name] || 0) + value;
  return total;
};

/**
 * Aggregate a fix version. Other buckets contribute only their key and bucket.
 * @param {{key: string, readResult: object, rootChanged?: boolean}[]} entries
 * @returns {{buckets: Record<string, number>, incomplete: number, verdict: object,
 *   items: {key: string, bucket: string, incomplete?: boolean}[]}}
 */
export const aggregate = (entries) => {
  const buckets = Object.fromEntries(Object.values(BUCKET).map((bucket) => [bucket, 0]));
  const verdict = verdictCounts([]);
  const items = [];
  let incompleteCount = 0;
  for (const { key, readResult, rootChanged } of entries || []) {
    const bucket = bucketFor(readResult, Boolean(rootChanged));
    buckets[bucket] += 1;
    if (bucket !== BUCKET.MAPPED_BY_YOU) {
      items.push({ key, bucket });
      continue;
    }
    const { snapshot } = readResult;
    const isIncomplete = incomplete(snapshot);
    if (isIncomplete) incompleteCount += 1;
    addCounts(verdict, verdictCounts(snapshot.items));
    items.push({ key, bucket, incomplete: isIncomplete });
  }
  return { buckets, incomplete: incompleteCount, verdict, items };
};
