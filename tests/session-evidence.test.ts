import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCookies, sameForumPage, isForumDocument, type CookieMetadata } from '../src/session-evidence.js';

const now = Date.parse('2026-12-05T12:00:00.000Z');
const later = now / 1000 + 3600;
const cookie = (name: string, domain = '.unknowncheats.me', expires = later): CookieMetadata => ({ name, domain, expires });

test('cookie evidence exposes presence and expiry without names, values or input mutation', () => {
  const input = Object.freeze([
    Object.freeze({ ...cookie('bbuserid'), value: 'private-user-id' }),
    Object.freeze({ ...cookie('bb_password'), value: 'private-login-token' }),
    Object.freeze({ ...cookie('bbsessionhash'), value: 'private-session-token' }),
    Object.freeze({ ...cookie('cf_clearance'), value: 'private-clearance-token' }),
  ]);
  const result = summarizeCookies(input, now);
  assert.deepEqual(result, {
    available: true,
    loginCookiePresent: true,
    forumSessionCookiePresent: true,
    clearanceCookiePresent: true,
    clearanceExpiresAt: '2026-12-05T13:00:00.000Z',
    clearanceSessionOnly: false,
  });
  const serialized = JSON.stringify(result);
  assert(!serialized.includes('private-'));
  assert(!serialized.includes('cf_clearance'));
  assert(!serialized.includes('bbuserid'));
  assert(!('authenticated' in result));
});

test('cookie values are never read, including accessors', () => {
  const input = { ...cookie('cf_clearance'), get value(): string { throw new Error('Secret value read'); } };
  assert.equal(summarizeCookies([input], now).clearanceCookiePresent, true);
});

test('only exact forum cookie domains count and the input domain may differ in case', () => {
  for (const domain of ['unknowncheats.me', '.unknowncheats.me', 'www.unknowncheats.me', '.UNKNOWNCHEATS.ME']) {
    assert.equal(summarizeCookies([cookie('bbuserid', domain)], now).loginCookiePresent, true, domain);
  }
  for (const domain of ['unknowncheats.me.evil.test', '.unknowncheats.me.evil.test', 'evilunknowncheats.me', '.me', '.www.unknowncheats.me', 'unknowncheats.me.']) {
    assert.deepEqual(summarizeCookies([cookie('bbuserid', domain), cookie('cf_clearance', domain)], now), {
      available: true, loginCookiePresent: false, forumSessionCookiePresent: false, clearanceCookiePresent: false,
    }, domain);
  }
});

test('expired and malformed cookie expiries are ignored while session-only cookies remain usable evidence', () => {
  const result = summarizeCookies([
    cookie('bbuserid', '.unknowncheats.me', now / 1000),
    cookie('bbpassword', '.unknowncheats.me', 0),
    cookie('cf_clearance', '.unknowncheats.me', now / 1000 - 1),
    cookie('cf_clearance', '.unknowncheats.me', Number.NaN),
    cookie('cf_clearance', '.unknowncheats.me', Number.POSITIVE_INFINITY),
    cookie('cf_clearance', '.unknowncheats.me', 1e20),
    cookie('bb_sessionhash', '.unknowncheats.me', -1),
  ], now);
  assert.deepEqual(result, { available: true, loginCookiePresent: false, forumSessionCookiePresent: true, clearanceCookiePresent: false });
  assert.deepEqual(summarizeCookies([cookie('cf_clearance', '.unknowncheats.me', -1)], now), {
    available: true, loginCookiePresent: false, forumSessionCookiePresent: false, clearanceCookiePresent: true, clearanceSessionOnly: true,
  });
});

test('vBulletin login and session cookie name variants produce metadata evidence only', () => {
  for (const name of ['bbuserid', 'bbpassword', 'bb_userid', 'bb_password', 'BBUSERID']) assert.equal(summarizeCookies([cookie(name)], now).loginCookiePresent, true, name);
  for (const name of ['sessionhash', 'bbsessionhash', 'bb_sessionhash']) assert.equal(summarizeCookies([cookie(name)], now).forumSessionCookiePresent, true, name);
  assert.equal(summarizeCookies([cookie('not_bbuserid'), cookie('other_sessionhash')], now).loginCookiePresent, false);
});

test('multiple clearance cookies report the latest valid persistent expiry deterministically', () => {
  const inputs = [cookie('cf_clearance', '.unknowncheats.me', -1), cookie('cf_clearance', 'www.unknowncheats.me', later), cookie('cf_clearance', 'unknowncheats.me', later + 3600)];
  const forward = summarizeCookies(inputs, now);
  assert.equal(forward.clearanceExpiresAt, '2026-12-05T14:00:00.000Z');
  assert.equal(forward.clearanceSessionOnly, false);
  assert.deepEqual(forward, summarizeCookies(inputs.toReversed(), now));
});

test('same-page matching normalizes forum home, host, fragments and independent query ordering', () => {
  assert.equal(sameForumPage('https://unknowncheats.me/forum/', 'https://www.unknowncheats.me/forum/index.php#top'), true);
  assert.equal(sameForumPage('https://www.unknowncheats.me/forum/showthread.php?t=123&page=2#post456', 'https://unknowncheats.me/forum/showthread.php?page=2&t=123#post789'), true);
  assert.equal(sameForumPage('/forum/search.php?do=showresults&searchid=3', '/forum/search.php?searchid=3&do=showresults'), true);
  assert.equal(sameForumPage('/forum/search.php?do=process&__cf_chl_rt_tk=private', '/forum/search.php?do=process'), true);
});

test('same-page matching preserves page/query values and rejects unsupported endpoints', () => {
  assert.equal(sameForumPage('/forum/showthread.php?t=123&page=2', '/forum/showthread.php?t=123&page=3'), false);
  assert.equal(sameForumPage('/forum/search.php?searchid=3', '/forum/search.php?searchid=4'), false);
  assert.equal(sameForumPage('/forum/showthread.php?t=123&t=456', '/forum/showthread.php?t=456&t=123'), false);
  for (const input of ['https://example.com/forum/', '/forum/login.php', '/forum/private.php', 'https://www.unknowncheats.me/forum/search.php?securitytoken=secret']) assert.equal(sameForumPage(input, input), false, input);
});

test('forum document recognition allows manual sign-in but never foreign/credentialed URLs', () => {
  for (const input of ['https://www.unknowncheats.me/forum/', 'https://unknowncheats.me/forum/login.php?do=login', 'https://www.unknowncheats.me/forum/search.php']) assert.equal(isForumDocument(input), true, input);
  for (const input of ['https://unknowncheats.me.evil.test/forum/', 'https://evilunknowncheats.me/forum/', 'http://www.unknowncheats.me/forum/', 'https://www.unknowncheats.me:8443/forum/', 'https://user:pass@www.unknowncheats.me/forum/', 'https://www.unknowncheats.me/not-forum/', 'https://www.unknowncheats.me/forum/../../admin/', 'https://www.unknowncheats.me/forum/%252e%252e/admin/', 'https://www.unknowncheats.me/forum/%ZZ', '/forum/login.php', 'not a URL']) assert.equal(isForumDocument(input), false, input);
});
