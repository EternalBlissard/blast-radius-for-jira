import test from 'node:test';
import assert from 'node:assert/strict';
import { DEMO_ITEMS, ROOT_TITLE, createDemoData } from './demo.js';

// All Jira answers below are invented, shaped after the public REST documentation.

const CONTEXT = { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID' };

const LINK_TYPES = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '10001', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
];

// Fake Jira: records every call and answers from a small in-memory model.
const fakeJira = ({ linkTypes = LINK_TYPES, existing = [], failCreateAfter = Infinity, doneTransition = true } = {}) => {
  const calls = [];
  let next = 1;
  const request = async (path, options = {}) => {
    const method = options.method || 'GET';
    calls.push({ method, path, body: options.body });
    if (method === 'GET' && path.startsWith('/rest/api/3/search/jql?')) {
      return { status: 200, json: { issues: existing } };
    }
    if (method === 'GET' && path === '/rest/api/3/project/DEMO') {
      return {
        status: 200,
        json: { key: 'DEMO', issueTypes: [{ id: '1', name: 'Sub-task', subtask: true }, { id: '2', name: 'Task', subtask: false }] },
      };
    }
    if (method === 'GET' && path === '/rest/api/3/issueLinkType') {
      return { status: 200, json: { issueLinkTypes: linkTypes } };
    }
    if (method === 'POST' && path === '/rest/api/3/issue') {
      if (next > failCreateAfter) return { status: 400, json: { errorMessages: [], errors: { summary: 'Invented failure' } } };
      const key = `DEMO-${next}`;
      next += 1;
      return { status: 201, json: { id: String(10000 + next), key } };
    }
    if (method === 'POST' && path === '/rest/api/3/issueLink') return { status: 201, json: null };
    if (method === 'POST' && /\/remotelink$/.test(path)) return { status: 201, json: { id: 1 } };
    if (method === 'GET' && /\/transitions$/.test(path)) {
      const transitions = [{ id: '11', name: 'Start', to: { statusCategory: { key: 'indeterminate' } } }];
      if (doneTransition) transitions.push({ id: '31', name: 'Finish', to: { statusCategory: { key: 'done' } } });
      return { status: 200, json: { transitions } };
    }
    if (method === 'POST' && /\/transitions$/.test(path)) return { status: 204, json: null };
    return { status: 500, json: { errorMessages: [`Unexpected ${method} ${path}`] } };
  };
  return { request, calls };
};

const step = (c) => `${c.method} ${c.path.split('?')[0]}`;

test('invented site: creates six items, five links, one remote link and one move to Done, in order', async () => {
  const jira = fakeJira();
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'demo' }, request: jira.request });

  assert.deepEqual(result, {
    rootKey: 'DEMO-1',
    created: ['DEMO-1', 'DEMO-2', 'DEMO-3', 'DEMO-4', 'DEMO-5', 'DEMO-6'],
    notes: [],
  });
  assert.deepEqual(jira.calls.map(step), [
    'GET /rest/api/3/search/jql',
    'GET /rest/api/3/project/DEMO',
    'GET /rest/api/3/issueLinkType',
    ...Array(6).fill('POST /rest/api/3/issue'),
    ...Array(5).fill('POST /rest/api/3/issueLink'),
    'POST /rest/api/3/issue/DEMO-1/remotelink',
    'GET /rest/api/3/issue/DEMO-4/transitions',
    'POST /rest/api/3/issue/DEMO-4/transitions',
  ]);

  const creates = jira.calls.filter((c) => step(c) === 'POST /rest/api/3/issue');
  assert.deepEqual(creates.map((c) => c.body.fields.summary), [ROOT_TITLE, ...DEMO_ITEMS.map((i) => i.title)]);
  assert.ok(creates.every((c) => c.body.fields.issuetype.id === '2' && c.body.fields.project.key === 'DEMO'));

  const links = jira.calls.filter((c) => step(c) === 'POST /rest/api/3/issueLink').map((c) => [
    c.body.type.id,
    c.body.inwardIssue.key,
    c.body.outwardIssue.key,
  ]);
  assert.deepEqual(links, [
    ['10000', 'DEMO-1', 'DEMO-2'],
    ['10000', 'DEMO-1', 'DEMO-3'],
    ['10000', 'DEMO-1', 'DEMO-4'],
    ['10000', 'DEMO-5', 'DEMO-1'],
    ['10003', 'DEMO-1', 'DEMO-6'],
  ]);
  assert.deepEqual(jira.calls.at(-1).body, { transition: { id: '31' } });
});

test('invented site without a "blocks" link type: uses the first type and says so', async () => {
  const linkTypes = [
    { id: '20000', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
    { id: '20001', name: 'Relates', inward: 'relates to', outward: 'relates to' },
  ];
  const jira = fakeJira({ linkTypes });
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request: jira.request });

  assert.equal(result.rootKey, 'DEMO-1');
  assert.equal(result.created.length, 6);
  assert.equal(result.errorText, undefined);
  assert.equal(result.notes.length, 1);
  assert.match(result.notes[0], /"blocks".*"Cloners"/);
  const typeIds = jira.calls.filter((c) => step(c) === 'POST /rest/api/3/issueLink').map((c) => c.body.type.id);
  assert.deepEqual(typeIds, ['20000', '20000', '20000', '20000', '20001']);
});

test('invented site where the root already exists: returns its key and creates nothing', async () => {
  const jira = fakeJira({
    existing: [
      { key: 'DEMO-7', fields: { summary: 'Blast Radius demo: start here later' } },
      { key: 'DEMO-9', fields: { summary: ROOT_TITLE } },
    ],
  });
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request: jira.request });

  assert.equal(result.rootKey, 'DEMO-9');
  assert.deepEqual(result.created, []);
  assert.equal(result.notes.length, 1);
  assert.deepEqual(jira.calls.map((c) => c.method), ['GET']);
  assert.match(decodeURIComponent(jira.calls[0].path), /project = "DEMO"/);
});

test('invented failure on the fourth create: stops, returns the three created keys and the error', async () => {
  const jira = fakeJira({ failCreateAfter: 3 });
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request: jira.request });

  assert.equal(result.rootKey, 'DEMO-1');
  assert.deepEqual(result.created, ['DEMO-1', 'DEMO-2', 'DEMO-3']);
  assert.match(result.errorText, /HTTP 400: Invented failure/);
  assert.equal(jira.calls.filter((c) => step(c) === 'POST /rest/api/3/issue').length, 4);
  assert.equal(jira.calls.at(-1).path, '/rest/api/3/issue');
});

test('invented site without a Done transition: skips the move and says so', async () => {
  const jira = fakeJira({ doneTransition: false });
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request: jira.request });

  assert.equal(result.errorText, undefined);
  assert.equal(result.created.length, 6);
  assert.match(result.notes[0], /DEMO-4/);
  assert.ok(!jira.calls.some((c) => c.method === 'POST' && c.path.endsWith('/transitions')));
});

test('a thrown request becomes error text, not an exception', async () => {
  const request = async () => {
    throw new Error('Invented timeout');
  };
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request });
  assert.deepEqual(result.created, []);
  assert.match(result.errorText, /Invented timeout/);
});

test('no account in context or a bad project key: no call is made', async () => {
  const jira = fakeJira();
  const noUser = await createDemoData({ context: {}, payload: { projectKey: 'DEMO', accountId: 'ACCOUNT_ID' }, request: jira.request });
  assert.match(noUser.errorText, /signed-in user/);
  const badKey = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO" OR 1=1' }, request: jira.request });
  assert.match(badKey.errorText, /project key/);
  assert.equal(jira.calls.length, 0);
});
