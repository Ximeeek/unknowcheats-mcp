import test from 'node:test';
import assert from 'node:assert/strict';
import { ForumClient } from '../src/forum-client.js';
import type { LocalSearchIndex } from '../src/search-index.js';
const url = 'https://www.unknowncheats.me/forum/game/123-topic.html';
function client(html: string) { return new ForumClient({ read: async () => ({ url, html, title: 'Fixture', status: 200, fetchedAt: new Date().toISOString(), fromCache: false }), search: async () => { throw Error('unused'); } }, { upsert: async () => ({}) } as unknown as LocalSearchIndex); }
const wrap = (html: string) => '<div class="pagenav">Page 1 of 1</div><article id="post1"><div id="post_message_1">' + html + '</div></article>';
test('F09 all quote, code and link caps contribute to aggregate coverage', async () => {
  const quotes = Array.from({ length: 8 }, () => '<blockquote>' + 'q'.repeat(2500) + '</blockquote>').join('');
  const code = Array.from({ length: 15 }, (_, n) => '<pre>sample' + n + '</pre>').join('');
  const links = Array.from({ length: 35 }, (_, n) => '<a href="https://example.com/' + n + '">reference</a>').join('');
  const result = await client(wrap(quotes + code + links)).readThread({ url, recentPages: 0 });
  const p = result.posts[0]!;
  assert.equal(p.omissions.quotesAvailable, 8); assert.equal(p.omissions.quotesOmitted, 2); assert.equal(p.omissions.quotesShortened, 6);
  assert.equal(p.omissions.codeBlocksAvailable, 15); assert.equal(p.omissions.codeBlocksOmitted, 3);
  assert.equal(p.omissions.linksOmitted, 5); assert.equal(result.coverage.outputTruncated, true);
});
test('F09 code continuation recovers blocks beyond the normal per-post cap', async () => {
  const c = client(wrap(Array.from({ length: 15 }, (_, n) => '<pre>sample' + n + '</pre>').join('')));
  const first = await c.extractCode({ url, recentPages: 0, maxBlocks: 12 });
  assert.equal(first.blocksAvailable, 15); assert.equal(first.nextBlockOffset, 12);
  const last = await c.extractCode({ url, recentPages: 0, maxBlocks: 12, blockOffset: first.nextBlockOffset });
  assert.deepEqual([...first.blocks, ...last.blocks].map(b => b.code), Array.from({ length: 15 }, (_, n) => 'sample' + n));
  assert.equal(last.nextBlockOffset, undefined);
});
