import test from 'node:test';
import assert from 'node:assert/strict';
import { ForumClient } from '../src/forum-client.js';
import { forumUrl, threadIdentity } from '../src/urls.js';
import { boundOutput } from '../src/server.js';
import type { PageSnapshot } from '../src/browser.js';
import type { LocalSearchIndex } from '../src/search-index.js';

const home = 'https://www.unknowncheats.me/forum/';
const snap = (url: string, html: string): PageSnapshot => ({ url, html, title: 'Fixture', status: 200, fromCache: false, fetchedAt: new Date().toISOString() });
const row = (id: number, title = `Topic ${id}`, url = `${home}kernel/${id}-topic.html`) => `<tr><td id="td_threadtitle_${id}"><a href="${url}">${title}</a></td></tr>`;
const listing = (count: number) => `<div class="pagenav">Page 1 of 1</div><table>${Array.from({ length: count }, (_, index) => row(index + 1)).join('')}</table>`;
function client(read: (url: string) => Promise<PageSnapshot>, search = async (): Promise<PageSnapshot> => { throw new Error('Native search must not run'); }) {
  return new ForumClient({ read, search }, {} as LocalSearchIndex);
}

test('D06 catalog rejects generic shells and contradictory resolved/canonical board identities', async () => {
  await assert.rejects(client(async url => snap(url, '<h1>Custom notice</h1><p>No forum records.</p>')).forumCatalog({ root: 'kernel' }), { code: 'PARSE_ERROR' });
  const children = '<table><tr><td id="f9"><a href="other-child/">Other child</a></td></tr></table>';
  await assert.rejects(client(async () => snap(home + 'other/', children)).forumCatalog({ root: 'kernel' }), { code: 'SOURCE_MISMATCH' });
  await assert.rejects(client(async url => snap(url, `<link rel="canonical" href="${home}other/">${children}`)).forumCatalog({ root: 'kernel' }), { code: 'SOURCE_MISMATCH' });
  await assert.rejects(client(async () => snap(home + 'other/', `<link rel="canonical" href="${home}kernel/">${children}`)).forumCatalog({ root: 'kernel' }), { code: 'SOURCE_MISMATCH' });
});

test('D06 independently selected numeric redirects and real zero-child leaf listings succeed', async () => {
  const leaf = `<link rel="canonical" href="${home}kernel/"><div id="forumjump"><select name="f"><option value="42" selected>Kernel</option></select></div>${listing(2)}`;
  const result = await client(async () => snap(home + 'kernel/', leaf)).forumCatalog({ root: '42' });
  assert.equal(result.totalVisible, 0);
  assert.equal(result.coverage.completeForPage, true);
  assert.equal(result.root, home + 'forumdisplay.php?f=42');
  await assert.rejects(client(async () => snap(home + 'kernel/', leaf.replace('value="42"', 'value="43"'))).forumCatalog({ root: '42' }), { code: 'SOURCE_MISMATCH' });
  await assert.rejects(client(async () => snap(home + 'kernel/', leaf.replace(/<div id="forumjump">.*?<\/div>/, ''))).forumCatalog({ root: '42' }), { code: 'SOURCE_MISMATCH' });
  const empty = await client(async url => snap(url, '<div id="threadslist">There are no threads in this forum.</div>')).forumCatalog({ root: 'kernel' });
  assert.deepEqual(empty.nodes, []);
});

test('D08 listing windows disclose zero/below/at/above limits without changing page completeness', async () => {
  for (const count of [0, 1, 2, 3]) {
    const html = count ? listing(count) : '<div id="threadslist">There are no threads in this forum.</div>';
    const result = await client(async url => snap(url, html)).browseSubforum({ subforum: 'kernel', limit: 2 });
    assert.equal(result.coverage.complete, true);
    assert.equal(result.coverage.returnedCount, Math.min(count, 2));
    assert.equal(result.coverage.omittedCount, Math.max(0, count - 2));
    assert.equal(result.coverage.outputTruncated, count > 2);
    assert.equal(Boolean(result.coverage.continuation), count > 2);
  }
});

test('D08 maximum-limit listing continuation recovers every result, handles duplicates and detects changed snapshots', async () => {
  let html = listing(205);
  const c = client(async url => snap(url, html));
  let result = await c.browseSubforum({ subforum: 'kernel', limit: 100 });
  const ids = result.threads.map(thread => thread.id);
  while (result.coverage.continuation) {
    result = await c.browseSubforum(result.coverage.continuation.arguments);
    ids.push(...result.threads.map(thread => thread.id));
  }
  assert.equal(ids.length, 205);
  assert.equal(new Set(ids).size, 205);
  assert.equal(result.coverage.remainingCount, 0);
  const first = await c.browseSubforum({ subforum: 'kernel', limit: 1 });
  html = listing(206);
  await assert.rejects(c.browseSubforum(first.coverage.continuation!.arguments), { code: 'SNAPSHOT_CHANGED' });
  await assert.rejects(c.browseSubforum({ subforum: 'kernel', outputOffset: 1 }), { code: 'INVALID_CONTINUATION' });
  html = `<table>${row(1)}${row(1)}${row(2)}</table>`;
  assert.equal((await c.browseSubforum({ subforum: 'kernel' })).matchesOnScannedPages, 2);
});

