import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

type Node = { key: string; kind: 'category' | 'forum'; title: string; url?: string; parentKey?: string };
type Envelope = { ok: boolean; data?: Record<string, any>; error?: { code: string; message: string; details?: { retryAfterSeconds?: number } } };
const client = new Client({ name: 'catalog-headless-live-validation', version: '1.0.0' });
const transport = new StdioClientTransport({
  command: process.execPath, args: [path.resolve('dist/cli.js'), 'serve'], stderr: 'inherit',
  env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith('UC_') && entry[1] !== undefined)),
});
const summary: Record<string, unknown> = { startedAt: new Date().toISOString() };
let stage = 'connect';

async function call(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
  stage = name;
  let result = (await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })).structuredContent as Envelope;
  if (!result.ok && result.error?.code === 'RATE_LIMITED' && process.argv.includes('--wait-rate-limit')) {
    const seconds = result.error.details?.retryAfterSeconds ?? 60;
    assert(Number.isFinite(seconds) && seconds > 0 && seconds <= 120, 'The requested cooldown exceeds this bounded live test');
    console.log(JSON.stringify({ stage: name, rateLimitWaitSeconds: seconds }));
    await delay(Math.ceil(seconds * 1000) + 1000);
    result = (await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })).structuredContent as Envelope;
  }
  assert(result.ok, JSON.stringify(result.error));
  return result.data!;
}

try {
  await client.connect(transport);
  summary.tools = (await client.listTools()).tools.length;
  const session = await call('open_session', { url: 'https://www.unknowncheats.me/forum/' });
  assert.equal(session.state, 'ready');
  if (process.argv.includes('--require-headless')) assert.equal(session.headless, true);
  if (process.argv.includes('--require-login')) assert.equal(session.authenticated, true);
  summary.session = { headless: session.headless, authenticated: session.authenticated, browserEngine: session.browserEngine };

  const catalog = await call('forum_catalog', { fresh: true });
  assert(catalog.categories > 0 && catalog.forums > 0);
  assert.equal(catalog.truncated, false);
  const nodes = catalog.nodes as Node[];
  const keys = new Set(nodes.map(node => node.key));
  assert(nodes.every(node => !node.parentKey || keys.has(node.parentKey)));
  assert(nodes.every(node => node.kind !== 'forum' || !/\/\d+[^/]*\.html/.test(node.url!)));
  summary.catalog = { categories: catalog.categories, forums: catalog.forums, visibleNodes: catalog.totalVisible, inlineChildren: nodes.filter(node => node.parentKey?.startsWith('https:')).length, completeForPage: catalog.coverage.completeForPage };
  const categories = await call('forum_catalog', { kind: 'category' });
  assert(categories.nodes.every((node: Node) => node.kind === 'category'));
  summary.categoryNames = categories.nodes.map((node: Node) => node.title);
  const matching = await call('forum_catalog', { query: 'Rob Run' });
  assert(matching.nodes.some((node: Node) => node.kind === 'forum' && node.url?.includes('/rob-run/')));
  const board = await call('forum_catalog', { root: 'rob-run', fresh: true });
  summary.board = { root: board.root, visibleChildren: board.totalVisible, breadcrumbs: board.breadcrumbs.length };

  const search = await call('search_forum', { query: 'Rob Run', titleOnly: true, sortBy: 'lastpost', maxPages: 1, limit: 5 });
  assert.equal(search.method, 'forum_search_form');
  assert(search.matchesOnFetchedPages > 0);
  assert.deepEqual(search.coverage.errors, []);
  summary.search = { matchesOnPage: search.matchesOnFetchedPages, httpStatus: search.coverage.pagesFetched[0].httpStatus };
  assert(search.coverage.nextUrl);
  const continued = await call('continue_search', { url: search.coverage.nextUrl, maxPages: 1, limit: 5 });
  assert.equal(continued.method, 'existing_search_results');
  assert(continued.matchesOnFetchedPages > 0);
  assert.deepEqual(continued.coverage.errors, []);
  assert.equal(continued.coverage.pagesFetched[0].page, 2);
  summary.continuation = { page: 2, matchesOnPage: continued.matchesOnFetchedPages, httpStatus: continued.coverage.pagesFetched[0].httpStatus };
  const diagnostic = await call('diagnose');
  assert.equal(diagnostic.automaticVisibleFallback, false);
  summary.automaticVisibleFallback = diagnostic.automaticVisibleFallback;
  summary.ok = true;
} catch (error) {
  summary.ok = false;
  summary.stage = stage;
  summary.error = error instanceof Error ? error.message : 'Live validation failed';
  process.exitCode = 1;
} finally {
  await client.close();
  console.log(JSON.stringify({ ...summary, completedAt: new Date().toISOString() }, null, 2));
}
