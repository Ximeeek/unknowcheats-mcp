import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Explicit live acceptance. Reports contain counts/provenance, never post bodies or cookies.
type Check = { name: string; status: 'passed' | 'failed'; metadata?: Record<string, unknown>; code?: string };
const directory = await mkdtemp(path.join(tmpdir(), 'uc-html-solver-live-'));
const client = new Client({ name: 'uc-unattended-html-acceptance', version: '1.0.0' });
const transport = new StdioClientTransport({ command: process.execPath, args: [path.resolve('dist/cli.js'), 'serve'], stderr: 'pipe', env: {
  ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
  UC_TRANSPORT: 'solver', UC_HTML_SOLVER_URL: process.env.UC_HTML_SOLVER_URL || 'http://127.0.0.1:8191', UC_HEADLESS: 'true', UC_DATA_DIR: directory,
} });
let stderrBytes = 0, stage = 'initialization';
transport.stderr?.on('data', chunk => { stderrBytes += Buffer.byteLength(chunk); });
const checks: Check[] = [];
function passed(name: string, metadata: Record<string, unknown> = {}) { const check: Check = { name, status: 'passed', metadata }; checks.push(check); console.log(JSON.stringify(check)); }
async function call(name: string, args: Record<string, unknown> = {}) {
  stage = name;
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 });
  const payload = result.structuredContent as { ok: boolean; data: any; error?: { code: string } };
  if (!payload?.ok) throw Object.assign(new Error('Live tool failure'), { code: payload?.error?.code || 'MISSING_RESULT' });
  assert.equal(result.isError, undefined);
  return payload.data;
}
try {
  await client.connect(transport);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 23);
  passed('real MCP stdio discovery', { tools: tools.length });
  const initial = await call('session_status');
  assert.equal(initial.state, 'not_started'); assert.equal(initial.htmlSolver.configured, true);
  passed('normal browser remains unstarted before public reads');
  const catalog = await call('forum_catalog', { fresh: true });
  assert.ok(catalog.categories > 0 && catalog.forums > 0); assert.equal(catalog.transport, 'solver_html'); assert.equal(catalog.httpStatus, null);
  passed('actual native forum directory through unattended HTML', { categories: catalog.categories, forums: catalog.forums, visibleNodes: catalog.totalVisible, transport: catalog.transport, httpStatus: catalog.httpStatus });
  const board = catalog.nodes.find((node: any) => node.kind === 'forum' && node.url?.includes('/other-fps-games/'));
  assert.ok(board?.url);
  const listing = await call('browse_subforum', { subforum: board.url, maxPages: 1, limit: 5, fresh: true });
  assert.ok(listing.threads.length > 0); assert.equal(listing.coverage.pagesFetched[0].transport, 'solver_html');
  passed('live board listing', { threads: listing.threads.length, pages: listing.coverage.pagesFetched.length });
  const url = listing.threads[0].url;
  const thread = await call('read_thread', { url, page: 1, maxPosts: 2, maxContentChars: 200, fresh: true });
  assert.ok(thread.posts.length > 0); assert.equal(thread.coverage.requestedPagesComplete, true);
  assert.equal(thread.coverage.pagesFetched[0].transport, 'solver_html'); assert.equal(thread.coverage.pagesFetched[0].httpStatus, null);
  passed('attributable native thread page', { posts: thread.posts.length, completeRequestedPage: true, transport: thread.coverage.pagesFetched[0].transport });
  const postId = thread.posts[0].id;
  assert.ok(Number.isSafeInteger(postId) && postId > 0);
  const post = await call('read_post', { post: String(postId) });
  assert.ok(post.posts.some((item: any) => item.id === postId)); assert.equal(post.transport, 'solver_html');
  passed('exact live post lookup', { exactMessageVerified: true });
  const code = await call('extract_code', { url, page: 1, maxPosts: 2, maxContentChars: 200, maxBlocks: 2, fresh: false });
  assert.ok(Array.isArray(code.blocks));
  passed('inert code extraction uses native parsed posts', { returnedBlocks: code.blocks.length, codeExecuted: false });
  const titleSearch = await call('search_forum', { query: 'a', subforum: board.url, maxPages: 1, limit: 5 });
  assert.equal(titleSearch.method, 'subforum_scan'); assert.ok(titleSearch.coverage.pagesFetched.length <= 1);
  passed('bounded board-title search remains available', { method: titleSearch.method });
  stage = 'native member search boundary';
  const native = (await client.callTool({ name: 'search_forum', arguments: { query: 'test', maxPages: 1, limit: 1 } })).structuredContent as any;
  assert.equal(native.ok, false); assert.equal(native.error.code, 'BROWSER_REQUIRED');
  passed('native member search remains an explicit normal-browser operation', { code: native.error.code });
  const final = await call('session_status');
  assert.equal(final.state, 'not_started'); assert.equal(final.authenticated, false); assert.ok(final.htmlSolver.requests > 0);
  passed('public reads never start or attach the normal browser', { browserStarted: false, authenticated: false, solverRequests: final.htmlSolver.requests });
  assert.equal(stderrBytes, 0);
  passed('stdio protocol remains clean', { stderrBytes });
} catch (error) {
  const candidate = (error as { code?: unknown }).code;
  const code = error instanceof assert.AssertionError ? 'ASSERTION_FAILED' : typeof candidate === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(candidate) ? candidate : 'LIVE_CHECK_FAILED';
  checks.push({ name: stage, status: 'failed', code }); process.exitCode = 1;
  console.error(JSON.stringify({ stage, code }));
} finally {
  await client.close().catch(() => {});
  const report = { checkedAt: new Date().toISOString(), result: checks.some(check => check.status === 'failed') ? 'failed' : 'passed', transport: 'real_child_process_stdio', manualInteraction: false, reportContainsPostText: false, checks };
  if (process.env.UC_SOLVER_LIVE_REPORT) await writeFile(process.env.UC_SOLVER_LIVE_REPORT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ result: report.result, passed: checks.filter(check => check.status === 'passed').length }));
  const relative = path.relative(path.resolve(tmpdir()), path.resolve(directory));
  if (!relative.startsWith('uc-html-solver-live-') || relative.includes(path.sep)) throw new Error('Unexpected temporary-directory cleanup target');
  await rm(directory, { recursive: true, force: true });
}
