import test from 'node:test';
import assert from 'node:assert/strict';
import { CONCURRENCY, DEMO_FAILED_TEXT, DEMO_ITEMS, DEMO_PAGE_URL, LARGER_SETS, ROOT_TITLE, createDemoData } from './demo.js';

// All Jira answers below are invented, shaped after the public REST documentation.

const CONTEXT = { accountId: 'ACCOUNT_ID', cloudId: 'CLOUD_ID' };

const LINK_TYPES = [
  { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  { id: '10001', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
  { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
];

// Fake Jira: records every call and answers from a small in-memory model.
// Every request waits a few ticks and the fake counts how many run at the same time.
// `bulkFailAt` makes the bulk create reject that zero-based element, in the documented error shape.
const fakeJira = ({
  linkTypes = LINK_TYPES,
  existing = [],
  failCreateAfter = Infinity,
  doneTransition = true,
  bulkFailAt = null,
  failLinkTo = null,
} = {}) => {
  const calls = [];
  const stats = { inFlight: 0, maxInFlight: 0 };
  let next = 1;
  const answer = async (path, options) => {
    const method = options.method || 'GET';
    calls.push({ method, path, body: options.body });
    if (method === 'POST' && path === '/rest/api/3/issue/bulk') {
      const issues = [];
      const errors = [];
      options.body.issueUpdates.forEach((update, i) => {
        if (i === bulkFailAt) {
          errors.push({
            status: 400,
            elementErrors: { errorMessages: [], errors: { summary: 'Invented bulk failure' } },
            failedElementNumber: i,
          });
          return;
        }
        issues.push({ id: String(10000 + next), key: `DEMO-${next}`, self: 'invented' });
        next += 1;
      });
      return { status: errors.length && !issues.length ? 400 : 201, json: { issues, errors } };
    }
    if (method === 'POST' && path === '/rest/api/3/issueLink' && failLinkTo && options.body.outwardIssue.key === failLinkTo) {
      return { status: 404, json: { errorMessages: ['Invented link failure'] } };
    }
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
  const request = async (path, options = {}) => {
    stats.inFlight += 1;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    try {
      for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
      return await answer(path, options);
    } finally {
      stats.inFlight -= 1;
    }
  };
  return { request, calls, stats };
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
  const logged = [];
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request: jira.request, log: (line) => logged.push(line) });

  assert.equal(result.rootKey, 'DEMO-1');
  assert.deepEqual(result.created, ['DEMO-1', 'DEMO-2', 'DEMO-3']);
  assert.equal(result.errorText, DEMO_FAILED_TEXT);
  assert.match(logged[0], /HTTP 400: Invented failure/);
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
  const logged = [];
  const result = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO' }, request, log: (line) => logged.push(line) });
  assert.deepEqual(result.created, []);
  assert.equal(result.errorText, DEMO_FAILED_TEXT);
  assert.ok(!result.errorText.includes('Invented timeout'));
  assert.match(logged[0], /Invented timeout/);
});

test('no account in context or a bad project key: no call is made', async () => {
  const jira = fakeJira();
  const noUser = await createDemoData({ context: {}, payload: { projectKey: 'DEMO', accountId: 'ACCOUNT_ID' }, request: jira.request });
  assert.match(noUser.errorText, /signed-in user/);
  const badKey = await createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO" OR 1=1' }, request: jira.request });
  assert.match(badKey.errorText, /project key/);
  assert.equal(jira.calls.length, 0);
});

const run = (jira, payload, log = () => {}) =>
  createDemoData({ context: CONTEXT, payload: { projectKey: 'DEMO', ...payload }, request: jira.request, log });
const linksOf = (calls) =>
  calls.filter((c) => step(c) === 'POST /rest/api/3/issueLink').map((c) => [c.body.type.id, c.body.inwardIssue.key, c.body.outwardIssue.key]);
const keys = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `DEMO-${from + i}`);

test('invented site: size 5 given explicitly makes the same calls as no size', async () => {
  const plain = fakeJira();
  const five = fakeJira();
  const a = await run(plain, {});
  const b = await run(five, { size: 5 });
  assert.deepEqual(b, a);
  assert.deepEqual(five.calls, plain.calls);
  assert.equal(plain.stats.maxInFlight, 1);
});

test('invented site: size 12 creates a root, 12 items in one bulk call and 12 links, no web link', async () => {
  const jira = fakeJira();
  const result = await run(jira, { size: 12 });

  assert.deepEqual(result, { rootKey: 'DEMO-1', created: keys(1, 13), notes: [] });
  assert.deepEqual(jira.calls.map(step), [
    'GET /rest/api/3/search/jql',
    'GET /rest/api/3/project/DEMO',
    'GET /rest/api/3/issueLinkType',
    'POST /rest/api/3/issue',
    'POST /rest/api/3/issue/bulk',
    ...Array(12).fill('POST /rest/api/3/issueLink'),
  ]);
  assert.equal(jira.calls[3].body.fields.summary, 'Blast Radius demo: 12 linked items');
  const titles = jira.calls[4].body.issueUpdates.map((u) => u.fields.summary);
  assert.equal(new Set(titles).size, 12);
  assert.ok(titles.every((t, i) => t.startsWith('Blast Radius demo:') && t.includes(`item ${i + 1},`)));

  const links = linksOf(jira.calls);
  const relates = links.filter(([type]) => type === '10003');
  const rootBlocks = links.filter(([type, from]) => type === '10000' && from === 'DEMO-1');
  const blocksRoot = links.filter(([type, , to]) => type === '10000' && to === 'DEMO-1');
  assert.equal(relates.length, 6);
  assert.ok(relates.every(([, from]) => from === 'DEMO-1'));
  assert.equal(rootBlocks.length, 4);
  assert.equal(blocksRoot.length, 2);
  assert.deepEqual(links.map(([, from, to]) => (from === 'DEMO-1' ? to : from)).sort(), keys(2, 13).sort());
});

