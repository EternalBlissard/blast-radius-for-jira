import { readRoot } from '../jira/read.js';
import { isRootChanged, readFor } from '../store/snapshots.js';
import { failureMessage, REFUSED_MESSAGE } from '../core/text.js';
import { buildAnswer } from './answer.js';

// The Rovo action. Read-only: one Jira read as the caller, then the caller's own snapshot.
// It never calls the graph and never writes. `request` (Jira REST as the user) and `kv` (app
// storage) are passed in by src/agent/forge.js, so tests replace both.

const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/**
 * Which work item the question is about: the `issueKey` input when given, else the open one.
 * Identity comes from the platform context only, never from an input.
 */
export const requestOf = (payload) => {
  const context = (payload && payload.context) || {};
  const jira = context.jira || {};
  return {
    accountId: text(context.accountId),
    issueRef: text(payload && payload.issueKey) || text(jira.issueKey) || text(jira.issueId),
  };
};

const failed = () => ({ kind: 'failed', message: failureMessage().text });

/**
 * @param {object} payload  Rovo action payload: inputs plus `context`
 * @param {object} _context  Forge invocation context (unused: the account id is read from the payload)
 * @param {{request: Function, kv: object, now: string|number|Date}} deps
 */
export const action = async (payload, _context, { request, kv, now }) => {
  const { accountId, issueRef } = requestOf(payload);
  if (!accountId || !issueRef) return failed();
  // The browse check runs before storage is read, so a refused caller learns nothing about any map.
  const root = await readRoot(request, issueRef);
  if (root.status === 'refused') return { kind: 'refused', message: REFUSED_MESSAGE };
  if (root.status !== 'ok' || !root.issue || !root.issue.id) return failed();
  const found = await readFor(kv, { issueId: root.issue.id, accountId, now });
  const rootChanged = found.kind === 'snapshot' && isRootChanged(found.snapshot, root.issue.updated);
  return buildAnswer(found, { issueKey: root.issue.key || issueRef, rootChanged });
};
