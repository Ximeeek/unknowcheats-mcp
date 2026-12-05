import { homedir } from 'node:os';
import path from 'node:path';
import { existsSync } from 'node:fs';

export interface Config {
  dataDir: string;
  chromePath?: string;
  headless: boolean;
  navigationTimeoutMs: number;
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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const base = process.platform === 'win32'
    ? env.LOCALAPPDATA ?? path.join(homedir(), 'AppData', 'Local')
    : env.XDG_DATA_HOME ?? path.join(homedir(), '.local', 'share');
  if (env.UC_HEADLESS && !['true', 'false', '1', '0'].includes(env.UC_HEADLESS)) {
    throw new Error('UC_HEADLESS must be true, false, 1 or 0');
  }
  return {
    dataDir: path.resolve(env.UC_DATA_DIR ?? path.join(base, 'unknowcheats-mcp')),
    chromePath: env.UC_CHROME_PATH || undefined,
    headless: env.UC_HEADLESS === 'true' || env.UC_HEADLESS === '1',
    navigationTimeoutMs: integer(env, 'UC_NAVIGATION_TIMEOUT_MS', 30_000, 1000, 120_000),
    challengeWaitMs: integer(env, 'UC_CHALLENGE_WAIT_MS', 15_000, 0, 120_000),
    requestIntervalMs: integer(env, 'UC_REQUEST_INTERVAL_MS', 2000, 1000, 60_000),
    cacheTtlMs: integer(env, 'UC_CACHE_TTL_MS', 300_000, 0, 3_600_000),
    maxCachePages: integer(env, 'UC_MAX_CACHE_PAGES', 40, 1, 200),
    maxDownloadBytes: integer(env, 'UC_MAX_DOWNLOAD_BYTES', 20_000_000, 1024, 100_000_000),
    enableDownloads: env.UC_ENABLE_DOWNLOADS === 'true',
    browserStartTimeoutMs: integer(env, 'UC_BROWSER_START_TIMEOUT_MS', 30_000, 1000, 120_000),
  };
}

export function findChrome(config: Config): string {
  const candidates = config.chromePath ? [config.chromePath] : process.platform === 'win32' ? [
    path.join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ] : process.platform === 'darwin' ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
  ] : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  const executable = candidates.find(candidate => existsSync(candidate));
  if (!executable) throw new Error('Chrome was not found. Install Chrome or set UC_CHROME_PATH to its executable.');
  return executable;
}
