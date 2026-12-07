import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrowserSession, type PageSnapshot } from '../src/browser.js';
import { loadConfig } from '../src/config.js';
import { ForumError } from '../src/errors.js';
import { HtmlSolverClient } from '../src/html-solver.js';
import { ForumClient } from '../src/forum-client.js';
import { LocalSearchIndex } from '../src/search-index.js';

const HOME = 'https://www.unknowncheats.me/forum/';
const html = '<html><title>Synthetic forum</title><td id="f1">Board</td></html>';
const response = () => new Response(JSON.stringify({ status: 'ok', solution: { status: 200, url: HOME, response: html } }), { headers: { 'content-type': 'application/json' } });
const config = (env: NodeJS.ProcessEnv = {}) => ({ ...loadConfig({ UC_HTML_SOLVER_URL: 'http://127.0.0.1:8191', UC_HEADLESS: 'true', ...env }), requestIntervalMs: 0 });

test('solver-only reads and shutdown do not start, lock, attach or create a normal browser profile', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-solver-only-'));
  const settings = config({ UC_TRANSPORT: 'solver', UC_DATA_DIR: path.join(directory, 'mcp'), UC_ATTACH_PROFILE_DIR: path.join(directory, 'personal'), UC_ENABLE_DOWNLOADS: 'true' });
  let calls = 0;
  const solver = new HtmlSolverClient(settings, async () => { calls++; return response(); });
  const session = new BrowserSession(settings, { solver });
  try {
    assert.equal((await session.read(HOME)).transport, 'solver_html');
    assert.equal((await session.read(HOME)).fromCache, true);
    await session.read(HOME, true);
    assert.equal(calls, 2);
    const status = await session.status();
    assert.equal(status.state, 'not_started'); assert.equal(status.authenticated, false);
    assert.equal(status.htmlSolver?.requests, 2);
    for (const task of [() => session.openSession(), () => session.search('test'), () => session.download(HOME + 'downloads.php?do=download&id=1')]) {
      await assert.rejects(task(), { code: 'BROWSER_REQUIRED' });
    }
    assert.deepEqual(await session.closeSession(), { closed: false, detached: false, profileRetained: true });
    for (const name of ['mcp', 'personal']) await assert.rejects(stat(path.join(directory, name)), { code: 'ENOENT' });
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('auto recovers a browser challenge once and retains solver preference for later public reads', async () => {
  const settings = config(); let calls = 0, starts = 0;
  const solver = new HtmlSolverClient(settings, async () => { calls++; return response(); });
  const session = new BrowserSession(settings, { solver });
  Object.assign(session, { start: async () => { starts++; return {}; }, document: async () => { throw new ForumError('CHALLENGE_REQUIRED', 'Synthetic challenge'); } });
  try {
    assert.equal((await session.read(HOME, true)).transport, 'solver_html');
    assert.equal((await session.read(HOME, true)).transport, 'solver_html');
    assert.equal(calls, 2); assert.equal(starts, 1);
    assert.equal((await session.status()).htmlSolver?.fallbackTriggered, true);
  } finally { await session.close(); }
});

test('healthy ordinary browser reads keep their original path when a solver is configured', async () => {
  const settings = config(); let calls = 0;
  const solver = new HtmlSolverClient(settings, async () => { calls++; return response(); });
  const session = new BrowserSession(settings, { solver });
  const snapshot: PageSnapshot = { url: HOME, html, title: 'Synthetic forum', fetchedAt: new Date().toISOString(), status: 200, fromCache: false, transport: 'navigation' };
  Object.assign(session, { start: async () => ({}), document: async () => snapshot });
  try { assert.equal((await session.read(HOME)).transport, 'navigation'); assert.equal(calls, 0); }
  finally { await session.close(); }
});

test('explicit browser mode and account/rate/navigation failures never switch to a guest solver', async () => {
  for (const [transport, code] of [['browser', 'CHALLENGE_REQUIRED'], ['auto', 'LOGIN_REQUIRED'], ['auto', 'RATE_LIMITED'], ['auto', 'NAVIGATION_FAILED']] as const) {
    const settings = config({ UC_TRANSPORT: transport }); let calls = 0;
    const session = new BrowserSession(settings, { solver: new HtmlSolverClient(settings, async () => { calls++; return response(); }) });
    Object.assign(session, { start: async () => ({}), document: async () => { throw new ForumError(code, 'Synthetic restriction'); } });
    try { await assert.rejects(session.read(HOME), { code }); assert.equal(calls, 0); }
    finally { await session.close(); }
  }
});

test('existing native search results remain in the member browser after public-read fallback', async () => {
  const settings = config(); let calls = 0;
  const session = new BrowserSession(settings, { solver: new HtmlSolverClient(settings, async () => { calls++; return response(); }) });
  Object.assign(session, { start: async () => ({}), document: async (_page: unknown, url: string) => {
    if (!url.includes('searchid=')) throw new ForumError('CHALLENGE_REQUIRED', 'Synthetic public challenge');
    return { url, html, title: 'Synthetic member result', fetchedAt: new Date().toISOString(), status: 200, fromCache: false, transport: 'navigation' };
  } });
  try {
    await session.read(HOME);
    assert.equal((await session.read(HOME + 'search.php?searchid=123')).transport, 'navigation');
    assert.equal(calls, 1);
  } finally { await session.close(); }
});

test('closing aborts an accepted solver read and rejects subsequent reads', async () => {
  const settings = config({ UC_TRANSPORT: 'solver' });
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const session = new BrowserSession(settings, { solver: new HtmlSolverClient(settings, async () => { entered(); await gate; return response(); }) });
  const read = session.read(HOME).catch(error => error.code); await started;
  let closed = false;
  const closing = session.close().then(() => { closed = true; });
  await assert.rejects(session.read(HOME), { code: 'SESSION_CLOSED' });
  assert.equal(await read, 'TRANSPORT_CLOSED'); await closing;
  assert.equal(closed, true); release();
});

test('exact post reads canonicalize legacy guest redirects and never substitute another post', async () => {
  const calls: string[] = [];
  const client = new ForumClient({ read: async (url: string) => {
    calls.push(url);
    return { url, html: '<title>Synthetic thread</title><div id="post10"><div id="post_message_10">Requested</div></div><div id="post11"><div id="post_message_11">Other</div></div>', title: 'Synthetic thread', status: 0, fromCache: false, fetchedAt: new Date().toISOString(), transport: 'solver_html' };
  }, search: async () => { throw new Error('No native search'); } }, new LocalSearchIndex(path.join(tmpdir(), 'uc-unused-post-index.json')));
  for (const input of ['10', HOME + 'showpost.php?p=10']) {
    const result = await client.readPost(input);
    assert.deepEqual(result.posts.map(post => post.id), [10]);
    assert.equal(result.httpStatus, null); assert.equal(result.httpStatusSource, 'unknown');
    assert.equal(calls.at(-1), HOME + 'showthread.php?p=10');
  }
  await assert.rejects(client.readPost('99'), { code: 'POST_NOT_FOUND' });
});

test('F11 solver-only saved searches reject before issuing any helper request', async () => {
  const settings = config({ UC_TRANSPORT: 'solver' }); let calls = 0;
  const session = new BrowserSession(settings, { solver: new HtmlSolverClient(settings, async () => { calls++; return response(); }) });
  try { await assert.rejects(session.read(HOME + 'search.php?searchid=123'), { code: 'BROWSER_REQUIRED' }); assert.equal(calls, 0); }
  finally { await session.close(); }
});
