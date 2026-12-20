import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeInvocation } from './probe.js';

test('describeInvocation keeps key names and types, never values', () => {
  const out = describeInvocation(
    { issueKey: 'PAY-3', context: { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID' } },
    { principal: { accountId: 'ACCOUNT_ID' }, installContext: 'ari:cloud:jira::site/CLOUD_ID' },
    'ACCOUNT_ID',
  );
  assert.deepEqual(out.payload, { context: { accountId: 'string(10)', cloudId: 'string(8)' }, issueKey: 'string(5)' });
  assert.deepEqual(out.accountIdFoundAt, ['payload.context.accountId', 'context.principal.accountId', 'asUser /myself accountId']);
  assert.equal(out.accountIdsAgree, true);
  assert.ok(!JSON.stringify(out).includes('ACCOUNT_ID'));
});

test('describeInvocation reports disagreement and absence', () => {
  assert.equal(describeInvocation({ context: { accountId: 'a' } }, { principal: { accountId: 'b' } }).accountIdsAgree, false);
  const none = describeInvocation(undefined, {});
  assert.deepEqual(none.accountIdFoundAt, []);
  assert.equal(none.accountIdsAgree, null);
  assert.equal(none.payload, 'undefined');
});
