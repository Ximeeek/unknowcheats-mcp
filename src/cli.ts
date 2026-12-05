#!/usr/bin/env node
import { setTimeout as delay } from 'node:timers/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { BrowserSession } from './browser.js';
import { loadConfig, findChrome } from './config.js';
import { errorResult } from './errors.js';
import { createServer } from './server.js';
import { FORUM_HOME, forumUrl } from './urls.js';

async function main() {
  const command = process.argv[2] ?? 'serve';
  if (['--help', '-h', 'help'].includes(command)) {
    console.log(`unknowcheats-mcp\n\n  serve                 MCP over stdio (default)\n  auth [forum-url]      Open dedicated Chrome for normal verification/sign-in\n  doctor                Print local configuration and Chrome discovery\n\nEnvironment: UC_DATA_DIR, UC_CHROME_PATH, UC_HEADLESS,\nUC_CHALLENGE_WAIT_MS, UC_REQUEST_INTERVAL_MS, UC_CACHE_TTL_MS.\nSee README.md for details. No CAPTCHA bypass or cookie export.`);
    return;
  }
  const config = loadConfig();
  if (command === 'doctor') {
    console.log(JSON.stringify({ node: process.version, chrome: findChrome(config), dataDir: config.dataDir, headless: config.headless, normalBrowser: true, challengeBypass: false }, null, 2));
    return;
  }
  if (command === 'auth') {
    if (config.headless) throw new Error('auth needs a visible Chrome window. Set UC_HEADLESS=false.');
    const session = new BrowserSession(config);
    let stopped = false;
    process.once('SIGINT', () => { stopped = true; });
    process.once('SIGTERM', () => { stopped = true; });
    try {
      const status = await session.openSession(forumUrl(process.argv[3] ?? FORUM_HOME));
      console.log(JSON.stringify(status, null, 2));
      console.error('Use this dedicated Chrome window for verification or sign-in. Close the window or press Ctrl+C when done; the session profile is retained.');
      while (!stopped && (await session.status()).state !== 'not_started') await delay(1000);
    } finally { await session.close(); }
    return;
  }
  if (command !== 'serve') throw new Error(`Unknown command: ${command}. Use --help.`);
  const { server, browser } = createServer(config);
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    await browser.close();
    await server.close();
  };
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  process.stdin.once('end', () => { void stop(); });
  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  // stdout is exclusively MCP JSON-RPC in serve mode.
  console.error(JSON.stringify({ error: errorResult(error) }));
  process.exitCode = 1;
});
