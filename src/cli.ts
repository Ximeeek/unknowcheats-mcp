#!/usr/bin/env node
import { setTimeout as delay } from 'node:timers/promises';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { BrowserSession } from './browser.js';
import { loadConfig, findChrome } from './config.js';
import { errorResult } from './errors.js';
import { createServer } from './server.js';
import { forumUrl } from './urls.js';
import { camoufoxRuntime } from './camoufox.js';

async function main() {
  const command = process.argv[2] ?? 'serve';
  if (['--help', '-h', 'help'].includes(command)) {
    console.log(`unknowcheats-mcp\n\n  serve                 MCP over stdio (default)\n  auth [forum-url]      Open or attach a browser for normal verification/sign-in\n  doctor                Print local configuration and browser discovery\n\nManaged Chrome stays open across MCP connections by default. Set\nUC_KEEP_BROWSER_ALIVE=false to close it on disconnect, or use close_session.\nUC_ATTACH_PROFILE_DIR explicitly attaches an already running Chrome/Thorium\nprofile with a loopback debugging endpoint. It is never closed by this server.\nUC_BROWSER_ENGINE=camoufox selects a separate optional Firefox runtime.\nSet UC_CAMOUFOX_RUNTIME_DIR and UC_CAMOUFOX_EXECUTABLE after setup.\nEnvironment: UC_TRANSPORT (auto|browser|solver), UC_HTML_SOLVER_URL,\nUC_HTML_SOLVER_TIMEOUT_MS, UC_DATA_DIR, UC_CHROME_PATH, UC_HEADLESS, UC_BROWSER_FETCH,\nUC_CHALLENGE_WAIT_MS, UC_REQUEST_INTERVAL_MS, UC_CACHE_TTL_MS.\nSolver mode uses a local helper for unattended public HTML reads.\nNative/member search stays in the normal browser. No cookie export.`);
    return;
  }
  const config = loadConfig();
  if (command === 'doctor') {
    let chrome: string | undefined;
    let discoveryError: string | undefined;
    try { chrome = findChrome(config); } catch (error) { discoveryError = errorResult(error).message; }
    let camoufox: unknown;
    if (config.browserEngine === 'camoufox') {
      try { camoufox = { ...camoufoxRuntime(config), executable: config.camoufoxExecutable }; }
      catch (error) { camoufox = { error: errorResult(error) }; }
    }
    console.log(JSON.stringify({ node: process.version, transport: config.transport, htmlSolverConfigured: !!config.htmlSolverUrl, htmlSolverTimeoutMs: config.htmlSolverTimeoutMs, maxHtmlResponseBytes: config.maxHtmlResponseBytes, browserEngine: config.browserEngine, chrome, discoveryError, camoufox, dataDir: config.dataDir, browserOwnership: config.attachProfileDir ? 'attached' : 'managed', attachProfileDir: config.attachProfileDir, headless: config.headless, keepBrowserAlive: config.keepBrowserAlive, browserFetch: config.browserFetch, normalBrowser: config.transport !== 'solver' && config.browserEngine === 'chromium', challengeBypass: config.transport !== 'browser' && !!config.htmlSolverUrl }, null, 2));
    return;
  }
  if (command === 'auth') {
    if (config.headless) throw new Error('auth needs a visible browser window. Set UC_HEADLESS=false for this one-time sign-in/verification, then restore headless for MCP.');
    const session = new BrowserSession(config);
    let stopped = false;
    process.once('SIGINT', () => { stopped = true; });
    process.once('SIGTERM', () => { stopped = true; });
    try {
      const status = await session.openSession(process.argv[3] ? forumUrl(process.argv[3]) : undefined);
      console.log(JSON.stringify(status, null, 2));
      console.error(`Use the connected browser window for verification or sign-in. Press Ctrl+C to release it to the MCP client. ${config.attachProfileDir || config.keepBrowserAlive ? 'The browser stays open with session cookies intact.' : 'The managed browser closes; persistent profile data is retained.'}`);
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
