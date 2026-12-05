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
