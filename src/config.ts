import { homedir } from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { ForumError } from './errors.js';

export interface Config {
  transport: 'auto' | 'browser' | 'solver';
  htmlSolverUrl?: string;
  htmlSolverTimeoutMs: number;
  maxHtmlResponseBytes: number;
  dataDir: string;
  chromePath?: string;
  browserEngine: 'chromium' | 'camoufox';
  camoufoxRuntimeDir: string;
  camoufoxExecutable?: string;
  headless: boolean;
  keepBrowserAlive: boolean;
  browserFetch: boolean;
  attachProfileDir?: string;
  navigationTimeoutMs: number;
  browserOperationTimeoutMs?: number;
  maxPendingBrowserOperations?: number;
  challengeWaitMs: number;
  requestIntervalMs: number;
  cacheTtlMs: number;
  maxCachePages: number;
  maxDownloadBytes: number;
  enableDownloads: boolean;
  browserStartTimeoutMs: number;
}

function integer(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function boolean(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  if (!['true', 'false', '1', '0'].includes(raw)) throw new Error(`${key} must be true, false, 1 or 0`);
  return raw === 'true' || raw === '1';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const transport = env.UC_TRANSPORT?.trim() || 'auto';
  if (!['auto', 'browser', 'solver'].includes(transport)) throw new ForumError('INVALID_CONFIG', 'UC_TRANSPORT must be auto, browser or solver.');
  const solverInput = env.UC_HTML_SOLVER_URL?.trim();
  const htmlSolverUrl = solverInput ? validateHtmlSolverUrl(solverInput) : undefined;
  if (transport === 'solver' && !htmlSolverUrl) throw new ForumError('INVALID_CONFIG', 'UC_TRANSPORT=solver requires UC_HTML_SOLVER_URL.');
  const base = process.platform === 'win32'
    ? env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local')
    : env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share');
  const dataDir = path.resolve(env.UC_DATA_DIR ?? path.join(base, 'unknowcheats-mcp'));
  const browserEngine = env.UC_BROWSER_ENGINE || 'chromium';
  if (browserEngine !== 'chromium' && browserEngine !== 'camoufox') throw new Error('UC_BROWSER_ENGINE must be chromium or camoufox');
  const keepBrowserAlive = boolean(env, 'UC_KEEP_BROWSER_ALIVE', browserEngine === 'chromium');
  if (browserEngine === 'camoufox' && env.UC_ATTACH_PROFILE_DIR) throw new Error('Camoufox uses its own Firefox profile. Unset UC_ATTACH_PROFILE_DIR.');
  if (browserEngine === 'camoufox' && keepBrowserAlive) throw new Error('Camoufox retains its profile but closes on MCP disconnect. Set UC_KEEP_BROWSER_ALIVE=false.');
  return {
    transport: transport as Config['transport'], htmlSolverUrl,
    htmlSolverTimeoutMs: integer(env, 'UC_HTML_SOLVER_TIMEOUT_MS', 60_000, 1000, 120_000),
    maxHtmlResponseBytes: integer(env, 'UC_MAX_HTML_RESPONSE_BYTES', 4 * 1024 * 1024, 65_536, 16 * 1024 * 1024),
    dataDir, browserEngine,
    camoufoxRuntimeDir: path.resolve(env.UC_CAMOUFOX_RUNTIME_DIR ?? path.join(dataDir, 'camoufox-runtime')),
    camoufoxExecutable: env.UC_CAMOUFOX_EXECUTABLE ? path.resolve(env.UC_CAMOUFOX_EXECUTABLE) : undefined,
    chromePath: env.UC_CHROME_PATH || undefined,
    headless: boolean(env, 'UC_HEADLESS', false),
    keepBrowserAlive,
    browserFetch: boolean(env, 'UC_BROWSER_FETCH', true),
    attachProfileDir: env.UC_ATTACH_PROFILE_DIR ? path.resolve(env.UC_ATTACH_PROFILE_DIR) : undefined,
    navigationTimeoutMs: integer(env, 'UC_NAVIGATION_TIMEOUT_MS', 30_000, 1000, 120_000),
    browserOperationTimeoutMs: integer(env, 'UC_BROWSER_OPERATION_TIMEOUT_MS', 120_000, 1000, 300_000),
    maxPendingBrowserOperations: integer(env, 'UC_MAX_PENDING_BROWSER_OPERATIONS', 32, 1, 32),
    challengeWaitMs: integer(env, 'UC_CHALLENGE_WAIT_MS', 15_000, 0, 120_000),
    requestIntervalMs: integer(env, 'UC_REQUEST_INTERVAL_MS', 2000, 1000, 60_000),
    cacheTtlMs: integer(env, 'UC_CACHE_TTL_MS', 300_000, 0, 3_600_000),
    maxCachePages: integer(env, 'UC_MAX_CACHE_PAGES', 40, 1, 200),
    maxDownloadBytes: integer(env, 'UC_MAX_DOWNLOAD_BYTES', 20_000_000, 1024, 100_000_000),
    enableDownloads: boolean(env, 'UC_ENABLE_DOWNLOADS', false),
    browserStartTimeoutMs: integer(env, 'UC_BROWSER_START_TIMEOUT_MS', 30_000, 1000, 120_000),
  };
}

/** Only a local helper, with no URL credentials, proxy hosts or arbitrary paths. */
export function validateHtmlSolverUrl(value: string): string {
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})(?:\/v1|\/)?$/.exec(value);
  if (!match || match[0] !== value || Number(match[2]) > 65535) throw new ForumError('INVALID_CONFIG', 'UC_HTML_SOLVER_URL must be an HTTP loopback URL with an explicit valid port and optional /v1 path.');
  return `http://${match[1]}:${Number(match[2])}/v1`;
}

export function findChrome(config: Config): string {
  const candidates = config.chromePath ? [config.chromePath] : process.platform === 'win32' ? [
    path.join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Thorium', 'Application', 'thorium.exe'),
  ] : process.platform === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ] : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const executable = candidates.find(candidate => existsSync(candidate));
  if (!executable) throw new Error('Chrome was not found. Install Chrome or Thorium, or set UC_CHROME_PATH to the Chromium executable.');
  return executable;
}
