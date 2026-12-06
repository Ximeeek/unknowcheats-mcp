import test from 'node:test';
import assert from 'node:assert/strict';
import { ForumClient } from '../src/forum-client.js';
import { parseUser, parseDownload } from '../src/forum-parser.js';
import type { LocalSearchIndex } from '../src/search-index.js';
const home = 'https://www.unknowncheats.me/forum/';
const snap = (url: string, html: string) => ({ url, html, title: 'Fixture', status: 200, fromCache: false, fetchedAt: new Date().toISOString() });
const post = '<table id="post1"><tr><td><div id="post_message_1">Evidence</div></td></tr></table>';
test('F06 cross-thread pagination is rejected before merging or indexing', async () => {
  const indexed: unknown[][] = [];
  const client = new ForumClient({ read: async (url: string) => url.includes('page=2') ? snap(home + 'game/456-other.html?page=2', '<div class="pagenav">Page 2 of 2</div>' + post) : snap(url, '<div class="pagenav">Page 1 of 2</div>' + post), search: async () => { throw Error('unused'); } }, { upsert: async (docs: unknown[]) => { indexed.push(docs); } } as unknown as LocalSearchIndex);
  const result = await client.readThread({ url: home + 'game/123-topic.html' });
  assert.equal(result.coverage.requestedPagesComplete, false);
  assert.equal(result.coverage.errors[0]?.error.code, 'SOURCE_MISMATCH');
  assert.equal(indexed[0]?.length, 1);
  const wrong = new ForumClient({ read: async () => snap(home + 'game/456-other.html', post), search: async () => { throw Error('unused'); } }, {} as LocalSearchIndex);
  await assert.rejects(wrong.readThread({ url: home + 'game/123-topic.html' }), { code: 'SOURCE_MISMATCH' });
});
test('F07 generic board/profile/file shells fail while explicit empty boards remain valid', async () => {
  let reads = 0;
  const client = new ForumClient({ read: async (url: string) => { reads++; return snap(url, '<h1>Ordinary HTML</h1><p>No data</p>'); }, search: async () => { throw Error('unused'); } }, {} as LocalSearchIndex);
  await assert.rejects(client.userProfile(home + 'index.php'), { code: 'INVALID_URL' });
  assert.equal(reads, 0);
  await assert.rejects(client.browseSubforum({ subforum: 'game' }), { code: 'PARSE_ERROR' });
  await assert.rejects(client.attachmentInfo(home + 'downloads.php?do=file&id=19'), { code: 'PARSE_ERROR' });
  assert.throws(() => parseUser('<h1>Forum</h1><p>Total Posts: 3999999</p>', home + 'members/9.html'), { code: 'PARSE_ERROR' });
  const empty = new ForumClient({ read: async (url: string) => snap(url, '<div id="threadslist">There are no threads in this forum.</div>'), search: async () => { throw Error('unused'); } }, {} as LocalSearchIndex);
  assert.equal((await empty.browseSubforum({ subforum: 'game' })).coverage.complete, true);
});
test('F08 profile fields and display name exclude interface decorations', () => {
  const html = '<table><tr><td>User Name:</td><td>Password:</td></tr></table><div id="profile_main"><h1 id="username">Writer <span class="status">Writer is offline</span></h1><dl><dt>Posts:</dt><dd>123</dd><dt>Join Date:</dt><dd>June 2020</dd></dl></div><p>Total Posts: 3999999</p>';
  const result = parseUser(html, home + 'members/9.html');
  assert.equal(result.name, 'Writer'); assert.equal(result.postCount, 123); assert.equal(result.fields['User Name'], undefined);
});
test('F08 file fields are scoped to file metadata rather than sidebar rows', () => {
  const html = '<h1>Example file</h1><table><tr><td>User Name:</td><td>Password:</td></tr></table><table><tr><td>Top Download</td><td>999</td></tr></table><table><tr><td>File Name:</td><td>Example file</td><td></td></tr><tr><td>Author:</td><td>Writer</td></tr><tr><td>SHA256:</td><td>abc123</td></tr><tr><td>Description</td></tr><tr><td>Passive file description</td></tr></table>';
  const result = parseDownload(html, home + 'downloads.php?do=file&id=19');
  assert.deepEqual(result.fields, { Author: 'Writer', SHA256: 'abc123' });
});
test('F12 malformed exact-post markers never fall back to unrelated posts', async () => {
  let calls = 0;
  const client = new ForumClient({ read: async (url: string) => { calls++; return snap(url, post); }, search: async () => { throw Error('unused'); } }, {} as LocalSearchIndex);
  for (const suffix of ['showthread.php?p=1#post2', 'game/123-topic.html#postbogus', 'showthread.php?p=1&p=1']) await assert.rejects(client.readPost(home + suffix), { code: 'INVALID_URL' });
  assert.equal(calls, 0);
});

test('F07 plausible labels alone cannot manufacture a verified profile or file', () => {
  assert.throws(() => parseUser('<h1>Forum</h1><dl><dt>Posts:</dt><dd>3999999</dd></dl>', home + 'members/9.html'), { code: 'PARSE_ERROR' });
  assert.throws(() => parseDownload('<h1>Forum</h1><table><tr><td>Author:</td><td>Sidebar</td></tr></table>', home + 'downloads.php?do=file&id=19'), { code: 'PARSE_ERROR' });
});

test('F08 observed classic profile and file template retain scoped native fields', () => {
  const profile = '<div id="main_userinfo"><div id="username_box"><h1><span style="color:red">DrWhat</span><span class="smallfont">DrWhat is offline</span></h1></div></div><div id="stats"><dl><dt>Join Date</dt><dd>12th April 2013</dd><dt>Total Posts</dt><dd>2,796</dd></dl></div><table><tr><td>User Name:</td><td>Password:</td></tr></table>';
  const user = parseUser(profile, home + 'members/398315.html'); assert.equal(user.name, 'DrWhat'); assert.equal(user.postCount, 2796); assert.equal(user.fields['User Name'], undefined);
  const file = '<table><tr><td>File Name:</td><td>Example</td><td></td></tr><tr><td>Author:</td><td>Writer</td></tr><tr><td>Description</td></tr><tr><td>Passive description</td></tr></table>';
  assert.equal(parseDownload(file, home + 'downloads.php?do=file&id=19').description, 'Passive description');
});

test('F06 exact post reads retain explicit thread coordinates while numeric posts may resolve their thread', async () => {
  const client = new ForumClient({ read: async () => snap(home + 'game/456-other.html', post), search: async () => { throw Error('unused'); } }, {} as LocalSearchIndex);
  await assert.rejects(client.readPost(home + 'game/123-topic.html'), { code: 'SOURCE_MISMATCH' });
  await assert.rejects(client.readPost(home + 'showthread.php?t=123&p=1'), { code: 'SOURCE_MISMATCH' });
  assert.equal((await client.readPost('1')).posts[0]?.id, 1);
});
