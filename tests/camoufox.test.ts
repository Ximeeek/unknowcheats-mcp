import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { BrowserSession } from '../src/browser.js';
import { loadConfig } from '../src/config.js';

test('missing optional runtime fails without starting Chrome and releases its owner lock', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-camoufox-missing-'));
  const session = new BrowserSession(loadConfig({ UC_BROWSER_ENGINE: 'camoufox', UC_DATA_DIR: directory }));
  try {
    await assert.rejects(session.openSession(), { code: 'BROWSER_RUNTIME_MISSING' });
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
    await assert.rejects(stat(path.join(directory, 'chrome-profile')), { code: 'ENOENT' });
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('Camoufox requires a preinstalled binary, reuses its live context and closes that context without Chromium CDP', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-camoufox-context-'));
  const runtimeDirectory = path.join(directory, 'runtime');
  const moduleDirectory = path.join(runtimeDirectory, 'node_modules', 'camoufox');
  await mkdir(moduleDirectory, { recursive: true });
  await writeFile(path.join(moduleDirectory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(path.join(moduleDirectory, 'index.js'), `
export const state = { launches: 0, closes: 0, fail: false };
export async function Camoufox() {
  state.launches++;
  const page = { isClosed: () => false, url: () => 'https://www.unknowncheats.me/forum/', content: async () => '<td id="f1">Board</td>', evaluate: async () => Date.now(), setDefaultTimeout() { if (state.fail) throw Error('fixture startup failure'); }, on() {}, off() {} };
  const browser = { isConnected: () => true, on() {}, off() {}, newBrowserCDPSession() { throw Error('Firefox must not use Chromium CDP'); } };
  return { browser: () => browser, pages: () => [page], cookies: async () => [], close: async () => { state.closes++; } };
}
`);
  const config = loadConfig({ UC_BROWSER_ENGINE: 'camoufox', UC_DATA_DIR: directory, UC_CAMOUFOX_RUNTIME_DIR: runtimeDirectory });
  const session = new BrowserSession(config);
  const runtime = await import(pathToFileURL(path.join(moduleDirectory, 'index.js')).href);
  try {
    await assert.rejects(session.openSession(), { code: 'BROWSER_EXECUTABLE_MISSING' });
    assert.equal(runtime.state.launches, 0, 'A missing binary must never trigger an automatic download in MCP');
    config.camoufoxExecutable = path.join(directory, 'fixture-browser.exe');
    await writeFile(config.camoufoxExecutable, 'fixture');
    assert.equal((await session.openSession()).browserEngine, 'camoufox');
    await session.openSession();
    assert.equal(runtime.state.launches, 1);
    assert.deepEqual(await session.closeSession(), { closed: true, detached: true, profileRetained: true });
    assert.equal(runtime.state.closes, 1);
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
    runtime.state.fail = true;
    await assert.rejects(session.openSession(), /fixture startup failure/);
    assert.equal(runtime.state.closes, 2, 'A failed startup must release the already-created Firefox context');
    await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
  } finally { await session.close(); await rm(directory, { recursive: true, force: true }); }
});

test('unsupported Camoufox downloads fail explicitly before opening a browser', async () => {
  const session = new BrowserSession(loadConfig({ UC_BROWSER_ENGINE: 'camoufox', UC_ENABLE_DOWNLOADS: 'true' }));
  await assert.rejects(session.download('https://www.unknowncheats.me/forum/attachment.php?attachmentid=1'), { code: 'DOWNLOAD_BACKEND_UNAVAILABLE' });
  assert.equal((await session.status()).state, 'not_started');
});

test('F14 shutdown racing delayed Camoufox startup closes the late managed context', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-camoufox-close-race-'));
  const runtimeDirectory = path.join(directory, 'runtime'); const moduleDirectory = path.join(runtimeDirectory, 'node_modules', 'camoufox');
  await mkdir(moduleDirectory, { recursive: true });
  await writeFile(path.join(moduleDirectory, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(path.join(moduleDirectory, 'index.js'), `export const state = { closes: 0, release: undefined, started: undefined }; state.entered = new Promise(r => { state.started = r; }); export async function Camoufox() { state.started(); await new Promise(r => { state.release = r; }); return { pages: () => [], close: async () => { state.closes++; } }; }`);
  const executable = path.join(directory, 'fixture.exe'); await writeFile(executable, 'fixture');
  const session = new BrowserSession(loadConfig({ UC_BROWSER_ENGINE: 'camoufox', UC_DATA_DIR: directory, UC_CAMOUFOX_RUNTIME_DIR: runtimeDirectory, UC_CAMOUFOX_EXECUTABLE: executable }));
  const runtime = await import(pathToFileURL(path.join(moduleDirectory, 'index.js')).href);
  try {
    const opening = session.openSession().catch(error => error.code); await runtime.state.entered;
    await session.close(); assert.equal(await opening, 'SESSION_CLOSED'); runtime.state.release();
    await (session as unknown as { operations: { idle(): Promise<void> } }).operations.idle();
    assert.equal(runtime.state.closes, 1); await assert.rejects(stat(path.join(directory, 'session.lock')), { code: 'ENOENT' });
  } finally { runtime.state.release?.(); await session.close(); await rm(directory, { recursive: true, force: true }); }
});