test('D08 multi-page scope fingerprint preserves native saved-search continuation without new submissions', async () => {
  let submissions = 0;
  const saved = home + 'search.php?searchid=12';
  const read = async (url: string) => {
    const page = new URL(url).searchParams.get('page') === '2' ? 2 : 1;
    const html = `<div class="pagenav">Page ${page} of 2${page === 1 ? '<a href="search.php?searchid=12&page=2">2</a>' : ''}</div><table>${page === 1 ? row(1) + row(2) : row(2, 'Duplicate alias', home + 'showthread.php?t=2') + row(3) + row(4)}</table>`;
    return snap(url, html);
  };
  const c = client(read, async () => { submissions++; return read(saved); });
  const first = await c.searchForum({ query: 'Topic', maxPages: 2, limit: 1 });
  assert.equal(first.matchesOnFetchedPages, 4);
  assert.equal(first.coverage.complete, true);
  assert.equal(first.coverage.outputTruncated, true);
  assert.equal(first.coverage.continuation?.tool, 'continue_search');
  const second = await c.continueSearch(first.coverage.continuation!.arguments);
  assert.equal(second.results[0]?.id, 2);
  assert.equal(second.coverage.snapshotId, first.coverage.snapshotId);
  assert.equal(submissions, 1);
  const third = await c.continueSearch(second.coverage.continuation!.arguments);
  assert.equal(third.results[0]?.id, 3);
  const fourth = await c.continueSearch(third.coverage.continuation!.arguments);
  assert.equal(fourth.results[0]?.id, 4);
  assert.equal(fourth.coverage.continuation, undefined);
});

test('D08 title-scan continuation uses listing tool and native offsets never resubmit searches', async () => {
  let submissions = 0;
  const c = client(async url => snap(url, listing(5)), async () => { submissions++; return snap(home + 'search.php?searchid=12', listing(5)); });
  const first = await c.searchForum({ query: 'Topic', subforum: 'kernel', limit: 1 });
  assert.equal(first.coverage.continuation?.tool, 'browse_subforum');
  const next = await c.browseSubforum(first.coverage.continuation!.arguments as { subforum: string; outputOffset: number; snapshotId: string });
  assert.equal(next.threads[0]?.id, 2);
  await assert.rejects(c.searchForum({ query: 'Topic', outputOffset: 1, snapshotId: first.coverage.snapshotId }), { code: 'INVALID_CONTINUATION' });
  assert.equal(submissions, 0);
});

test('D09 description windows disclose boundaries and recover complete Unicode source', async () => {
  const url = home + 'downloads.php?do=file&id=19';
  for (const description of ['a'.repeat(10_000), 'a'.repeat(10_001), 'a'.repeat(9_999) + '😀' + 'e\u0301'.repeat(6)]) {
    const c = client(async request => snap(request, `<div class="download-description">${description}</div>`));
    let result = await c.attachmentInfo(url);
    assert.equal(result.descriptionCoverage.originalCharacters, description.length);
    assert.equal(result.descriptionCoverage.returnedCharacters, result.description.length);
    assert.equal(result.descriptionCoverage.truncated, description.length > 10_000);
    let recovered = result.description;
    while (result.descriptionCoverage.nextOffset !== undefined) {
      result = await c.attachmentInfo(url, result.descriptionCoverage.nextOffset);
      recovered += result.description;
    }
    assert.equal(recovered, description);
    assert.equal(recovered.isWellFormed(), true);
    assert.equal(result.downloaded, false);
  }
});

test('D09 aggregate response budget updates field-level returned length and recovery offset', async () => {
  const url = home + 'downloads.php?do=file&id=19';
  const result = await client(async request => snap(request, '<div class="download-description">' + 'a'.repeat(9_999) + '😀tail</div>')).attachmentInfo(url);
  const bounded = boundOutput(result, 20);
  const data = bounded.data as typeof result;
  assert.equal(bounded.contentTruncated, true);
  assert.equal(data.descriptionCoverage.returnedCharacters, 20);
  assert.equal(data.descriptionCoverage.nextOffset, 20);
  assert.equal(data.descriptionCoverage.recovery.arguments?.descriptionOffset, 20);
  assert.equal(data.description.isWellFormed(), true);
});

test('D12 rewritten thread/member IDs reject zero and unsafe coordinates before fetching', async () => {
  let reads = 0;
  const c = client(async url => { reads++; return snap(url, listing(1)); });
  for (const id of ['0', '00', '9007199254740992', '9007199254740993', '99999999999999999999999999999999999999']) {
    const url = `${home}kernel/${id}-topic.html`;
    assert.throws(() => forumUrl(url), { code: 'INVALID_URL' });
    assert.throws(() => threadIdentity(url), { code: 'INVALID_URL' });
    await assert.rejects(c.readThread({ url }), { code: 'INVALID_URL' });
    await assert.rejects(c.userProfile(home + `members/${id}.html`), { code: 'INVALID_URL' });
  }
  assert.equal(reads, 0);
  assert.equal(threadIdentity(home + 'kernel/9007199254740991-topic.html'), Number.MAX_SAFE_INTEGER);
  assert.equal(threadIdentity(home + 'kernel/%31%32%33-topic.html'), 123);
  assert.throws(() => threadIdentity(home + 'kernel/%39007199254740993-topic.html'), { code: 'INVALID_URL' });
});
