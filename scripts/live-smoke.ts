import assert from 'node:assert/strict';
import { BrowserSession } from '../src/browser.js';
import { loadConfig } from '../src/config.js';
import { errorResult } from '../src/errors.js';
import { parseForumIndex, parseSubforum, parseThread } from '../src/forum-parser.js';
import { setTimeout as delay } from 'node:timers/promises';

const session = new BrowserSession(loadConfig());
const result: Record<string, unknown> = { startedAt: new Date().toISOString(), transport: 'installed Chrome / CDP', challengeBypass: false };
async function read(url: string) {
  try { return await session.read(url, true); }
  catch (error) {
    if (process.argv.includes('--interactive') && errorResult(error).code === 'CHALLENGE_REQUIRED') {
      console.error(`Manual verification required in the dedicated Chrome window: ${url}`);
      const deadline = Date.now() + 600_000;
      while (Date.now() < deadline) {
        if ((await session.status()).state === 'ready') return session.read(url, true);
        await delay(1000);
      }
    }
    throw error;
  }
}
try {
  const home = await read('https://www.unknowncheats.me/forum/');
  result.session = await session.status();
  const directory = parseForumIndex(home.html, home.url);
  assert(directory.forums.length > 0, 'The real forum directory must contain subforums');
  result.directory = { url: home.url, status: home.status, forums: directory.forums.length, fetchedAt: home.fetchedAt };
  const board = directory.forums.find(forum => /programming for beginners|counter.strike\s*2|other fps games/i.test(forum.title)) ?? directory.forums[0]!;
  const boardPage = await read(board.url);
  const listing = parseSubforum(boardPage.html, boardPage.url);
  assert(listing.threads.length > 0, 'The live subforum must contain thread links');
  result.subforum = { url: boardPage.url, threads: listing.threads.length, pagination: listing.pagination };
  const threadPage = await read(listing.threads[0]!.url);
  const thread = parseThread(threadPage.html, threadPage.url);
  assert(thread.posts.length > 0, 'The live thread must contain parsed posts');
  result.thread = { url: threadPage.url, posts: thread.posts.length, pagination: thread.pagination };
  result.ok = true;
} catch (error) {
  result.ok = false;
  result.error = errorResult(error);
  process.exitCode = 1;
} finally {
  await session.close();
  console.log(JSON.stringify({ ...result, completedAt: new Date().toISOString() }, null, 2));
}
