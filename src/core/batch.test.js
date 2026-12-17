import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BATCH_CAP,
  BUDGET_WINDOW_MS,
  RATE_LIMITED_TEXT,
  graphLimited,
  runBatch,
  selectForBatch,
} from './batch.js';
import { BUCKET } from './buckets.js';

const row = (key, bucket, extra = {}) => ({ key, bucket, ...extra });

// A fake clock: each run takes `runMs`, sleeping moves the clock forward.
const clock = () => {
  let at = 0;
  const sleeps = [];
  return {
    now: () => at,
    sleep: async (ms) => {
      sleeps.push(ms);
      at += ms;
    },
    pass: (ms) => {
      at += ms;
    },
    sleeps,
  };
};

const keys = (count) => Array.from({ length: count }, (_, i) => ({ key: `PAY-${i + 1}` }));

test('selectForBatch takes stale, mapped by someone else and not mapped items (invented keys)', () => {
  const rows = [
    row('PAY-1', BUCKET.STALE),
    row('PAY-2', BUCKET.MAPPED_BY_SOMEONE_ELSE),
    row('PAY-3', BUCKET.NOT_MAPPED),
    row('PAY-4', BUCKET.MAPPED_BY_YOU, { incomplete: false }),
    row('PAY-5', BUCKET.MAPPED_BY_YOU),
  ];
  assert.deepEqual(selectForBatch(rows).map((r) => r.key), ['PAY-1', 'PAY-2', 'PAY-3']);
});

test('selectForBatch takes your own maps that have a source Not checked (invented keys)', () => {
  const rows = [row('PAY-1', BUCKET.MAPPED_BY_YOU, { incomplete: true }), row('PAY-2', BUCKET.MAPPED_BY_YOU, { incomplete: false })];
  assert.deepEqual(selectForBatch(rows).map((r) => r.key), ['PAY-1']);
});

test('selectForBatch keeps page order and stops at the cap (invented keys)', () => {
  const rows = Array.from({ length: 70 }, (_, i) => row(`PAY-${i + 1}`, i % 2 ? BUCKET.NOT_MAPPED : BUCKET.STALE));
  const picked = selectForBatch(rows);
  assert.equal(BATCH_CAP, 50);
  assert.equal(picked.length, 50);
  assert.equal(picked[0].key, 'PAY-1');
  assert.equal(picked[49].key, 'PAY-50');
});

test('selectForBatch tolerates no rows', () => {
  assert.deepEqual(selectForBatch(undefined), []);
  assert.deepEqual(selectForBatch([null]), []);
});

test('graphLimited sees a limit in an answer or a canary read', () => {
  assert.equal(graphLimited({ S3: { answer: { status: 'data' } }, S4: { answer: { status: 'empty' }, canary: { status: 'empty' } } }), false);
  assert.equal(graphLimited({ S3: { answer: { status: 'limit' } } }), true);
  assert.equal(graphLimited({ S5: { answer: { status: 'empty' }, canary: { status: 'limit' } } }), true);
  assert.equal(graphLimited(undefined), false);
});

