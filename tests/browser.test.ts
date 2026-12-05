import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BrowserSession } from '../src/browser.js';
import { loadConfig } from '../src/config.js';

test('failed Chrome discovery releases the profile lock and permits a corrected retry', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-browser-lock-'));
  const session = new BrowserSession(loadConfig({ UC_DATA_DIR: directory, UC_CHROME_PATH: path.join(directory, 'missing-chrome.exe') }));
  try {
    await assert.rejects(session.read('https://www.unknowncheats.me/forum/'), /Chrome was not found/);
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
    await assert.rejects(session.read('https://www.unknowncheats.me/forum/'), /Chrome was not found/);
  } finally {
    await session.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('explicit attachment without an endpoint neither launches a browser nor creates the selected profile', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-browser-attach-'));
  const personalProfile = path.join(directory, 'personal-profile');
  const session = new BrowserSession(loadConfig({
    UC_DATA_DIR: path.join(directory, 'mcp'), UC_ATTACH_PROFILE_DIR: personalProfile,
    UC_CHROME_PATH: path.join(directory, 'missing-browser.exe'),
  }));
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(session.openSession(), { code: 'BROWSER_NOT_ATTACHABLE' });
      await assert.rejects(stat(personalProfile), { code: 'ENOENT' });
      await assert.rejects(stat(path.join(directory, 'mcp', 'chrome-profile')), { code: 'ENOENT' });
      await assert.rejects(stat(path.join(directory, 'mcp', 'session.lock')), { code: 'ENOENT' });
    }
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('disconnect and close_session only detach an explicitly attached personal browser even when keep-open is disabled', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-personal-close-'));
  try {
    for (const explicitClose of [false, true]) {
      const session = new BrowserSession(loadConfig({ UC_DATA_DIR: directory, UC_ATTACH_PROFILE_DIR: path.join(directory, 'personal'), UC_KEEP_BROWSER_ALIVE: 'false' }));
      const calls: string[] = [];
      Object.assign(session, { browser: {
        isConnected: () => true,
        newBrowserCDPSession: async () => { throw new Error('A personal browser must never receive Browser.close'); },
        close: async () => { calls.push('detach'); },
      } });
      try {
        if (explicitClose) assert.deepEqual(await session.closeSession(), { closed: false, detached: true, profileRetained: true });
        else await session.close();
        assert.deepEqual(calls, ['detach']);
        await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
      } finally { await session.close(); }
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('session status preserves main-frame HTTP denial instead of reporting ready', async () => {
  const session = new BrowserSession(loadConfig());
  Object.assign(session, { lastStatus: 403, page: {
    isClosed: () => false,
    content: async () => '<title>Forbidden</title><body>Access denied</body>',
    url: () => 'https://www.unknowncheats.me/forum/',
  } });
  const result = await session.status();
  assert.equal(result.state, 'unavailable');
  assert.equal(result.authenticated, false);
});

test('guest permission pages report login_required and guest status rather than a Cloudflare challenge', async () => {
  const session = new BrowserSession(loadConfig());
  Object.assign(session, { lastStatus: 403, page: {
    isClosed: () => false,
    content: async () => '<title>Forum</title><td id="forumjump">Jump</td><input type="hidden" name="securitytoken" value="guest"><p>You are not logged in or you do not have permission.</p>',
    url: () => 'https://www.unknowncheats.me/forum/search.php',
  } });
  const result = await session.status();
  assert.equal(result.state, 'login_required');
  assert.equal(result.authenticationState, 'guest');
  assert.equal(result.authenticated, false);
  assert.equal(result.authenticationSource, 'page_session_marker');
  assert.equal(result.authenticatedFrom, undefined);
});

test('a main-frame challenge header is recognized even without an English challenge heading', async () => {
  const session = new BrowserSession(loadConfig());
  Object.assign(session, { lastStatus: 403, lastCloudflareChallenge: true, page: {
    isClosed: () => false, content: async () => '<title>Forum</title><p>Request paused</p>',
    url: () => 'https://www.unknowncheats.me/forum/search.php',
  } });
  assert.equal((await session.status()).state, 'challenge');
});

test('headless verification reports recovery without switching to a visible browser', async () => {
  const session = new BrowserSession(loadConfig({ UC_HEADLESS: 'true', UC_CHALLENGE_WAIT_MS: '0' }));
  Object.assign(session, { lastStatus: 403, lastCloudflareChallenge: true, page: {
    isClosed: () => false, content: async () => '<title>Request paused</title>',
    url: () => 'https://www.unknowncheats.me/forum/',
  } });
  const result = await session.status();
  assert.equal(result.state, 'challenge');
  assert.equal(result.headless, true);
  assert.match(result.guidance!, /UC_HEADLESS=false/);
  assert.match(result.guidance!, /No visible window/);
  Object.assign(session, { browser: { isConnected: () => true } });
  await assert.rejects(session.read('https://www.unknowncheats.me/forum/', true), error => {
    const failure = error as { code: string; message: string; details: { headless: boolean; automaticVisibleFallback: boolean } };
    assert.equal(failure.code, 'CHALLENGE_REQUIRED');
    assert.equal(failure.details.headless, true);
    assert.equal(failure.details.automaticVisibleFallback, false);
    assert.match(failure.message, /UC_HEADLESS=false/);
    return true;
  });
});

test('session inspection tolerates transient navigation while Chrome changes documents', async () => {
  const session = new BrowserSession(loadConfig());
  let reads = 0;
  Object.assign(session, { lastStatus: 200, page: {
    isClosed: () => false,
    content: async () => {
      if (++reads === 1) throw new Error('page.content: Unable to retrieve content because the page is navigating');
      return '<title>Forum</title><body><table><td id="f1">Read-only board</td></table></body>';
    },
    url: () => 'https://www.unknowncheats.me/forum/',
  } });
  assert.equal((await session.status()).state, 'ready');
  assert.equal(reads, 2);
});

test('open_session retains its successful page for the next ordinary read without a second navigation', async () => {
  const session = new BrowserSession(loadConfig());
  const html = '<title>Forum</title><table><td id="f1">A board</td></table>';
  const loadedAt = Date.now() - 1000;
  let navigations = 0;
  Object.assign(session, {
    page: { isClosed: () => false, content: async () => html, url: () => 'https://www.unknowncheats.me/forum/index.php', evaluate: async () => loadedAt },
    browser: { isConnected: () => true },
    navigateInPage: async () => {
      navigations++;
      return { url: 'https://www.unknowncheats.me/forum/index.php', html, title: 'Forum', status: 200, fetchedAt: '2026-12-05T00:00:00.000Z', fromCache: false };
    },
  });
  assert.equal((await session.openSession()).state, 'ready');
  const snapshot = await session.read('https://www.unknowncheats.me/forum/');
  assert.equal(navigations, 0);
  assert.equal(snapshot.transport, 'existing_document');
  assert.equal(snapshot.fetchedAt, new Date(loadedAt).toISOString());
});

test('MCP disconnect retains Chrome by default, while opt-out explicitly closes its process', async () => {
  for (const keepAlive of [true, false]) {
    const session = new BrowserSession(loadConfig({ UC_KEEP_BROWSER_ALIVE: String(keepAlive) }));
    const calls: string[] = [];
    Object.assign(session, { browser: {
      isConnected: () => true,
      newBrowserCDPSession: async () => ({ send: async (name: string) => { calls.push(name); } }),
      close: async () => { calls.push('detach'); },
    } });
    await session.close();
    assert.deepEqual(calls, keepAlive ? ['detach'] : ['Browser.close', 'detach']);
    assert.equal((await session.status()).state, 'not_started');
  }
});

test('explicit close_session closes the dedicated browser and releases its owner without ending the MCP object', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-browser-close-'));
  const session = new BrowserSession(loadConfig({ UC_DATA_DIR: directory }));
  const calls: string[] = [];
  Object.assign(session, { browser: {
    isConnected: () => true,
    newBrowserCDPSession: async () => ({ send: async (name: string) => { calls.push(name); } }),
    close: async () => { calls.push('detach'); },
  } });
  try {
    assert.deepEqual(await session.closeSession(), { closed: true, detached: true, profileRetained: true });
    assert.deepEqual(calls, ['Browser.close', 'detach']);
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
    assert.equal((session as unknown as { closing: boolean }).closing, false);
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('reads use the existing document without reloading and keep its original navigation timestamp', async () => {
  const session = new BrowserSession(loadConfig());
  const loadedAt = Date.now() - 10_000;
  const html = '<title>Forum</title><table><td id="f1">Board</td></table>';
  Object.assign(session, {
    page: { isClosed: () => false, content: async () => html, url: () => 'https://www.unknowncheats.me/forum/index.php', evaluate: async () => loadedAt },
    browser: { isConnected: () => true },
    navigateInPage: async () => { throw new Error('Unnecessary navigation'); },
  });
  const read = await session.read('https://www.unknowncheats.me/forum/');
  assert.equal(read.transport, 'existing_document');
  assert.equal(read.fetchedAt, new Date(loadedAt).toISOString());
});

test('search resumes its already submitted result after verification without a duplicate form POST', async () => {
  const session = new BrowserSession(loadConfig());
  const url = 'https://www.unknowncheats.me/forum/search.php?searchid=123';
  const loadedAt = Date.now() - 500;
  Object.assign(session, {
    pendingSearch: { key: JSON.stringify(['Rob Run', true, '', '']), phase: 'results' },
    pendingChallengeUrl: url,
    page: { isClosed: () => false, content: async () => '<title>Search results</title><table><td id="td_threadtitle_123">Rob Run</td></table>', url: () => url, evaluate: async () => loadedAt },
    browser: { isConnected: () => true },
    navigateInPage: async () => { throw new Error('Must not restart a submitted search'); },
  });
  assert.equal((await session.search('Rob Run')).url, url);
  assert.equal((await session.search('Rob Run')).fromCache, true);
});

test('search resubmits once if normal verification returned the empty form and includes the search button', async () => {
  const session = new BrowserSession(loadConfig());
  let url = 'https://www.unknowncheats.me/forum/search.php?do=process';
  let html = '<form action="search.php?do=process"><input name="query"><select name="titleonly"></select><input type="submit" name="dosearch"></form>';
  let submissions = 0;
  let filledQuery: string | undefined;
  const emptyLocator = { first() { return this; }, count: async () => 0 };
  const submitter = {
    first() { return this; }, count: async () => 1,
    click: async () => {
      submissions++;
      url = 'https://www.unknowncheats.me/forum/search.php?searchid=123';
      html = '<table><td id="td_threadtitle_123">Rob Run</td></table>';
    },
  };
  const queryLocator = {
    first() { return this; }, count: async () => 1,
    fill: async (value: string) => { filledQuery = value; },
    locator: () => ({ locator: (selector: string) => selector.includes('dosearch') ? submitter : emptyLocator }),
  };
  Object.assign(session, {
    pendingSearch: { key: JSON.stringify(['Rob Run', true, '', '']), phase: 'results' }, pendingChallengeUrl: url,
    page: {
      isClosed: () => false, content: async () => html, url: () => url, evaluate: async () => Date.now(),
      locator: () => queryLocator, waitForNavigation: async () => ({ status: () => 200 }),
    },
    browser: { isConnected: () => true },
    navigateInPage: async () => { throw new Error('The verified form must be retained'); },
  });
  assert.match((await session.search('Rob Run')).html, /td_threadtitle_123/);
  assert.equal(filledQuery, 'Rob Run');
  assert.equal(submissions, 1);
});

test('open_session without URL attaches the current forum thread without navigating to the homepage', async () => {
  const session = new BrowserSession(loadConfig());
  const url = 'https://www.unknowncheats.me/forum/other-fps-games/123-thread.html';
  Object.assign(session, {
    page: { isClosed: () => false, content: async () => '<title>Thread</title><div id="post_message_1">Post</div>', url: () => url, evaluate: async () => Date.now() - 1000 },
    browser: { isConnected: () => true },
    navigateInPage: async () => { throw new Error('Must not replace a retained thread'); },
  });
  assert.equal((await session.openSession()).url, url);
});

test('fresh reads revalidate using the existing browser session and preserve the visible page', async () => {
  const session = new BrowserSession(loadConfig());
  const url = 'https://www.unknowncheats.me/forum/other-fps-games/123-thread.html';
  let browserRequests = 0;
  Object.assign(session, {
    page: {
      isClosed: () => false, content: async () => '<title>Old thread</title><div id="post_message_1">Old post</div>', url: () => url,
      evaluate: async (_fn: unknown, args?: { target: string }) => {
        if (!args) return Date.now() - 30_000;
        browserRequests++;
        return { ok: true, url: args.target, html: '<title>New thread</title><div id="post_message_2">New post</div>', status: 200, fetchedAt: new Date().toISOString() };
      },
    },
    browser: { isConnected: () => true },
    navigateInPage: async () => { throw new Error('Must not navigate away from the working document'); },
  });
  const result = await session.read(url, true);
  assert.equal(result.transport, 'browser_fetch');
  assert.match(result.html, /New post/);
  assert.equal(browserRequests, 1);
});

test('a previous permission page does not prevent retrying with newer sign-in cookies', async () => {
  const session = new BrowserSession(loadConfig());
  const url = 'https://www.unknowncheats.me/forum/search.php';
  let requests = 0;
  Object.assign(session, {
    page: { isClosed: () => false, content: async () => '<title>Message</title>You are not logged in or you do not have permission to access this page.', url: () => url, evaluate: async () => Date.now() - 30_000 },
    browser: { isConnected: () => true },
    navigateInPage: async () => { requests++; return { url, html: '<title>Search</title>', status: 200, title: 'Search', fetchedAt: new Date().toISOString(), fromCache: false }; },
  });
  assert.equal((await session.read(url, true)).title, 'Search');
  assert.equal(requests, 1);
});

test('browser fetch respects Retry-After and blocks requests until the server cooldown expires', async () => {
  const session = new BrowserSession(loadConfig());
  const url = 'https://www.unknowncheats.me/forum/other-fps-games/';
  Object.assign(session, {
    page: {
      isClosed: () => false, content: async () => '<title>Forum</title><td id="f1">Board</td>', url: () => 'https://www.unknowncheats.me/forum/',
      evaluate: async (_fn: unknown, args?: { target: string }) => args ? { ok: true, url: args.target, html: '<title>Rate limited</title>', status: 429, retryAfter: '3600', fetchedAt: new Date().toISOString() } : Date.now() - 1000,
    },
    browser: { isConnected: () => true },
  });
  await assert.rejects(session.read(url, true), error => {
    const failure = error as { code: string; details: { retryAfterSeconds: number } };
    assert.equal(failure.code, 'RATE_LIMITED');
    assert(failure.details.retryAfterSeconds >= 3599);
    return true;
  });
});

test('reconnection restores pending search and rate-limit metadata for this exact browser without cookie data', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-browser-checkpoint-'));
  const config = loadConfig({ UC_DATA_DIR: directory });
  const first = new BrowserSession(config);
  const second = new BrowserSession(config);
  const url = 'https://www.unknowncheats.me/forum/search.php?searchid=123';
  const origin = Date.now() - 5000;
  const pending = { key: JSON.stringify(['Rob Run', true, '', '']), phase: 'results' };
  const page = { isClosed: () => false, url: () => url, evaluate: async () => origin };
  const firstState = first as unknown as { saveCheckpoint(): Promise<void> };
  const secondState = second as unknown as { restoreCheckpoint(page: unknown): Promise<void>; pendingSearch: unknown; retryAfter: number; lastStatus: number };
  Object.assign(first, { ownsLock: true, browserId: 'unique-browser-1', page, pendingSearch: pending, pendingChallengeUrl: url, lastStatus: 403, retryAfter: Date.now() + 3600_000 });
  Object.assign(second, { reusedBrowser: true, browserId: 'unique-browser-1' });
  try {
    await firstState.saveCheckpoint();
    const text = await readFile(path.join(directory, 'browser-state.json'), 'utf8');
    assert(!/cookie|securitytoken|password/i.test(text));
    await secondState.restoreCheckpoint(page);
    assert.deepEqual(secondState.pendingSearch, pending);
    assert(secondState.retryAfter > Date.now());
    assert.equal(secondState.lastStatus, 403);
    Object.assign(second, { browserId: 'different-browser', pendingSearch: undefined, retryAfter: 0 });
    await secondState.restoreCheckpoint(page);
    assert.equal(secondState.pendingSearch, undefined);
    assert.equal(secondState.retryAfter, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
