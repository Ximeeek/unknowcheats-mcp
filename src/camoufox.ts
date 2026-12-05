import { createRequire } from 'node:module';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserContext } from 'playwright-core';
import type { Config } from './config.js';
import { ForumError } from './errors.js';

/** Camoufox's older Playwright peer stays in an explicitly installed runtime. */
export function camoufoxRuntime(config: Config): { entryPoint: string } {
  try {
    const requireRuntime = createRequire(path.join(config.camoufoxRuntimeDir, 'package.json'));
    return { entryPoint: requireRuntime.resolve('camoufox') };
  } catch {
    throw new ForumError('BROWSER_RUNTIME_MISSING', 'Install the separate Camoufox runtime described in README.md before selecting this engine.', { runtimeDirectory: config.camoufoxRuntimeDir });
  }
}

export async function launchCamoufox(config: Config): Promise<BrowserContext> {
  const { entryPoint } = camoufoxRuntime(config);
  // Never allow a first-run browser download/progress log on MCP stdout.
  if (!config.camoufoxExecutable || !(await stat(config.camoufoxExecutable).catch(() => undefined))?.isFile()) {
    throw new ForumError('BROWSER_EXECUTABLE_MISSING', 'Fetch Camoufox outside MCP, then set UC_CAMOUFOX_EXECUTABLE to its installed browser executable.');
  }
  const runtime = await import(pathToFileURL(entryPoint).href);
  if (typeof runtime.Camoufox !== 'function') throw new ForumError('BROWSER_RUNTIME_INVALID', 'The selected runtime does not export the Camoufox launcher.');
  const context: unknown = await runtime.Camoufox({
    executable_path: config.camoufoxExecutable,
    persistent_context: true, user_data_dir: path.join(config.dataDir, 'camoufox-profile'),
    headless: config.headless, enable_cache: true, humanize: false, geoip: false,
    timeout: config.browserStartTimeoutMs,
  });
  if (!context || typeof (context as BrowserContext).pages !== 'function' || typeof (context as BrowserContext).close !== 'function') {
    throw new ForumError('BROWSER_RUNTIME_INVALID', 'Camoufox did not return a persistent browser context.');
  }
  return context as BrowserContext;
}
