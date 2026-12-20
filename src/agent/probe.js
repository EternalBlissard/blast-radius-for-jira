// Task 3.1 probe: what does an invocation carry when it arrives through the MCP server?
// Pure: describes the shape of the payload and context without leaking identifiers.
// Account ids and other strings are reduced to "string(len)"; only key names and types are kept.

const MAX_DEPTH = 4;

const shapeOf = (value, depth = 0) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return depth >= MAX_DEPTH ? `array(${value.length})` : value.slice(0, 3).map((v) => shapeOf(v, depth + 1));
  if (typeof value === 'object') {
    if (depth >= MAX_DEPTH) return `object(${Object.keys(value).length})`;
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = shapeOf(value[key], depth + 1);
    return out;
  }
  if (typeof value === 'string') return `string(${value.length})`;
  return typeof value;
};

const idOf = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/**
 * Where an account id could be, and whether the candidates agree. Never returns an id.
 * @param {object} payload  first handler argument
 * @param {object} context  second handler argument
 * @param {string} [myselfId]  account id Jira reported for asUser() /myself, when that call worked
 */
export const describeInvocation = (payload, context, myselfId) => {
  const candidates = {
    'payload.context.accountId': idOf(payload && payload.context && payload.context.accountId),
    'context.principal.accountId': idOf(context && context.principal && context.principal.accountId),
    'context.accountId': idOf(context && context.accountId),
    'asUser /myself accountId': idOf(myselfId),
  };
  const present = Object.keys(candidates).filter((k) => candidates[k]);
  const distinct = new Set(present.map((k) => candidates[k]));
  return {
    payload: shapeOf(payload),
    context: shapeOf(context),
    accountIdFoundAt: present,
    accountIdsAgree: present.length > 0 ? distinct.size === 1 : null,
  };
};
