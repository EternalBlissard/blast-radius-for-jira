import test from 'node:test';
import assert from 'node:assert/strict';
import { GRAPH_SOURCES } from '../core/sources.js';
import { buildQuery, issueAri } from './query.js';

test('work item ARI has the graph format', () => {
  assert.equal(issueAri('CLOUD_ID', 66402), 'ari:cloud:jira:CLOUD_ID:issue/66402');
});

test('every graph query follows the operation name rule and pages', () => {
  for (const { id, field } of GRAPH_SOURCES) {
    const built = buildQuery(id);
    assert.equal(built.field, field);
    assert.match(built.query, new RegExp(`^query BlastRadius_${id}Page\\(\\$id: ID!, \\$after: String\\)`));
    assert.ok(built.query.includes(`${field}(id: $id, first: 25, after: $after)`));
    assert.ok(built.query.includes('pageInfo { hasNextPage endCursor }'));
    assert.ok(built.query.includes('__typename'));
  }
});

test('each query selects the known fields inside a type fragment', () => {
  assert.ok(buildQuery('S3').query.includes('... on ExternalPullRequest { id title status url displayId lastUpdatedAt }'));
  assert.ok(buildQuery('S4').query.includes('... on ExternalDeployment { id displayName state url lastUpdatedAt }'));
  assert.ok(buildQuery('S5').query.includes('... on AtlassianGoal { id name key url }'));
  assert.ok(!buildQuery('S4').query.includes('environment'));
});

test('a source outside the graph is refused', () => {
  assert.throws(() => buildQuery('S1'));
});
