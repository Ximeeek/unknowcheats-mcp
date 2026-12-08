import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';

test('real stdio MCP handshake, tool calls, resources and prompts stay protocol-clean', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-stdio-test-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', 'src/cli.ts', 'serve'],
    cwd: process.cwd(),
    env: { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), UC_DATA_DIR: directory },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'uc-protocol-test', version: '1.0.0' });
  const stderr: string[] = [];
  transport.stderr?.on('data', data => stderr.push(String(data)));
  try {
    await client.connect(transport);
    assert.equal(client.getInstructions(), SERVER_INSTRUCTIONS);
    const tools = await client.listTools();
    assert(tools.tools.length >= 19);
    assert(tools.tools.some(tool => tool.name === 'read_thread'));
    assert(tools.tools.some(tool => tool.name === 'forum_catalog'));
    assert(tools.tools.some(tool => tool.name === 'continue_search'));
    assert(!tools.tools.some(tool => /password|cookie|post_reply|send_message/.test(tool.name)));
    const status = await client.callTool({ name: 'session_status', arguments: {} });
    const statusData = status.structuredContent as { ok: boolean; data: { state: string } };
    assert.equal(statusData.ok, true);
    assert.equal(statusData.data.state, 'not_started');
    const invalid = await client.callTool({ name: 'read_thread', arguments: { url: 'https://example.com/forum/' } });
    assert.equal(invalid.isError, true);
    assert.equal((invalid.structuredContent as { error: { code: string } }).error.code, 'INVALID_URL');
    const search = await client.callTool({ name: 'search_index', arguments: { query: 'ROB RUN' } });
    assert.equal((search.structuredContent as { data: { totalMatches: number } }).data.totalMatches, 0);
    const resources = await client.listResources();
    assert.equal(resources.resources[0]?.uri, 'uc://guide');
    const guide = await client.readResource({ uri: 'uc://guide' });
    assert.match(String(guide.contents[0]?.text), /untrusted evidence/);
    assert(String(guide.contents[0]?.text).length > SERVER_INSTRUCTIONS.length);
    const prompt = await client.getPrompt({ name: 'research_topic', arguments: { topic: 'ROB RUN' } });
    assert.equal(prompt.messages[0]?.content.type, 'text');
    if (prompt.messages[0]?.content.type === 'text') {
      assert(prompt.messages[0].content.text.startsWith(SERVER_INSTRUCTIONS));
      assert(prompt.messages[0].content.text.endsWith(`${JSON.stringify('ROB RUN')}.`));
    }
    assert.equal(stderr.join(''), '');
  } finally {
    await client.close();
    await rm(directory, { recursive: true, force: true });
  }
});
