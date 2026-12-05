import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

type Envelope = { ok: boolean; data?: Record<string, any>; error?: { code: string; message: string } };
const report: Record<string, unknown> = { startedAt: new Date().toISOString() };

async function connection(label: string, run: (call: (name: string, args?: Record<string, unknown>) => Promise<Envelope>) => Promise<void>) {
  const client = new Client({ name: `session-reuse-${label}`, version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.resolve('dist/cli.js'), 'serve'], stderr: 'inherit',
    // The SDK inherits only basic OS variables; forward the selected MCP config.
    env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[0].startsWith('UC_') && entry[1] !== undefined)),
  });
  await client.connect(transport);
  try {
    await run(async (name, args = {}) => (await client.callTool({ name, arguments: args }, undefined, { timeout: 180_000 })).structuredContent as Envelope);
  } finally { await client.close(); }
}

try {
  if (process.env.UC_BROWSER_ENGINE === 'camoufox') throw new Error('Camoufox retains its profile but closes on disconnect. Use test:live:mcp to validate this engine; test:session checks Chromium browser reuse.');
  await connection('first', async call => {
    const session = await call('open_session');
    assert(session.ok, JSON.stringify(session.error));
    assert.equal(session.data?.browserOwnership, process.env.UC_ATTACH_PROFILE_DIR ? 'attached' : 'managed');
    report.firstConnection = session.data;
    console.log(JSON.stringify({ stage: 'first_connection', ...session.data }));
  });
  // New MCP process, same browser: no cookie extraction or importing.
  await connection('second', async call => {
    const session = await call('open_session');
    assert(session.ok, JSON.stringify(session.error));
    assert.equal(session.data?.reusedBrowser, true, 'A second MCP process must reuse the still-running browser');
    assert.equal(session.data?.browserOwnership, process.env.UC_ATTACH_PROFILE_DIR ? 'attached' : 'managed');
    report.secondConnection = session.data;
    console.log(JSON.stringify({ stage: 'second_connection', ...session.data }));
    const search = await call('search_forum', { query: 'Rob Run', titleOnly: true, sortBy: 'lastpost', maxPages: 1, limit: 10 });
    report.robRunSearch = search;
    const errors: unknown[] = search.data?.coverage?.errors ?? [];
    report.nativeSearchVerified = search.ok && errors.every(error => error === 'No matching forum results.')
      && (search.data?.results?.length > 0 || errors.includes('No matching forum results.'));
    const diagnostic = await call('diagnose');
    report.requests = diagnostic.data?.cache;
    console.log(JSON.stringify({ stage: 'rob_run_search', result: search, requests: diagnostic.data?.cache }));
  });
  report.sessionReuseVerified = true;
} catch (error) {
  report.sessionReuseVerified = false;
  report.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  console.log(JSON.stringify({ ...report, completedAt: new Date().toISOString() }, null, 2));
}
