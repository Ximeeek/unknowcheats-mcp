import test from 'node:test';
import assert from 'node:assert/strict';
import { OperationQueue } from '../src/operation-queue.js';
import { BrowserSession } from '../src/browser.js';
import { loadConfig } from '../src/config.js';
import { requestSignal } from '../src/request-context.js';
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
test('F14 physical browser admission caps at 32 and failures never poison later work', async () => {
  const queue = new OperationQueue(32, 5000); const held = gate();
  const tasks = Array.from({ length: 64 }, () => queue.run(async () => { await held.promise; return 'ok'; }).then(value => value, error => error.code));
  assert.equal(queue.status().pending, 32); assert.equal(queue.status().queued, 31);
  held.release(); const results = await Promise.all(tasks);
  assert.equal(results.filter(x => x === 'CLIENT_BUSY').length, 32);
  await queue.idle(); assert.equal(queue.status().pending, 0);
  await assert.rejects(queue.run(async () => { throw Error('expected'); }), /expected/);
  assert.equal(await queue.run(async () => 'recovered'), 'recovered');
});
test('F14 queued cancellation removes work immediately and active cancellation quarantines until drained', async () => {
  const queue = new OperationQueue(3, 5000); const held = gate();
  const activeSignal = new AbortController(); let activeAborted = false;
  const first = queue.run(async signal => { signal.addEventListener('abort', () => { activeAborted = true; }); await held.promise; }, activeSignal.signal).catch(error => error.code);
  const pendingSignal = new AbortController(); let queuedRan = false;
  const second = queue.run(async () => { queuedRan = true; }, pendingSignal.signal).catch(error => error.code);
  await delay(0); pendingSignal.abort(); assert.equal(await second, 'REQUEST_CANCELLED'); assert.equal(queue.status().queued, 0);
  activeSignal.abort(); assert.equal(await first, 'REQUEST_CANCELLED'); assert.equal(activeAborted, true);
  await assert.rejects(queue.run(async () => 'unsafe overlap'), { code: 'BROWSER_RECOVERY_REQUIRED' });
  held.release(); await queue.idle(); assert.equal(queuedRan, false); assert.equal(await queue.run(async () => 'recovered'), 'recovered');
});
test('F14 absolute deadline covers active work and queued waits without unbounded task retention', async () => {
  const queue = new OperationQueue(3, 20); const held = gate();
  const first = queue.run(async () => held.promise).catch(error => error.code);
  const second = queue.run(async () => 'not reached').catch(error => error.code);
  assert.equal(await first, 'BROWSER_TIMEOUT'); assert.equal(await second, 'BROWSER_RECOVERY_REQUIRED');
  assert.equal(queue.status().queued, 0); assert.equal(queue.status().pending, 1);
  held.release(); await queue.idle(); assert.equal(await queue.run(async () => 'healthy'), 'healthy');
});
test('F14 browser operations inherit MCP-call cancellation without launching another task', async () => {
  const session = new BrowserSession({ ...loadConfig(), browserOperationTimeoutMs: 5000 });
  const held = gate(); Object.assign(session, { start: async () => ({}) }); const signal = new AbortController();
  const operation = requestSignal.run(signal.signal, () => session.withPage(async () => held.promise)).catch(error => error.code);
  signal.abort(); assert.equal(await operation, 'REQUEST_CANCELLED'); held.release(); await session.close();
});
