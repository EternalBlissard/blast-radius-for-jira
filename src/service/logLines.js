import { SOURCES } from '../core/sources.js';

// One log line per resolver call, for reading in the Forge logs why a source ended as it did.
// Only codes, counts, item keys and platform error text go in. Account ids, names, emails, cloud
// ids and item titles or summaries never do: every field is picked by name, nothing is copied whole.

const PREFIX = 'BR|';
const ERROR_TEXT_MAX = 300;

const cut = (text) => (typeof text === 'string' ? text.slice(0, ERROR_TEXT_MAX) : undefined);
const keyOrUndefined = (value) => (typeof value === 'string' ? value : undefined);

const line = (name, fields) => `${PREFIX}${name}|${JSON.stringify(fields)}`;

const coverageOf = (coverage) => {
  const out = {};
  for (const { id } of SOURCES) {
    const source = coverage && coverage[id];
    if (!source || typeof source !== 'object') continue;
    const entry = { state: source.state, reason: source.reason };
    if (Number.isInteger(source.nullNodes)) entry.nullNodes = source.nullNodes;
    if (Number.isInteger(source.canaryLinks)) entry.canaryLinks = source.canaryLinks;
    if (typeof source.errorText === 'string') entry.errorText = cut(source.errorText);
    out[id] = entry;
  }
  return out;
};

/**
 * Log line after mapImpact.
 * @param {{issueKey?: string, result: object}} input  result as mapImpact returned it
 * @returns {string}
 */
export const mapImpactLine = ({ issueKey, result }) => {
  const value = result || {};
  const ok = value.state === 'snapshot';
  const fields = { issueKey: keyOrUndefined(issueKey), ok };
  if (!ok) {
    fields.reason = value.reason || value.state;
    if (typeof value.errorText === 'string') fields.errorText = cut(value.errorText);
    return line('mapImpact', fields);
  }
  const snapshot = value.snapshot || {};
  const items = Array.isArray(snapshot.items) ? snapshot.items : [];
  fields.related = items.length;
  fields.hidden = items.filter((item) => item && item.kind === 'hidden').length;
  fields.coverage = coverageOf(snapshot.coverage);
  return line('mapImpact', fields);
};

/**
 * Log line after readView.
 * @param {{issueKey?: string, result: object}} input  result as readView returned it
 * @returns {string}
 */
export const readViewLine = ({ issueKey, result }) => {
  const value = result || {};
  const fields = { issueKey: keyOrUndefined(issueKey), state: value.state };
  if (value.state === 'failed' && typeof value.errorText === 'string') fields.errorText = cut(value.errorText);
  return line('readView', fields);
};

/**
 * Log line after prepare.
 * @param {{issueKey?: string, result: object}} input  result as prepare returned it
 * @returns {string}
 */
export const prepareLine = ({ issueKey, result }) => {
  const value = result || {};
  const fields = { issueKey: keyOrUndefined(issueKey), ok: value.ok === true, graphMode: value.graph };
  if (value.ok !== true) fields.reason = value.reason;
  return line('prepare', fields);
};
