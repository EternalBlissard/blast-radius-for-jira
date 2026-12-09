import { GRAPH_SOURCES, PAGE_SIZE } from '../core/sources.js';

// Node fields per graph source. Object fields (provider, environment) are left out:
// they need sub-selections whose shape is not known yet.
const FRAGMENTS = {
  S3: '... on ExternalPullRequest { id title status url displayId lastUpdatedAt }',
  S4: '... on ExternalDeployment { id displayName state url lastUpdatedAt }',
  S5: '... on AtlassianGoal { id name key url }',
};

/** Graph id of a Jira work item, from the numeric issue id. */
export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

/**
 * One page of the graph query for a source. The graph only accepts operations named BlastRadius_<Operation>.
 * @param {'S3'|'S4'|'S5'} sourceId
 * @returns {{query: string, field: string}}
 */
export const buildQuery = (sourceId) => {
  const source = GRAPH_SOURCES.find((s) => s.id === sourceId);
  if (!source) throw new Error(`Not a graph source: ${sourceId}`);
  const { field } = source;
  const query = [
    `query BlastRadius_${sourceId}Page($id: ID!, $after: String) {`,
    `  ${field}(id: $id, first: ${PAGE_SIZE}, after: $after) {`,
    `    edges { node { __typename ${FRAGMENTS[sourceId]} } }`,
    '    pageInfo { hasNextPage endCursor }',
    '  }',
    '}',
  ].join('\n');
  return { query, field };
};
