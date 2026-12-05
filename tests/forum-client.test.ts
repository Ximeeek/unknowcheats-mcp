import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { ForumClient } from '../src/forum-client.js';
import { ForumError } from '../src/errors.js';
import { LocalSearchIndex } from '../src/search-index.js';
import type { PageSnapshot } from '../src/browser.js';

const base = 'https://www.unknowncheats.me/forum/test-game/123-example.html';
function fixture(page: number, total = 6, postCount = 1) {
  const posts = Array.from({ length: postCount }, (_, index) => {
    const id = postCount === 1 ? page : page * 100 + index;
    return `<table id="post${id}"><tr><td class="thead">Today, 10:00 AM</td></tr><tr><td><a class="bigusername" href="/forum/members/22.html">Researcher</a><div id="post_message_${id}">Observed hardware identifier <pre class="language-cpp">int sample = ${page};</pre></div></td></tr></table>`;
  }).join('');
  return `<title>Example thread</title><div class="pagenav">Page ${page} of ${total}</div>${posts}`;
}

async function harness(failurePage?: number, postCount = 1) {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-client-test-'));
  const calls: number[] = [];
  const browser = {
    read: async (url: string): Promise<PageSnapshot> => {
      const page = Number(new URL(url).searchParams.get('page') ?? url.match(/-(\d+)\.html$/)?.[1] ?? 1);
      calls.push(page);
      if (page === failurePage) throw new ForumError('CHALLENGE_REQUIRED', 'Manual verification required.');
      return { url, html: fixture(page, 6, postCount), title: 'Example thread', status: 200, fromCache: false, fetchedAt: '2026-12-05T00:00:00.000Z' };
    },
    search: async (): Promise<PageSnapshot> => { throw new Error('Not used'); },
  };
  return { directory, calls, client: new ForumClient(browser, new LocalSearchIndex(path.join(directory, 'index.json'))) };
}

test('current thread reads first and latest three pages with source evidence and persistent indexing', async () => {
  const h = await harness();
  try {
    const result = await h.client.readThread({ url: base });
    assert.deepEqual(h.calls, [1, 4, 5, 6]);
    assert.equal(result.coverage.recentPagesComplete, true);
    assert.deepEqual(result.coverage.pagesFetched.map(page => page.page), [1, 4, 5, 6]);
    assert.equal(result.posts[0]?.author, 'Researcher');
    assert.equal(result.posts[0]?.codeBlocks[0]?.code, 'int sample = 6;');
    const indexed = await h.client.index.search('hardware identifier');
    assert.equal(indexed.totalMatches, 4);
    assert.equal(indexed.results[0]?.fetchedAt, '2026-12-05T00:00:00.000Z');
  } finally { await rm(h.directory, { recursive: true, force: true }); }
});

test('catalog filters and paginates observed categories/boards without crawling thread pages', async () => {
  const calls: string[] = [];
  const browser = { read: async (url: string): Promise<PageSnapshot> => {
    calls.push(url);
    return { url, html: '<table><tr><td class="tcat"><img id="collapseimg_forumbit_1">Games</td></tr><tbody id="collapseobj_forumbit_1"><tr><td id="f2"><a href="game/">Game</a><a href="child/">Child</a></td></tr></tbody></table>', title: 'Directory', status: 200, fromCache: false, fetchedAt: '2026-12-05T00:00:00.000Z' };
  }, search: async (): Promise<PageSnapshot> => { throw new Error('Must not search'); } };
  const client = new ForumClient(browser, {} as LocalSearchIndex);
  const first = await client.forumCatalog({ kind: 'forum', limit: 1 });
  assert.equal(first.totalVisible, 3);
  assert.equal(first.totalMatches, 2);
  assert.equal(first.nextOffset, 1);
  assert.equal(first.nodes[0]?.title, 'Game');
  const second = await client.forumCatalog({ kind: 'forum', limit: 1, offset: first.nextOffset });
  assert.equal(second.nodes[0]?.parentKey, first.nodes[0]?.key);
  assert.equal(second.nextOffset, undefined);
  assert.deepEqual(calls, ['https://www.unknowncheats.me/forum/', 'https://www.unknowncheats.me/forum/']);
  assert.equal(first.coverage.recursivelyExpanded, false);
});

test('browse_subforum returns child boards on a category-only page using the same read', async () => {
  let reads = 0;
  const browser = { read: async (url: string): Promise<PageSnapshot> => {
    reads++;
    return { url, html: '<title>Parent board</title><table><tr><td id="f4"><a href="../child/">Child board</a></td></tr></table>', title: 'Parent board', status: 200, fromCache: false, fetchedAt: '2026-12-05T00:00:00.000Z' };
  }, search: async (): Promise<PageSnapshot> => { throw new Error('Must not search'); } };
  const result = await new ForumClient(browser, {} as LocalSearchIndex).browseSubforum({ subforum: 'parent' });
  assert.equal(result.threads.length, 0);
  assert.equal(result.subforums[0]?.title, 'Child board');
  assert.equal(reads, 1);
});