test('runBatch runs every item in order and reports progress after each run (invented keys)', async () => {
  const c = clock();
  const ran = [];
  const progress = [];
  const result = await runBatch({
    items: keys(3),
    runOne: async (item) => {
      ran.push(item.key);
      c.pass(500);
      return { calls: 3 };
    },
    now: c.now,
    sleep: c.sleep,
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(ran, ['PAY-1', 'PAY-2', 'PAY-3']);
  assert.deepEqual(result, { done: 3, total: 3, stoppedAt: null, reason: 'complete' });
  assert.deepEqual(progress.map((p) => [p.done, p.total, p.key, p.limited]), [
    [1, 3, 'PAY-1', false],
    [2, 3, 'PAY-2', false],
    [3, 3, 'PAY-3', false],
  ]);
  assert.deepEqual(c.sleeps, []);
});

test('runBatch never runs more than 50 items (invented keys)', async () => {
  let runs = 0;
  const c = clock();
  const result = await runBatch({
    items: keys(60),
    runOne: async () => {
      runs += 1;
      c.pass(1000);
      return { calls: 1 };
    },
    now: c.now,
    sleep: c.sleep,
  });
  assert.equal(runs, 50);
  assert.equal(result.total, 50);
  assert.equal(result.done, 50);
});

test('runBatch waits when the graph budget of the window is spent (invented keys)', async () => {
  const c = clock();
  const started = [];
  await runBatch({
    items: keys(6),
    runOne: async () => {
      started.push(c.now());
      c.pass(100);
      return { calls: 15 };
    },
    now: c.now,
    sleep: c.sleep,
  });
  // 60 calls per window at 15 a run: four runs, then wait until the first run leaves the window.
  assert.deepEqual(started.slice(0, 4), [0, 100, 200, 300]);
  assert.equal(c.sleeps.length, 1);
  assert.equal(started[4], 100 + BUDGET_WINDOW_MS);
  assert.equal(started[5], 200 + BUDGET_WINDOW_MS);
  for (let i = 4; i < 6; i += 1) {
    const inWindow = started.filter((at, j) => j < i && started[i] - (at + 100) < BUDGET_WINDOW_MS);
    assert.ok(inWindow.length * 15 + 15 <= 60);
  }
});

test('runBatch counts the calls each run reports, not a fixed number (invented keys)', async () => {
  const c = clock();
  const started = [];
  await runBatch({
    items: keys(3),
    runOne: async () => {
      started.push(c.now());
      c.pass(100);
      return { calls: 45 };
    },
    now: c.now,
    sleep: c.sleep,
  });
  // 45 used: a further reserve of 15 still fits; 90 used does not until the first run leaves.
  assert.equal(started[1], 100);
  assert.equal(started[2], 100 + BUDGET_WINDOW_MS);
});

test('runBatch runs without waiting when runs only answer from small sources (invented keys)', async () => {
  const c = clock();
  await runBatch({
    items: keys(15),
    runOne: async () => {
      c.pass(200);
      return { calls: 3 };
    },
    now: c.now,
    sleep: c.sleep,
  });
  assert.deepEqual(c.sleeps, []);
});

test('runBatch stops at once on a limit and reports the position (invented keys)', async () => {
  const c = clock();
  const ran = [];
  const progress = [];
  const result = await runBatch({
    items: keys(5),
    runOne: async (item) => {
      ran.push(item.key);
      c.pass(100);
      return { calls: 3, limited: item.key === 'PAY-3' };
    },
    now: c.now,
    sleep: c.sleep,
    onProgress: (p) => progress.push(p),
  });
  assert.deepEqual(ran, ['PAY-1', 'PAY-2', 'PAY-3']);
  assert.deepEqual(result, { done: 2, total: 5, stoppedAt: 2, reason: 'limited', key: 'PAY-3' });
  assert.deepEqual(progress.at(-1), { done: 2, total: 5, key: 'PAY-3', limited: true });
  assert.equal(RATE_LIMITED_TEXT, 'Rate limited. Retry in 30 seconds');
});

test('runBatch stops on a limit in the first run (invented keys)', async () => {
  const result = await runBatch({
    items: keys(2),
    runOne: async () => ({ calls: 1, limited: true }),
    now: () => 0,
    sleep: async () => {},
  });
  assert.deepEqual(result, { done: 0, total: 2, stoppedAt: 0, reason: 'limited', key: 'PAY-1' });
});

test('runBatch stops when a run throws and keeps the count of earlier runs (invented keys)', async () => {
  const failure = new Error('boom');
  const result = await runBatch({
    items: keys(3),
    runOne: async (item) => {
      if (item.key === 'PAY-2') throw failure;
      return { calls: 3 };
    },
    now: () => 0,
    sleep: async () => {},
  });
  assert.deepEqual(result, { done: 1, total: 3, stoppedAt: 1, reason: 'failed', key: 'PAY-2', error: failure });
});

test('runBatch with no items does nothing', async () => {
  const result = await runBatch({ items: [], runOne: async () => assert.fail('not called') });
  assert.deepEqual(result, { done: 0, total: 0, stoppedAt: null, reason: 'complete' });
});