test('invented site: size 40 creates 24 linked items, 24 links and 16 web links, at most 6 calls at once', async () => {
  const jira = fakeJira();
  const result = await run(jira, { size: 40 });

  assert.deepEqual(result, { rootKey: 'DEMO-1', created: keys(1, 25), notes: [] });
  assert.equal(jira.calls[3].body.fields.summary, 'Blast Radius demo: 40 linked items');
  assert.equal(jira.calls.filter((c) => step(c) === 'POST /rest/api/3/issue').length, 1);
  const bulk = jira.calls.filter((c) => step(c) === 'POST /rest/api/3/issue/bulk');
  assert.equal(bulk.length, 1);
  assert.equal(bulk[0].body.issueUpdates.length, 24);

  const links = linksOf(jira.calls);
  assert.equal(links.length, 24);
  assert.ok(links.every(([, from, to]) => from === 'DEMO-1' || to === 'DEMO-1'));
  assert.ok(links.length <= 25);
  assert.equal(links.filter(([type]) => type === '10003').length, 16);
  assert.equal(links.filter(([type, from]) => type === '10000' && from === 'DEMO-1').length, 6);
  assert.equal(links.filter(([type, , to]) => type === '10000' && to === 'DEMO-1').length, 2);

  const remote = jira.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/remotelink'));
  assert.equal(remote.length, 16);
  assert.ok(remote.every((c) => c.path === '/rest/api/3/issue/DEMO-1/remotelink'));
  assert.equal(new Set(remote.map((c) => c.body.object.url)).size, 16);
  assert.equal(new Set(remote.map((c) => c.body.object.title)).size, 16);
  assert.ok(remote.every((c) => c.body.object.url.startsWith(`${DEMO_PAGE_URL}?page=`)));
  assert.equal(LARGER_SETS[40].webLinks + links.length, 40);

  assert.equal(jira.stats.maxInFlight, CONCURRENCY);
  assert.equal(jira.calls.length, 3 + 1 + 1 + 24 + 16);
});

test('a size other than 5, 12 or 40 is refused and no request is made', async () => {
  for (const size of [0, 6, 25, '12', 'big', 41.5, {}]) {
    const jira = fakeJira();
    const result = await run(jira, { size });
    assert.match(result.errorText, /5, 12 or 40/);
    assert.deepEqual(result.created, []);
    assert.equal(jira.calls.length, 0);
  }
});

test('invented site: a second press of the same size finds its own root and creates nothing', async () => {
  for (const size of [12, 40]) {
    const jira = fakeJira({
      existing: [
        { key: 'DEMO-3', fields: { summary: `${LARGER_SETS[size].rootTitle} copy` } },
        { key: 'DEMO-8', fields: { summary: LARGER_SETS[size].rootTitle } },
      ],
    });
    const result = await run(jira, { size });
    assert.equal(result.rootKey, 'DEMO-8');
    assert.deepEqual(result.created, []);
    assert.deepEqual(jira.calls.map((c) => c.method), ['GET']);
    assert.ok(decodeURIComponent(jira.calls[0].path).includes(LARGER_SETS[size].rootTitle));
  }
});

test('invented site: roots of other sizes in the search answer do not block creating size 40', async () => {
  const jira = fakeJira({
    existing: [
      { key: 'DEMO-90', fields: { summary: LARGER_SETS[12].rootTitle } },
      { key: 'DEMO-91', fields: { summary: ROOT_TITLE } },
    ],
  });
  const result = await run(jira, { size: 40 });
  assert.equal(result.errorText, undefined);
  assert.equal(result.created.length, 25);
});

test('invented bulk answer with one failed item: stops before linking and reports the created keys', async () => {
  const jira = fakeJira({ bulkFailAt: 5 });
  const logged = [];
  const result = await run(jira, { size: 12 }, (line) => logged.push(line));
  assert.equal(result.rootKey, 'DEMO-1');
  assert.deepEqual(result.created, keys(1, 12));
  assert.equal(result.errorText, DEMO_FAILED_TEXT);
  assert.match(logged[0], /item 6.*HTTP 400: Invented bulk failure/);
  assert.equal(jira.calls.at(-1).path, '/rest/api/3/issue/bulk');
});

test('invented link failure in a size 40 run: no later chunk starts and the error is reported', async () => {
  const jira = fakeJira({ failLinkTo: 'DEMO-4' });
  const logged = [];
  const result = await run(jira, { size: 40 }, (line) => logged.push(line));
  assert.deepEqual(result.created, keys(1, 25));
  assert.equal(result.errorText, DEMO_FAILED_TEXT);
  assert.match(logged[0], /Linking DEMO-1 and DEMO-4 failed: HTTP 404: Invented link failure/);
  assert.equal(linksOf(jira.calls).length, CONCURRENCY);
  assert.ok(!jira.calls.some((c) => c.path.endsWith('/remotelink')));
});