test('search continuation reads saved result pages and never submits another form', async () => {
  const calls: string[] = [];
  const browser = { read: async (url: string): Promise<PageSnapshot> => {
    calls.push(url);
    const page = Number(new URL(url).searchParams.get('page') ?? 1);
    return { url, html: `<table><tr><td id="td_threadtitle_${page}"><a href="/forum/game/${page}-topic.html">Topic ${page}</a></td></tr></table><div class="pagenav">Page ${page} of 2${page === 1 ? '<a href="search.php?searchid=123&page=2">2</a>' : ''}</div>`, title: 'Search', status: 200, fromCache: false, fetchedAt: '2026-12-05T00:00:00.000Z' };
  }, search: async (): Promise<PageSnapshot> => { throw new Error('Must not submit a search'); } };
  const client = new ForumClient(browser, {} as LocalSearchIndex);
  const result = await client.continueSearch({ url: 'https://www.unknowncheats.me/forum/search.php?searchid=123', maxPages: 2 });
  assert.equal(result.method, 'existing_search_results');
  assert.equal(result.results.length, 2);
  assert.equal(result.coverage.complete, true);
  assert.equal(calls.length, 2);
  await assert.rejects(client.continueSearch({ url: base }), error => (error as ForumError).code === 'INVALID_URL');
  await assert.rejects(client.continueSearch({ url: 'https://www.unknowncheats.me/forum/search.php?do=process&searchid=123' }), error => (error as ForumError).code === 'INVALID_URL');
  assert.equal(calls.length, 2, 'Invalid continuation URLs are rejected before any request');
});

test('expired saved searches return an actionable error without inferring empty results', async () => {
  const browser = { read: async (url: string): Promise<PageSnapshot> => ({ url, html: '<div class="standard_error">Search results have expired.</div>', title: 'Forum', status: 200, fromCache: false, fetchedAt: '2026-12-05T00:00:00.000Z' }), search: async (): Promise<PageSnapshot> => { throw new Error('Must not search'); } };
  await assert.rejects(new ForumClient(browser, {} as LocalSearchIndex).continueSearch({ url: 'https://www.unknowncheats.me/forum/search.php?searchid=123' }), error => (error as ForumError).code === 'SEARCH_RESULTS_UNAVAILABLE');
});

test('continuation rejects pagination into another search before reading it', async () => {
  let reads = 0;
  const browser = { read: async (url: string): Promise<PageSnapshot> => {
    reads++;
    return { url, html: '<table><tr><td id="td_threadtitle_1"><a href="game/1-topic.html">Topic</a></td></tr></table><div class="pagenav">Page 1 of 2<a href="search.php?searchid=999&page=2">2</a></div>', title: 'Search', status: 200, fromCache: false, fetchedAt: '2026-12-05T00:00:00.000Z' };
  }, search: async (): Promise<PageSnapshot> => { throw new Error('Must not search'); } };
  const result = await new ForumClient(browser, {} as LocalSearchIndex).continueSearch({ url: 'https://www.unknowncheats.me/forum/search.php?searchid=123', maxPages: 2 });
  assert.equal(reads, 1);
  assert.equal(result.coverage.complete, false);
  assert.equal((result.coverage.errors[0] as { code: string }).code, 'INVALID_URL');
});

test('board-title scans reject native-only filters before fetching rather than ignoring them', async () => {
  const browser = { read: async (): Promise<PageSnapshot> => { throw new Error('Must not read'); }, search: async (): Promise<PageSnapshot> => { throw new Error('Must not search'); } };
  const client = new ForumClient(browser, {} as LocalSearchIndex);
  for (const filter of [{ author: 'Writer' }, { titleOnly: false }, { sortBy: 'lastpost' }]) {
    await assert.rejects(client.searchForum({ subforum: 'game', query: 'Example', ...filter }), error => (error as ForumError).code === 'SEARCH_FILTER_UNSUPPORTED');
  }
});

test('default post budget retains all latest pages before the old first-page posts', async () => {
  const h = await harness(undefined, 20);
  try {
    const result = await h.client.readThread({ url: base });
    assert.equal(result.posts.length, 60);
    assert.equal(result.posts[0]?.page, 6);
    assert.deepEqual(result.coverage.postsReturnedByPage, { 1: 0, 4: 20, 5: 20, 6: 20 });
    assert.equal(result.coverage.outputTruncated, true);
    assert.equal(result.coverage.recentPagesComplete, true);
  } finally { await rm(h.directory, { recursive: true, force: true }); }
});

test('partial current-page read never reports recent coverage complete after a challenge', async () => {
  const h = await harness(5);
  try {
    const result = await h.client.readThread({ url: base });
    assert.deepEqual(h.calls, [1, 4, 5]);
    assert.equal(result.coverage.recentPagesComplete, false);
    assert.equal(result.coverage.requestedPagesComplete, false);
    assert.equal(result.coverage.errors[0]?.error.code, 'CHALLENGE_REQUIRED');
    assert.deepEqual(result.coverage.missingPages, [5, 6]);
    assert.deepEqual(result.coverage.pagesFetched.map(page => page.page), [1, 4]);
  } finally { await rm(h.directory, { recursive: true, force: true }); }
});

test('explicit page returns only the requested page and does not claim latest coverage', async () => {
  const h = await harness();
  try {
    const result = await h.client.readThread({ url: base, page: 2 });
    assert.deepEqual(h.calls, [1, 2]);
    assert.equal(result.posts.length, 1);
    assert.equal(result.posts[0]?.id, 2);
    assert.equal(result.coverage.recentPagesComplete, null);
    assert.deepEqual(result.coverage.requestedPages, [2]);
  } finally { await rm(h.directory, { recursive: true, force: true }); }
});

test('content limits and code extraction retain source post references', async () => {
  const h = await harness();
  try {
    const result = await h.client.extractCode({ url: base, recentPages: 0, maxBlocks: 1 });
    assert.equal(result.blocks.length, 1);
    assert.equal(result.blocks[0]?.sourceUrl, `${base}#post1`);
    assert.equal(result.blocks[0]?.postId, 1);
    assert.deepEqual(h.calls, [1]);
  } finally { await rm(h.directory, { recursive: true, force: true }); }
});
