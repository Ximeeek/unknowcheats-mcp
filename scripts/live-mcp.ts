import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

type Envelope = { ok: boolean; data?: Record<string, any>; error?: { code: string; message: string } };
const client = new Client({ name: 'unknowncheats-live-validation', version: '0.1.0' });
const transport = new StdioClientTransport({
  command: process.execPath, args: [path.resolve('dist/cli.js'), 'serve'], stderr: 'inherit',
  env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith('UC_') && entry[1] !== undefined)),
});
const summary: Record<string, unknown> = { startedAt: new Date().toISOString() };
process.once('SIGINT', () => { void client.close(); });
process.once('SIGTERM', () => { void client.close(); });

async function call(name: string, args: Record<string, unknown> = {}): Promise<Envelope> {
  const deadline = Date.now() + 600_000;
  while (true) {
    const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
    const envelope = result.structuredContent as Envelope;
    if (envelope.ok || envelope.error?.code !== 'CHALLENGE_REQUIRED' || !process.argv.includes('--interactive')) return envelope;
    console.error(`Complete ordinary site verification in the dedicated Chrome window for ${name}.`);
    while (Date.now() < deadline) {
      await delay(1000);
      const status = (await client.callTool({ name: 'session_status', arguments: {} })).structuredContent as Envelope;
      if (status.data?.state === 'login_required') return { ok: false, error: { code: 'LOGIN_REQUIRED', message: 'Verification completed; this forum function requires a signed-in account.' } };
      if (status.data?.state === 'not_started') throw new Error('The verification window was closed before this operation finished');
      if (status.data?.state === 'ready') break;
    }
    if (Date.now() >= deadline) throw new Error('Manual verification timeout');
  }
}

try {
  await client.connect(transport);
  summary.tools = (await client.listTools()).tools.length;
  const directory = await call('list_subforums', { limit: 150, fresh: true });
  assert(directory.ok, JSON.stringify(directory.error));
  assert(directory.data!.forums.length > 0);
  summary.directory = { forums: directory.data!.forums.length, url: directory.data!.url };
  const listing = await call('browse_subforum', { subforum: 'other-fps-games', maxPages: 1, limit: 5, fresh: true });
  assert(listing.ok, JSON.stringify(listing.error));
  assert(listing.data!.threads.length > 0);
  summary.listing = { returnedThreads: listing.data!.threads.length, pages: listing.data!.coverage.pagesFetched.length };
  const thread = await call('read_thread', { url: 'https://www.unknowncheats.me/forum/other-fps-games/178856-dead-daylight.html', page: 1, maxPosts: 2, maxContentChars: 500 });
  assert(thread.ok, JSON.stringify(thread.error));
  assert.equal(thread.data!.posts.length, 2);
  assert.equal(thread.data!.coverage.requestedPagesComplete, true);
  summary.thread = { returnedPosts: thread.data!.posts.length, observedPosts: thread.data!.coverage.postsAvailableOnRequestedPages, completeRequestedPage: true };
  const indexed = await call('search_index', { query: 'Dead', limit: 3 });
  assert(indexed.ok && indexed.data!.totalMatches > 0);
  summary.offlineSearch = { matches: indexed.data!.totalMatches };
  // Native/member search is optional in the public-read smoke test. Do not
  // request another verification just to establish account-only permissions.
  const search = (await client.callTool({ name: 'search_forum', arguments: { query: 'Rob Run', titleOnly: true, maxPages: 1, limit: 5 } }, undefined, { timeout: 180_000 })).structuredContent as Envelope;
  summary.nativeSearch = search.ok ? { ok: true, method: search.data!.method, results: search.data!.results.length, errors: search.data!.coverage.errors } : { ok: false, error: search.error };
  summary.ok = true;
} catch (error) {
  summary.ok = false;
  summary.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  await client.close();
  console.log(JSON.stringify({ ...summary, completedAt: new Date().toISOString() }, null, 2));
}
