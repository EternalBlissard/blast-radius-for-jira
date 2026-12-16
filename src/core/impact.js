// Impact class of each Item, and the counts the verdict line shows.

export const CLASS = {
  AFFECTED: 'Affected',
  RELATED: 'Related',
  UPSTREAM: 'Upstream',
  HIDDEN: 'Hidden',
  IN_FLIGHT: 'In flight',
  CONTEXT: 'Context',
  UNMAPPED: 'Unmapped status',
};

// Every enum value the graph can return, with its meaning here. A value missing from these
// tables is never guessed: it classifies as Unmapped status.
// `null` marks a listed value that has no agreed meaning yet; it also classifies as Unmapped status.
const PULL_REQUEST_STATUS = {
  OPEN: CLASS.IN_FLIGHT,
  MERGED: CLASS.CONTEXT,
  DECLINED: CLASS.CONTEXT,
  DRAFT: CLASS.IN_FLIGHT,
  UNKNOWN: null,
};

// The deployment class depends on its environment, not on its state; the state only has to be known.
const DEPLOYMENT_STATES = ['CANCELLED', 'FAILED', 'IN_PROGRESS', 'PENDING', 'ROLLED_BACK', 'SUCCESSFUL', 'UNKNOWN'];

const ENVIRONMENT_TYPE = {
  PRODUCTION: 'production',
  DEVELOPMENT: 'nonProduction',
  STAGING: 'nonProduction',
  TESTING: 'nonProduction',
  UNMAPPED: null,
};

const has = (table, value) => typeof value === 'string' && Object.prototype.hasOwnProperty.call(table, value);
const norm = (text) => (typeof text === 'string' ? text.trim().toLowerCase() : '');

// A link phrase reads from the root: outward "blocks" means the root blocks the other item,
// inward "is blocked by" means the other item blocks the root.
const BLOCKS = 'blocks';
const IS_BLOCKED_BY = 'is blocked by';

const classifyWorkItem = (item) => {
  const link = item.link || {};
  const phrase = norm(link.phrase);
  if (link.direction === 'outward' && phrase === BLOCKS) return item.done ? CLASS.RELATED : CLASS.AFFECTED;
  if (link.direction === 'inward' && phrase === IS_BLOCKED_BY) return CLASS.UPSTREAM;
  return CLASS.RELATED;
};

const classifyPullRequest = (item) => {
  if (!has(PULL_REQUEST_STATUS, item.status)) return CLASS.UNMAPPED;
  return PULL_REQUEST_STATUS[item.status] || CLASS.UNMAPPED;
};

const environmentKey = (environment) => (environment && environment.id != null ? String(environment.id) : null);

const classifyDeployment = (item, latestByEnvironment) => {
  if (!DEPLOYMENT_STATES.includes(item.status)) return CLASS.UNMAPPED;
  const environment = item.environment;
  if (!environment || !has(ENVIRONMENT_TYPE, environment.type)) return CLASS.UNMAPPED;
  const kind = ENVIRONMENT_TYPE[environment.type];
  if (!kind) return CLASS.UNMAPPED;
  if (kind === 'production') return CLASS.CONTEXT;
  const key = environmentKey(environment);
  const latest = key !== null && latestByEnvironment ? latestByEnvironment[key] : undefined;
  return latest !== undefined && latest === item.id ? CLASS.IN_FLIGHT : CLASS.CONTEXT;
};

/**
 * Class of one Item.
 * @param {object} item  an Item; a deployment carries its state in `status`
 * @param {{latestByEnvironment?: Record<string, string>}} [context]  environment id -> id of its latest deployment
 * @returns {string} one of CLASS
 */
export const classifyItem = (item, context = {}) => {
  switch (item && item.kind) {
    case 'hidden':
      return CLASS.HIDDEN;
    case 'workItem':
      return classifyWorkItem(item);
    case 'pullRequest':
      return classifyPullRequest(item);
    case 'deployment':
      return classifyDeployment(item, context.latestByEnvironment);
    case 'goal':
    case 'remoteLink':
      return CLASS.CONTEXT;
    default:
      return CLASS.UNMAPPED;
  }
};

/**
 * Latest deployment per environment, from deployment nodes carrying `environment.id` and `lastUpdatedAt`.
 * @param {object[]} deployments
 * @returns {Record<string, string>} environment id -> deployment id
 */
export const latestByEnvironment = (deployments) => {
  const best = {};
  for (const deployment of deployments || []) {
    const key = deployment && environmentKey(deployment.environment);
    const time = deployment && Date.parse(deployment.lastUpdatedAt);
    if (key === null || Number.isNaN(time)) continue;
    if (!best[key] || time > best[key].time) best[key] = { id: deployment.id, time };
  }
  return Object.fromEntries(Object.entries(best).map(([key, { id }]) => [key, id]));
};

/**
 * Counts for the verdict line, by kind. Reads the `class` already set on each Item.
 * @param {object[]} items
 * @returns {{blockedWorkItems: number, openPullRequests: number, inFlightDeployments: number}}
 */
export const verdictCounts = (items) => {
  const count = (kind, cls) => (items || []).filter((item) => item.kind === kind && item.class === cls).length;
  return {
    blockedWorkItems: count('workItem', CLASS.AFFECTED),
    openPullRequests: count('pullRequest', CLASS.IN_FLIGHT),
    inFlightDeployments: count('deployment', CLASS.IN_FLIGHT),
  };
};
