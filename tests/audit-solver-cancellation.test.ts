import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { loadConfig, type Config } from '../src/config.js';
import { HtmlSolverClient } from '../src/html-solver.js';
import { requestSignal } from '../src/request-context.js';

const HOME = 'https://www.unknowncheats.me/forum/';
const response = () => new Response(JSON.stringify({ status: 'ok', solution: { status: 200, url: HOME, response: '<title>Synthetic forum</title><td id="f1">Board</td>' } }), { headers: { 'content-type': 'application/json' } });
const fixture = (fetchImpl: typeof fetch, overrides: Partial<Config> = {}) => new HtmlSolverClient({ ...loadConfig({ UC_HTML_SOLVER_URL: 'http://127.0.0.1:8191' }), requestIntervalMs: 0, ...overrides }, fetchImpl);
function gate() { let release!: () => void; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; }

test('D03 pre-aborted and queued cancelled callers never fetch or consume a later caller result', async () => {
  const held = gate(); const started = gate(); let calls = 0;
  const client = fixture(async () => { calls++; started.release(); await held.promise; return response(); });
  const before = new AbortController(); before.abort();
  await assert.rejects(requestSignal.run(before.signal, () => client.get(HOME)), { code: 'REQUEST_CANCELLED' });
  assert.equal(calls, 0);
  const first = client.get(HOME); await started.promise;
  const controller = new AbortController();
  const second = requestSignal.run(controller.signal, () => client.get(HOME, { fresh: true }));
  const rejected = assert.rejects(second, { code: 'REQUEST_CANCELLED' });
  controller.abort(); await rejected;
  assert.equal(client.status().queuedReads, 0);
  const third = client.get(HOME); held.release();
  assert.equal((await first).fromCache, false); assert.equal((await third).fromCache, true);
  assert.equal(calls, 1); await client.close();
});

test('D04 queued deadlines expire at admission while earlier fetch remains blocked', async () => {
  const held = gate(); const started = gate(); let calls = 0;
  const client = fixture(async () => { calls++; started.release(); await held.promise; return response(); });
  const first = client.get(HOME); await started.promise;
  const began = Date.now();
  await assert.rejects(client.get(HOME + 'forumdisplay.php?f=1', { deadline: began + 40 }), { code: 'HTML_SOLVER_TIMEOUT' });
  assert.ok(Date.now() - began < 500); assert.equal(calls, 1); assert.equal(client.status().queuedReads, 0);
  held.release(); await first; await client.close();
});

test('D03 cancelling an active caller leaves independent waiting callers healthy', async () => {
  const started = gate(); let calls = 0;
  const client = fixture(async (_url, init) => {
    if (++calls === 1) { started.release(); return new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true })); }
    return response();
  });
  const controller = new AbortController();
  const first = client.get(HOME, { signal: controller.signal });
  const rejected = assert.rejects(first, { code: 'REQUEST_CANCELLED' });
  await started.promise;
  const independent = client.get(HOME);
  controller.abort(); await rejected;
  assert.equal((await independent).fromCache, false); assert.equal(calls, 2);
  assert.equal(client.status().cacheEntries, 1); await client.close();
});

test('D04 helper maxTimeout is capped by remaining admission budget after queue wait', async () => {
  const held = gate(); const started = gate(); const timeouts: number[] = [];
  const client = fixture(async (_url, init) => {
    timeouts.push(JSON.parse(String(init!.body)).maxTimeout);
    if (timeouts.length === 1) { started.release(); await held.promise; }
    return response();
  });
  const first = client.get(HOME); await started.promise;
  const second = client.get(HOME, { fresh: true, deadline: Date.now() + 500 });
  await delay(40); held.release(); await Promise.all([first, second]);
  assert.equal(timeouts[0], 60_000); assert.ok(timeouts[1]! > 0 && timeouts[1]! < 500);
  await client.close();
});

test('D04 pacing consumes the same deadline and never launches an expired solve', async () => {
  let calls = 0;
  const client = fixture(async () => { calls++; return response(); }, { requestIntervalMs: 1000 });
  await client.get(HOME);
  await assert.rejects(client.get(HOME, { fresh: true, deadline: Date.now() + 40 }), { code: 'HTML_SOLVER_TIMEOUT' });
  assert.equal(calls, 1); await client.close();
});

test('D03 abort cancels streamed bodies immediately and late ignored-abort responses are discarded', async () => {
  const held = gate(); const started = gate(); let cancelled = 0; let signal!: AbortSignal;
  const client = fixture(async (_url, init) => {
    signal = init!.signal!; started.release(); await held.promise;
    return new Response(new ReadableStream({ start() {}, cancel() { cancelled++; } }), { headers: { 'content-type': 'application/json' } });
  });
  const controller = new AbortController();
  const read = client.get(HOME, { signal: controller.signal });
  const rejected = assert.rejects(read, { code: 'REQUEST_CANCELLED' });
  await started.promise; controller.abort(); await rejected;
  assert.equal(signal.aborted, true); held.release(); await delay(10);
  assert.equal(cancelled, 1); assert.equal(client.status().cacheEntries, 0); await client.close();

  const bodyStarted = gate(); let bodyCancelled = 0;
  const streamed = fixture(async () => new Response(new ReadableStream({ start() { bodyStarted.release(); }, cancel() { bodyCancelled++; } }), { headers: { 'content-type': 'application/json' } }));
  const bodyController = new AbortController();
  const bodyRead = streamed.get(HOME, { signal: bodyController.signal });
  const bodyRejected = assert.rejects(bodyRead, { code: 'REQUEST_CANCELLED' });
  await bodyStarted.promise; bodyController.abort(); await bodyRejected;
  assert.equal(bodyCancelled, 1); await streamed.close();
});

