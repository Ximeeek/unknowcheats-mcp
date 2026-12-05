import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile, unlink, chmod } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { load } from 'cheerio';
import { findChrome, type Config } from './config.js';
import { ForumError } from './errors.js';
import { identifyAccess, type AccessState } from './forum-parser.js';
import { FORUM_HOME, forumUrl, publicUrl } from './urls.js';
import { downloadInChrome, attachmentUrl } from './download.js';

export interface PageSnapshot {
  url: string;
  html: string;
  title: string;
  status: number;
  fetchedAt: string;
  fromCache: boolean;
}
export interface SessionStatus {
  state: 'not_started' | 'ready' | 'challenge' | 'login_required' | 'rate_limited' | 'unavailable';
  authenticated: boolean;
  username?: string;
  url?: string;
  title?: string;
  headless: boolean;
  guidance?: string;
}

interface CacheEntry { snapshot: PageSnapshot; expiresAt: number }

/** A normal installed Chrome, a dedicated profile, and serialized navigation. */
export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private child?: ChildProcess;
  private ownsLock = false;
  private closing = false;
  private queue: Promise<unknown> = Promise.resolve();
  private lastRequestAt = 0;
  private retryAfter = 0;
  private cache = new Map<string, CacheEntry>();
  private lastStatus = 200;
  private pendingChallengeUrl?: string;
  private explicitDownload = false;

  constructor(readonly config: Config) {}

  private async lock(): Promise<void> {
    await mkdir(this.config.dataDir, { recursive: true, mode: 0o700 });
    const lockPath = path.join(this.config.dataDir, 'session.lock');
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await writeFile(lockPath, JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
        this.ownsLock = true;
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        let owner: { pid: number };
        try { owner = JSON.parse(await readFile(lockPath, 'utf8')); }
        catch { throw new ForumError('SESSION_BUSY', 'The profile lock cannot be read. Stop other instances before removing session.lock.'); }
        if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new ForumError('SESSION_BUSY', 'The profile lock is invalid.');
        let alive = true;
        try { process.kill(owner.pid, 0); }
        catch (failure) { alive = (failure as NodeJS.ErrnoException).code !== 'ESRCH'; }
        if (alive) throw new ForumError('SESSION_BUSY', 'Another MCP instance owns this browser profile. Stop it or set a separate UC_DATA_DIR.');
        await unlink(lockPath).catch(() => {});
      }
    }
    throw new ForumError('SESSION_BUSY', 'Could not acquire the dedicated browser profile.');
  }

  private async connectFromPortFile(profile: string): Promise<Browser | undefined> {
    try {
      const [portText, endpoint] = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
      const port = Number(portText);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^\/devtools\/browser\/[a-z0-9-]+$/i.test(endpoint ?? '')) return;
      return await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, { timeout: 1200 });
    } catch { return; }
  }

  private async start(): Promise<Page> {
    if (this.closing) throw new ForumError('SESSION_CLOSED', 'The browser session is shutting down.');
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) return this.page;
    if (!this.ownsLock) await this.lock();
    const profile = path.join(this.config.dataDir, 'chrome-profile');
    await mkdir(profile, { recursive: true, mode: 0o700 });
    try {
      // Reconnect to this dedicated profile after an MCP crash, never a personal profile.
      this.browser = await this.connectFromPortFile(profile);
      if (!this.browser) {
        await unlink(path.join(profile, 'DevToolsActivePort')).catch(() => {});
        const args = [
          `--user-data-dir=${profile}`,
          '--remote-debugging-port=0',
          '--remote-debugging-address=127.0.0.1',
          '--no-first-run', '--no-default-browser-check',
          ...(this.config.headless ? ['--headless=new'] : []),
          'about:blank',
        ];
        this.child = spawn(findChrome(this.config), args, { stdio: 'ignore', windowsHide: this.config.headless });
        let launchError: Error | undefined;
        this.child.on('error', error => { launchError = error; });
        const deadline = Date.now() + this.config.browserStartTimeoutMs;
        while (Date.now() < deadline && !this.closing) {
          if (launchError) throw launchError;
          this.browser = await this.connectFromPortFile(profile);
          if (this.browser) break;
          await delay(200);
        }
      }
      if (!this.browser) throw new ForumError('BROWSER_START_FAILED', 'Chrome did not expose its debugging endpoint in time. Check UC_CHROME_PATH and whether this dedicated profile is already open.');
      this.context = this.browser.contexts()[0];
      if (!this.context) throw new ForumError('BROWSER_START_FAILED', 'Chrome did not expose its persistent browser context.');
      this.page = this.context.pages().find(page => page.url().includes('unknowncheats.me/forum/'))
        ?? this.context.pages().find(page => page.url() === 'about:blank')
        ?? await this.context.newPage();
      this.page.setDefaultTimeout(this.config.navigationTimeoutMs);
      // Leave Chrome's network stack/cache untouched. Validate tool URLs before
      // navigation and the resulting document afterwards; do not intercept traffic.
      this.page.on('response', response => {
        if (response.request().isNavigationRequest() && response.frame() === this.page?.mainFrame()) this.lastStatus = response.status();
      });
      // Downloading attachments requires the explicit download tool; never auto-save.
      this.page.on('download', download => { if (!this.explicitDownload) void download.cancel().catch(() => {}); });
      this.browser.on('disconnected', () => { this.page = undefined; this.context = undefined; this.browser = undefined; });
      await chmod(this.config.dataDir, 0o700).catch(() => {});
      return this.page;
    } catch (error) {
      await this.releaseLock();
      throw error;
    }
  }

  /** All operations share one navigation queue; a rejected task cannot poison it. */
  withPage<T>(task: (page: Page) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => task(await this.start()));
    this.queue = next.catch(() => {});
    return next;
  }

  private async throttle(): Promise<void> {
    if (Date.now() < this.retryAfter) throw new ForumError('RATE_LIMITED', 'The forum asked this session to wait.', { retryAfterSeconds: Math.ceil((this.retryAfter - Date.now()) / 1000) });
    await delay(Math.max(0, this.config.requestIntervalMs - (Date.now() - this.lastRequestAt)));
    this.lastRequestAt = Date.now();
  }

  private async snapshot(page: Page, status = this.lastStatus): Promise<PageSnapshot> {
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        const html = await page.content();
        return { url: publicUrl(page.url()), html, title: load(html)('title').text(), status, fetchedAt: new Date().toISOString(), fromCache: false };
      } catch (error) {
        if (page.isClosed() || !/navigat|context was destroyed/i.test(error instanceof Error ? error.message : '')) throw error;
        await delay(200);
      }
    }
    throw new ForumError('NAVIGATION_IN_PROGRESS', 'The page is still changing during site verification. Retry when the Chrome page has settled.');
  }

  private async inspect(page: Page, status: number): Promise<PageSnapshot> {
    let snapshot = await this.snapshot(page, status);
    let state = identifyAccess(snapshot.html, snapshot.url, status);
    const deadline = Date.now() + this.config.challengeWaitMs;
    while (state === 'challenge' && Date.now() < deadline && !page.isClosed() && !this.closing) {
      // Only wait for Chrome/the person to finish the normal challenge. No clicks or solver.
      await delay(1000);
      snapshot = await this.snapshot(page, this.lastStatus);
      state = identifyAccess(snapshot.html, snapshot.url, this.lastStatus);
    }
    if (state === 'rate_limited') {
      this.retryAfter = Math.max(this.retryAfter, Date.now() + 60_000);
      throw new ForumError('RATE_LIMITED', 'The forum rate-limited this session. Wait before retrying.', { retryAfterSeconds: Math.ceil((this.retryAfter - Date.now()) / 1000) });
    }
    if (state === 'challenge') {
      this.pendingChallengeUrl = snapshot.url;
      throw new ForumError('CHALLENGE_REQUIRED', 'Complete the normal Cloudflare verification in the dedicated Chrome window, then retry. No challenge bypass is attempted.', { url: snapshot.url, headless: this.config.headless });
    }
    if (state === 'login_required') throw new ForumError('LOGIN_REQUIRED', 'This forum page requires sign-in. Use open_session, sign in in the dedicated Chrome window, then retry.', { url: snapshot.url });
    if (state !== 'ok') throw new ForumError('PAGE_UNAVAILABLE', 'The forum did not return a readable page.', { url: snapshot.url, status });
    // Do not accept a redirect to another host as forum content.
    forumUrl(snapshot.url);
    this.pendingChallengeUrl = undefined;
    return snapshot;
  }

  async navigateInPage(page: Page, input: string): Promise<PageSnapshot> {
    const url = forumUrl(input);
    await this.throttle();
    let response;
    try { response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: this.config.navigationTimeoutMs }); }
    catch (error) {
      throw new ForumError('NAVIGATION_FAILED', 'Chrome could not load the forum page.', { url, reason: error instanceof Error ? error.message.split('\n')[0] : 'navigation failed' });
    }
    this.lastStatus = response?.status() ?? 200;
    if (this.lastStatus === 429) {
      const seconds = Number(response?.headers()['retry-after']);
      this.retryAfter = Date.now() + Math.min(3_600_000, Math.max(60_000, (Number.isFinite(seconds) ? seconds : 60) * 1000));
    }
    return this.inspect(page, this.lastStatus);
  }

  async read(input: string, fresh = false): Promise<PageSnapshot> {
    const url = forumUrl(input);
    const cached = this.cache.get(url);
    if (!fresh && cached && cached.expiresAt > Date.now()) return { ...cached.snapshot, fromCache: true };
    return this.withPage(async page => {
      // Recheck after acquiring the queue: concurrent identical reads share the result.
      const existing = this.cache.get(url);
      if (!fresh && existing && existing.expiresAt > Date.now()) return { ...existing.snapshot, fromCache: true };
      // Consume the page the person just verified; do not reload the challenge.
      const snapshot = this.pendingChallengeUrl && publicUrl(page.url()) === this.pendingChallengeUrl
        && (url === this.pendingChallengeUrl || url.replace(/\/$/, '/index.php') === this.pendingChallengeUrl)
        ? await this.inspect(page, this.lastStatus)
        : await this.navigateInPage(page, url);
      this.cache.set(url, { snapshot, expiresAt: Date.now() + this.config.cacheTtlMs });
      while (this.cache.size > this.config.maxCachePages) this.cache.delete(this.cache.keys().next().value!);
      return snapshot;
    });
  }

  /** Form-based search keeps the page's own security token inside the browser. */
  async search(query: string, options: { titleOnly?: boolean; author?: string; sortBy?: string } = {}): Promise<PageSnapshot> {
    return this.withPage(async page => {
      await this.navigateInPage(page, `${FORUM_HOME}search.php`);
      const queryField = page.locator('form[action*="search.php"] input[name="query"]:visible').first();
      if (!await queryField.count()) throw new ForumError('SEARCH_UNAVAILABLE', 'The forum did not expose a search form. Authentication may be required; browse_subforum remains available.');
      await queryField.fill(query);
      if (options.author) {
        const author = page.locator('input[name="searchuser"]').first();
        if (await author.count()) await author.fill(options.author);
      }
      const titleOnly = page.locator('select[name="titleonly"]').first();
      if (await titleOnly.count()) await titleOnly.selectOption(options.titleOnly === false ? '0' : '1');
      const sort = page.locator('select[name="sortby"]').first();
      if (options.sortBy && await sort.count()) await sort.selectOption(options.sortBy);
      await this.throttle();
      const response = await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: this.config.navigationTimeoutMs }),
        queryField.evaluate(input => {
          const form = (input as HTMLInputElement).form;
          if (!form) throw new Error('The search input has no form');
          form.requestSubmit();
        }),
      ]).then(([response]) => response).catch(() => { throw new ForumError('SEARCH_FAILED', 'The forum search form did not complete its navigation.'); });
      this.lastStatus = response?.status() ?? 200;
      return this.inspect(page, this.lastStatus);
    });
  }

  async openSession(input = FORUM_HOME): Promise<SessionStatus> {
    return this.withPage(async page => {
      try {
        const snapshot = await this.navigateInPage(page, input);
        for (const url of new Set([forumUrl(input), snapshot.url])) this.cache.set(url, { snapshot, expiresAt: Date.now() + this.config.cacheTtlMs });
        while (this.cache.size > this.config.maxCachePages) this.cache.delete(this.cache.keys().next().value!);
      }
      catch (error) { if (!(error instanceof ForumError) || !['CHALLENGE_REQUIRED', 'LOGIN_REQUIRED', 'PAGE_UNAVAILABLE'].includes(error.code)) throw error; }
      return this.statusInPage(page);
    });
  }

  private async statusInPage(page: Page): Promise<SessionStatus> {
    const snapshot = await this.snapshot(page);
    const html = snapshot.html;
    const $ = load(html);
    const access: AccessState = identifyAccess(html, snapshot.url, this.lastStatus);
    const authenticated = $('a[href*="do=logout"], a[href*="logout.php"]').length > 0;
    const username = authenticated ? $('#navbar_username').text().trim() || $('.welcomelink a, .navbar a[href*="/members/"]').first().text().trim() || undefined : undefined;
    return {
      state: access === 'ok' ? 'ready' : access,
      authenticated, username, url: snapshot.url, title: snapshot.title, headless: this.config.headless,
      ...(!authenticated ? { guidance: 'Sign in manually in this dedicated Chrome window if you need member-only search or downloads. Then retry the tool. The MCP never reads passwords or exports cookies.' } : {}),
    };
  }

  async status(): Promise<SessionStatus> {
    // Do not start Chrome solely to inspect status.
    return this.queue.then(() => this.page && !this.page.isClosed() ? this.statusInPage(this.page) : { state: 'not_started' as const, authenticated: false, headless: this.config.headless });
  }

  cacheStats(): { pages: number; ttlMs: number } { return { pages: this.cache.size, ttlMs: this.config.cacheTtlMs }; }
  clearCache(): { removed: number } { const removed = this.cache.size; this.cache.clear(); return { removed }; }

  async download(input: string, expectedSha256?: string) {
    if (!this.config.enableDownloads) throw new ForumError('DOWNLOADS_DISABLED', 'Set UC_ENABLE_DOWNLOADS=true in the MCP server configuration to enable explicit attachment downloads.');
    const url = attachmentUrl(input);
    return this.withPage(async page => {
      await this.throttle();
      this.explicitDownload = true;
      try { return await downloadInChrome({ browser: this.browser!, page, url, dataDir: this.config.dataDir, maxBytes: this.config.maxDownloadBytes, expectedSha256 }); }
      finally { this.explicitDownload = false; }
    });
  }

  private async releaseLock(): Promise<void> {
    if (this.ownsLock) await unlink(path.join(this.config.dataDir, 'session.lock')).catch(() => {});
    this.ownsLock = false;
  }

  async close(): Promise<void> {
    this.closing = true;
    const browser = this.browser;
    if (browser?.isConnected()) {
      // Browser.close() on a CDP connection only disconnects Playwright.
      // Close the dedicated Chrome as well so its debug port is not orphaned.
      const cdp = await browser.newBrowserCDPSession().catch(() => undefined);
      await cdp?.send('Browser.close').catch(() => {});
      await browser.close().catch(() => {});
    }
    await this.queue.catch(() => {});
    this.child?.unref();
    await this.releaseLock();
  }
}
