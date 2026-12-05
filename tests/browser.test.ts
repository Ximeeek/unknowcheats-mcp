import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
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
  let navigations = 0;
  Object.assign(session, {
    page: { isClosed: () => false, content: async () => html, url: () => 'https://www.unknowncheats.me/forum/index.php' },
    browser: { isConnected: () => true },
    navigateInPage: async () => {
      navigations++;
      return { url: 'https://www.unknowncheats.me/forum/index.php', html, title: 'Forum', status: 200, fetchedAt: '2026-12-05T00:00:00.000Z', fromCache: false };
    },
  });
  assert.equal((await session.openSession()).state, 'ready');
  const snapshot = await session.read('https://www.unknowncheats.me/forum/');
  assert.equal(navigations, 1);
  assert.equal(snapshot.fromCache, true);
  assert.equal(snapshot.fetchedAt, '2026-12-05T00:00:00.000Z');
});