test('D03 a cancelled late success never poisons a subsequent read of the same source', async () => {
  const held = gate(); const started = gate(); let calls = 0;
  const client = fixture(async () => {
    if (++calls === 1) { started.release(); await held.promise; }
    return response();
  });
  const controller = new AbortController();
  const first = client.get(HOME, { signal: controller.signal });
  const rejected = assert.rejects(first, { code: 'REQUEST_CANCELLED' });
  await started.promise; controller.abort(); await rejected;
  held.release(); await delay(10);
  assert.equal(client.status().cacheEntries, 0);
  assert.equal((await client.get(HOME)).fromCache, false);
  assert.equal(calls, 2); assert.equal(client.status().cacheEntries, 1);
  await client.close();
});

test('D04 bounded admission releases slots after queued cancellation and shutdown aborts active I/O', async () => {
  const started = gate(); let activeSignal!: AbortSignal; let calls = 0;
  const client = fixture(async (_url, init) => { activeSignal = init!.signal!; calls++; started.release(); return new Promise<Response>(() => {}); });
  const first = client.get(HOME).catch(error => error.code); await started.promise;
  const controllers = Array.from({ length: 31 }, () => new AbortController());
  const queued = controllers.map((controller, i) => client.get(HOME + `forumdisplay.php?f=${i + 1}`, { signal: controller.signal }).catch(error => error.code));
  assert.equal(client.status().pendingReads, 32);
  await assert.rejects(client.get(HOME), { code: 'CLIENT_BUSY' });
  controllers[0]!.abort(); assert.equal(await queued[0], 'REQUEST_CANCELLED');
  assert.equal(client.status().pendingReads, 31);
  const replacement = client.get(HOME).catch(error => error.code);
  await client.close();
  assert.equal(await first, 'TRANSPORT_CLOSED'); assert.equal(await replacement, 'TRANSPORT_CLOSED');
  assert.equal(activeSignal.aborted, true); assert.equal(calls, 1); assert.equal(client.status().pendingReads, 0);
  assert.deepEqual(await Promise.all(queued.slice(1)), Array(30).fill('TRANSPORT_CLOSED'));
});

test('D03 actual stdio MCP cancellation reaches the solver fetch and prevents success caching', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-stdio-cancel-'));
  const sink = path.join(directory, 'events.ndjson');
  const preload = path.join(directory, 'fetch.mjs');
  await writeFile(sink, '');
  await writeFile(preload, `import { appendFileSync } from 'node:fs';
const log = event => appendFileSync(process.env.UC_CANCEL_TEST_SINK, JSON.stringify(event) + '\\n');
globalThis.fetch = async (_url, init = {}) => {
  log({ phase: 'fetch', signal: !!init.signal });
  init.signal?.addEventListener('abort', () => log({ phase: 'aborted' }), { once: true });
  await new Promise(resolve => setTimeout(resolve, 200));
  log({ phase: 'resolved', aborted: init.signal?.aborted });
  return new Response(JSON.stringify({ status: 'ok', solution: { status: 200, url: '${HOME}', response: '<title>Fixture</title><td id="f1">Board</td>' } }), { headers: { 'content-type': 'application/json' } });
};`);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const env = Object.fromEntries(Object.entries({ ...process.env, UC_CANCEL_TEST_SINK: sink, UC_TRANSPORT: 'solver', UC_HTML_SOLVER_URL: 'http://127.0.0.1:8191', UC_DATA_DIR: path.join(directory, 'state'), UC_KEEP_BROWSER_ALIVE: 'false' }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', 'tsx', '--import', pathToFileURL(preload).href, path.join(root, 'src', 'cli.ts'), 'serve'], cwd: root, env, stderr: 'pipe' });
  const client = new Client({ name: 'solver-cancellation-regression', version: '1' });
  let stderr = ''; transport.stderr?.on('data', chunk => { stderr += chunk; });
  const events = async () => (await readFile(sink, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as { phase: string; signal?: boolean; aborted?: boolean });
  async function waitFor(phase: string) { const until = Date.now() + 3000; while (Date.now() < until) { if ((await events()).some(event => event.phase === phase)) return; await delay(10); } assert.fail(`Missing ${phase} event. ${stderr}`); }
  try {
    await client.connect(transport);
    const controller = new AbortController();
    const call = client.callTool({ name: 'list_subforums', arguments: { fresh: true } }, undefined, { signal: controller.signal, timeout: 5000 });
    const rejected = assert.rejects(call);
    await waitFor('fetch'); controller.abort(); await rejected;
    await waitFor('aborted'); await waitFor('resolved');
    const recorded = await events();
    assert.equal(recorded.find(event => event.phase === 'fetch')?.signal, true);
    assert.equal(recorded.find(event => event.phase === 'resolved')?.aborted, true);
    const status = await client.callTool({ name: 'session_status', arguments: {} });
    const text = (status.content as { type: string; text?: string }[]).find(item => item.type === 'text')!.text!;
    assert.equal(JSON.parse(text).data.htmlSolver.cacheEntries, 0);
    assert.equal(JSON.parse(text).data.htmlSolver.pendingReads, 0);
  } finally { await client.close(); await transport.close(); await rm(directory, { recursive: true, force: true }); }
});
