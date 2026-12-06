import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { forumUrl, pageUrl, publicUrl, subforumUrl } from '../src/urls.js';
import { boundOutput } from '../src/server.js';

test('forum allowlist blocks external hosts, credentials, unsafe schemes and public write endpoints', () => {
  for (const input of ['http://www.unknowncheats.me/forum/', 'https://unknowncheats.me.evil.test/forum/', 'https://user:pass@www.unknowncheats.me/forum/', 'https://www.unknowncheats.me:4433/forum/', 'file:///etc/passwd', 'https://www.unknowncheats.me/admin/', 'newreply.php?t=2', 'private.php?do=newpm', 'login.php?do=logout', 'search.php?securitytoken=private', 'showthread.php?t=2&do=delete', 'forumdisplay.php?f=1&do=markread', 'redirect.php?url=https://example.com', 'showthread.php?t=1&unexpected=write', '/forum/%2e%2e%2fadmincp/index.php']) assert.throws(() => forumUrl(input), input);
  assert.equal(forumUrl('/forum/other-games/'), 'https://www.unknowncheats.me/forum/other-games/');
  assert.equal(subforumUrl('other-games'), 'https://www.unknowncheats.me/forum/other-games/');
});

test('page URLs support rewritten thread, forum listing and legacy query URLs', () => {
  assert.equal(pageUrl('https://www.unknowncheats.me/forum/other-games/123-example.html', 4), 'https://www.unknowncheats.me/forum/showthread.php?t=123&page=4');
  assert.equal(pageUrl('https://www.unknowncheats.me/forum/other-games/123-counter-strike-2.html', 4), 'https://www.unknowncheats.me/forum/showthread.php?t=123&page=4');
  assert.equal(pageUrl('https://www.unknowncheats.me/forum/other-games/index2.html', 3), 'https://www.unknowncheats.me/forum/other-games/index3.html');
  assert.equal(pageUrl('https://www.unknowncheats.me/forum/other-games/', 2), 'https://www.unknowncheats.me/forum/other-games/index2.html');
  assert.equal(pageUrl('https://www.unknowncheats.me/forum/showthread.php?t=123&page=8', 1), 'https://www.unknowncheats.me/forum/showthread.php?t=123');
  assert.throws(() => pageUrl('other-games/', 0));
  assert.equal(publicUrl('https://www.unknowncheats.me/forum/showthread.php?t=2&s=secret&securitytoken=secret'), 'https://www.unknowncheats.me/forum/showthread.php?t=2');
});

test('public citations remove ephemeral challenge and account tokens while keeping source coordinates', () => {
  const url = 'https://www.unknowncheats.me/forum/showthread.php?t=123&page=2&__cf_chl_rt_tk=private&cf_chl_token=private&logouthash=private&csrf=private#post456';
  assert.equal(publicUrl(url), 'https://www.unknowncheats.me/forum/showthread.php?t=123&page=2#post456');
});

test('configuration bounds pacing/timeouts and defaults to visible Chrome', () => {
  const config = loadConfig({ UC_DATA_DIR: './test-data' });
  assert.equal(config.headless, false);
  assert.equal(config.requestIntervalMs, 2000);
  assert.equal(config.keepBrowserAlive, true);
  assert.equal(config.browserFetch, true);
  assert.equal(config.browserEngine, 'chromium');
  assert.equal(config.attachProfileDir, undefined);
  assert.equal(loadConfig({ UC_ATTACH_PROFILE_DIR: '/selected-profile' }).attachProfileDir, path.resolve('/selected-profile'));
  assert.equal(loadConfig({ UC_KEEP_BROWSER_ALIVE: '0' }).keepBrowserAlive, false);
  assert.throws(() => loadConfig({ UC_BROWSER_FETCH: 'sometimes' }));
  assert.throws(() => loadConfig({ UC_REQUEST_INTERVAL_MS: '0' }));
  assert.throws(() => loadConfig({ UC_HEADLESS: 'yes' }));
  assert.throws(() => loadConfig({ UC_CHALLENGE_WAIT_MS: '-1' }));
});

test('Camoufox explicitly uses its own profile and cannot claim to keep a browser alive or attach Chromium', () => {
  const config = loadConfig({ UC_BROWSER_ENGINE: 'camoufox' });
  assert.equal(config.keepBrowserAlive, false);
  assert.equal(config.attachProfileDir, undefined);
  assert.throws(() => loadConfig({ UC_BROWSER_ENGINE: 'unknown' }));
  assert.throws(() => loadConfig({ UC_BROWSER_ENGINE: 'camoufox', UC_ATTACH_PROFILE_DIR: '/personal' }));
  assert.throws(() => loadConfig({ UC_BROWSER_ENGINE: 'camoufox', UC_KEEP_BROWSER_ALIVE: 'true' }));
});

test('response budget trims content while preserving source URLs and page coverage', () => {
  const output = boundOutput({ posts: [{ text: 'abcdef', code: '123456', url: 'https://www.unknowncheats.me/forum/test/1-post.html' }], coverage: { recentPagesComplete: false, pagesFetched: [1] } }, 8);
  const data = output.data as { posts: { text: string; code: string; url: string }[]; coverage: { recentPagesComplete: boolean } };
  assert.equal(data.posts[0]?.text, 'abcdef');
  assert.match(data.posts[0]!.code, /^12\n\[content truncated/);
  assert.match(data.posts[0]!.url, /^https:/);
  assert.equal(data.coverage.recentPagesComplete, false);
  assert.equal(output.contentTruncated, true);
});

test('F12 duplicate, invalid and contradictory coordinates reject before normalization', () => {
  for (const suffix of ['showthread.php?p=2#post3', 'showthread.php?p=2&p=2', 'showthread.php?t=1&T=2', 'showthread.php?p=0', 'showthread.php?p=bogus', 'game/123-topic.html#postbogus', 'game/123-topic.html?t=456']) assert.throws(() => forumUrl('https://www.unknowncheats.me/forum/' + suffix), { code: 'INVALID_URL' });
  assert.equal(forumUrl('https://www.unknowncheats.me/forum/showthread.php?p=2#post2'), 'https://www.unknowncheats.me/forum/showthread.php?p=2');
});
