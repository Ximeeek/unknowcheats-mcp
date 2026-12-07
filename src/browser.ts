import { OperationQueue } from './operation-queue.js';
import { requestSignal } from './request-context.js';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile, unlink, chmod, rename, lstat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { load } from 'cheerio';
import { findChrome, type Config } from './config.js';
import { ForumError } from './errors.js';
import { identifyAccess, identifyAuthentication, isAdvancedSearchForm, type AccessState, type AuthenticationEvidence } from './forum-parser.js';
import { FORUM_HOME, forumUrl, publicUrl } from './urls.js';
import { downloadInChrome, attachmentUrl } from './download.js';
import { readInBrowser } from './browser-read.js';
import { isForumDocument, sameForumPage, summarizeCookies, type CookieSummary } from './session-evidence.js';
import { launchCamoufox } from './camoufox.js';
import { HtmlSolverClient } from './html-solver.js';

export interface PageSnapshot {
  url: string;
  html: string;
  title: string;
  status: number;
  fetchedAt: string;
  fromCache: boolean;
  transport?: 'navigation' | 'existing_document' | 'browser_fetch' | 'solver_html';
  cloudflareChallenge?: boolean;
}
export interface SessionStatus {
  transport?: Config['transport'];
  htmlSolver?: ReturnType<HtmlSolverClient['status']> & { fallbackTriggered?: boolean };
  state: 'not_started' | 'ready' | 'challenge' | 'login_required' | 'rate_limited' | 'unavailable';
  authenticated: boolean;
  username?: string;
  url?: string;
  title?: string;
  headless: boolean;
  guidance?: string;
  keepBrowserAlive?: boolean;
  browserOwnership?: 'managed' | 'attached';
  browserEngine?: Config['browserEngine'];
  reusedBrowser?: boolean;
  cookies?: CookieSummary | { available: false };
  authenticationState?: AuthenticationEvidence['state'];
  authenticationSource?: AuthenticationEvidence['source'];
  authenticatedFrom?: AuthenticationEvidence['source'];
}

interface CacheEntry { snapshot: PageSnapshot; expiresAt: number }

/** A normal Chromium session, a managed or explicitly attached profile, and serialized navigation. */
export class BrowserSession {
  private browser?: Browser;
  private context?: BrowserContext;
  private page?: Page;
  private child?: ChildProcess;
  private ownsLock = false;
  private closing = false;
  private readonly operations: OperationQueue;
  private lastRequestAt = 0;
  private retryAfter = 0;
  private cache = new Map<string, CacheEntry>();
  private lastStatus = 200;
  private lastCloudflareChallenge = false;
  private pendingChallengeUrl?: string;
  private explicitDownload = false;
  private reusedBrowser = false;
  private currentDocumentAt?: string;
  private currentDocumentUrl?: string;
  private pageResponseListener?: (response: import('playwright-core').Response) => void;
  private pageDownloadListener?: (download: import('playwright-core').Download) => void;
  private disconnectListener?: () => void;
  private pendingSearch?: { key: string; phase: 'form' | 'results' };
  private searchCache = new Map<string, CacheEntry>();
  private metrics = { navigations: 0, browserFetches: 0, documentReuses: 0, cacheHits: 0 };
  private browserId?: string;
  private readonly solver: HtmlSolverClient;
  private solverPreferred = false;

  constructor(readonly config: Config, dependencies: { solver?: HtmlSolverClient } = {}) {
    this.solver = dependencies.solver ?? new HtmlSolverClient(config);
    this.operations = new OperationQueue(config.maxPendingBrowserOperations ?? 32, config.browserOperationTimeoutMs ?? 120_000);
  }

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
      const browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}${endpoint}`, { timeout: 1200 });
      this.browserId = createHash('sha256').update(`${port}${endpoint}`).digest('hex');
      return browser;
    } catch { return; }
  }

  private async start(): Promise<Page> {
    if (this.closing) throw new ForumError('SESSION_CLOSED', 'The browser session is shutting down.');
    if (this.page && !this.page.isClosed() && this.browser?.isConnected()) return this.page;
    if (!this.ownsLock) await this.lock();
    this.lastStatus = 200;
    this.lastCloudflareChallenge = false;
    try {
      if (this.config.browserEngine === 'camoufox') {
        const launched = await launchCamoufox(this.config);
        if (this.closing) { await launched.close().catch(() => {}); throw new ForumError('SESSION_CLOSED', 'The browser session closed during startup.'); }
        this.context = launched;
        this.browser = this.context.browser() ?? undefined;
        this.reusedBrowser = false;
      } else {
        const profile = this.config.attachProfileDir ?? path.join(this.config.dataDir, 'chrome-profile');
        if (!this.config.attachProfileDir) await mkdir(profile, { recursive: true, mode: 0o700 });
        // A personal profile is attached only when explicitly selected in config.
        this.browser = await this.connectFromPortFile(profile);
        this.reusedBrowser = !!this.browser;
        if (!this.browser && this.config.attachProfileDir) {
          throw new ForumError('BROWSER_NOT_ATTACHABLE', 'The selected Chrome/Thorium profile is not exposing a local debugging endpoint. Start that browser once with --remote-debugging-port=0 and --remote-debugging-address=127.0.0.1 using the same --user-data-dir, then retry. Existing browser processes are never stopped automatically.', { profileDirectory: profile });
        }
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
          this.child = spawn(findChrome(this.config), args, { stdio: 'ignore', windowsHide: this.config.headless, detached: this.config.keepBrowserAlive });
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
      }
      if (!this.context) throw new ForumError('BROWSER_START_FAILED', 'Chrome did not expose its persistent browser context.');
      this.page = this.context.pages().find(page => isForumDocument(page.url()))
        ?? (!this.config.attachProfileDir ? this.context.pages().find(page => page.url() === 'about:blank') : undefined)
        ?? await this.context.newPage();
      this.page.setDefaultTimeout(this.config.navigationTimeoutMs);
      await this.restoreCheckpoint(this.page);
      // Leave Chrome's network stack/cache untouched. Validate tool URLs before
      // navigation and the resulting document afterwards; do not intercept traffic.
      const connectedPage = this.page;
      this.pageResponseListener = response => {
        if (response.request().isNavigationRequest() && response.frame() === connectedPage.mainFrame()) {
          this.lastStatus = response.status();
          this.lastCloudflareChallenge = response.headers()['cf-mitigated']?.toLowerCase() === 'challenge';
          this.currentDocumentAt = new Date().toISOString();
          this.currentDocumentUrl = publicUrl(response.url());
        }
      };
      this.page.on('response', this.pageResponseListener);
      // Downloading attachments requires the explicit download tool; never auto-save.
      this.pageDownloadListener = download => { if (!this.explicitDownload) void download.cancel().catch(() => {}); };
      this.page.on('download', this.pageDownloadListener);
      this.disconnectListener = () => { this.page = undefined; this.context = undefined; this.browser = undefined; this.currentDocumentAt = undefined; this.currentDocumentUrl = undefined; };
      this.browser?.on('disconnected', this.disconnectListener);
      await chmod(this.config.dataDir, 0o700).catch(() => {});
      return this.page;
    } catch (error) {
      if (this.config.browserEngine === 'camoufox') {
        await this.context?.close().catch(() => {});
        this.context = undefined;
        this.browser = undefined;
        this.page = undefined;
      }
      await this.releaseLock();
      throw error;
    }
  }

  /** A bounded serialized queue includes waiting/start/navigation/body/checkpoint in its deadline. */
  withPage<T>(task: (page: Page) => Promise<T>, recover?: (error: unknown) => Promise<T>, signal = requestSignal.getStore()): Promise<T> {
    if (this.closing) return Promise.reject(new ForumError('SESSION_CLOSED', 'The browser session is shutting down.'));
    if (this.config.transport === 'solver') return Promise.reject(new ForumError('BROWSER_REQUIRED', 'This operation requires the normal browser session. Use UC_TRANSPORT=browser or auto for member search, sign-in and managed downloads; solver mode supports public reads and bounded board-title search.'));
    const next = this.operations.run(async operationSignal => {
      const check = () => { if (operationSignal.aborted) throw new ForumError('REQUEST_CANCELLED', 'The browser operation was cancelled.'); };
      try {
        check(); const page = await this.start(); check();
        const value = await requestSignal.run(operationSignal, () => task(page)); check();
        return value;
      } catch (error) { check(); if (recover) return await requestSignal.run(operationSignal, () => recover(error)); throw error; }
      finally { if (!operationSignal.aborted) await this.saveCheckpoint(); }
    }, signal);
    return next;
  }

  /** Only local navigation/search metadata, never cookie values or form tokens. */
  private async saveCheckpoint(): Promise<void> {
    if (!this.ownsLock || !this.browserId || !this.page || this.page.isClosed()) return;
    const file = path.join(this.config.dataDir, 'browser-state.json');
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const url = forumUrl(publicUrl(this.page.url()));
      const origin = await this.page.evaluate(() => performance.timeOrigin);
      const checkpoint = {
        version: 1, browserId: this.browserId, url, origin,
        lastStatus: this.lastStatus, cloudflareChallenge: this.lastCloudflareChallenge, lastRequestAt: this.lastRequestAt, retryAfter: this.retryAfter,
        pendingChallengeUrl: this.pendingChallengeUrl,
        pendingSearch: this.pendingSearch,
      };
      await writeFile(temporary, JSON.stringify(checkpoint), { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
    } catch { /* Session metadata is optional; Chrome remains the source of truth. */ }
    finally { await unlink(temporary).catch(() => {}); }
  }

  private async restoreCheckpoint(page: Page): Promise<void> {
    if (!this.reusedBrowser || !this.browserId) return;
    try {
      const file = path.join(this.config.dataDir, 'browser-state.json');
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 32_000) return;
      const saved = JSON.parse(await readFile(file, 'utf8'));
      if (saved.version !== 1 || saved.browserId !== this.browserId) return;
      const now = Date.now();
      if (Number.isFinite(saved.lastRequestAt) && saved.lastRequestAt >= 0 && saved.lastRequestAt <= now) this.lastRequestAt = saved.lastRequestAt;
      if (Number.isFinite(saved.retryAfter) && saved.retryAfter > now && saved.retryAfter <= now + 86_400_000) this.retryAfter = saved.retryAfter;
      if (!sameForumPage(saved.url, page.url())) return;
      const origin = await page.evaluate(() => performance.timeOrigin);
      if (Number.isFinite(origin) && origin === saved.origin && Number.isInteger(saved.lastStatus) && saved.lastStatus >= 100 && saved.lastStatus <= 599) {
        this.lastStatus = saved.lastStatus;
        this.lastCloudflareChallenge = saved.cloudflareChallenge === true;
      }
      if (typeof saved.pendingChallengeUrl === 'string' && sameForumPage(saved.pendingChallengeUrl, page.url())) this.pendingChallengeUrl = forumUrl(saved.pendingChallengeUrl);
      if (saved.pendingSearch && typeof saved.pendingSearch.key === 'string' && saved.pendingSearch.key.length <= 1000 && ['form', 'results'].includes(saved.pendingSearch.phase)) {
        const parts = JSON.parse(saved.pendingSearch.key);
        if (Array.isArray(parts) && parts.length === 4 && typeof parts[0] === 'string' && typeof parts[1] === 'boolean' && typeof parts[2] === 'string' && typeof parts[3] === 'string') this.pendingSearch = { key: saved.pendingSearch.key, phase: saved.pendingSearch.phase };
      }
    } catch { /* Corrupt/old checkpoints never replace Chrome's own profile. */ }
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
        let fetchedAt = this.currentDocumentAt;
        if (!fetchedAt || this.currentDocumentUrl !== publicUrl(page.url())) {
          // performance.timeOrigin survives an MCP reconnection, so reused DOM
          // keeps its original navigation time instead of claiming a fresh fetch.
          let origin: number | undefined;
          try { origin = await page.evaluate(() => performance.timeOrigin); } catch { /* Page may still be changing. */ }
          fetchedAt = Number.isFinite(origin) && origin! > 0 && origin! <= Date.now() ? new Date(origin!).toISOString() : new Date().toISOString();
          this.currentDocumentAt = fetchedAt;
          this.currentDocumentUrl = publicUrl(page.url());
        }
        return { url: publicUrl(page.url()), html, title: load(html)('title').text(), status: this.lastStatus === status ? status : this.lastStatus, cloudflareChallenge: this.lastCloudflareChallenge, fetchedAt, fromCache: false, transport: 'existing_document' };
      } catch (error) {
        if (page.isClosed() || !/navigat|context was destroyed/i.test(error instanceof Error ? error.message : '')) throw error;
        await delay(200);
      }
    }
    throw new ForumError('NAVIGATION_IN_PROGRESS', 'The page is still changing during site verification. Retry when the Chrome page has settled.');
  }

  private async inspect(page: Page, status: number): Promise<PageSnapshot> {
    let snapshot = await this.snapshot(page, status);
    let state = identifyAccess(snapshot.html, snapshot.url, snapshot.status, snapshot.cloudflareChallenge);
    const deadline = Date.now() + this.config.challengeWaitMs;
    while (state === 'challenge' && Date.now() < deadline && !page.isClosed() && !this.closing) {
      // Only wait for Chrome/the person to finish the normal challenge. No clicks or solver.
      await delay(1000);
      snapshot = await this.snapshot(page, this.lastStatus);
      state = identifyAccess(snapshot.html, snapshot.url, snapshot.status, snapshot.cloudflareChallenge);
    }
    return this.requireReadable(snapshot, state);
  }

  private requireReadable(snapshot: PageSnapshot, state = identifyAccess(snapshot.html, snapshot.url, snapshot.status, snapshot.cloudflareChallenge)): PageSnapshot {
    if (state === 'rate_limited') {
      this.retryAfter = Math.max(this.retryAfter, Date.now() + 60_000);
      throw new ForumError('RATE_LIMITED', 'The forum rate-limited this session. Wait before retrying.', { retryAfterSeconds: Math.ceil((this.retryAfter - Date.now()) / 1000) });
    }
    if (state === 'challenge') {
      this.pendingChallengeUrl = snapshot.url;
      throw new ForumError('CHALLENGE_REQUIRED', this.config.headless
        ? 'This headless session requires site verification. Stop this MCP session, run auth once with UC_HEADLESS=false using the same browser profile, then restart headless. No visible browser is opened automatically.'
        : 'Complete the normal Cloudflare verification in the connected browser window, then retry. No challenge bypass is attempted.', { url: snapshot.url, headless: this.config.headless, automaticVisibleFallback: false });
    }
    if (state === 'login_required') throw new ForumError('LOGIN_REQUIRED', this.config.headless
      ? 'This headless profile requires forum sign-in. Stop this MCP session, run auth once with UC_HEADLESS=false using the same profile, then restart headless.'
      : 'This forum page requires sign-in. Use open_session, sign in in the connected browser window, then retry.', { url: snapshot.url, headless: this.config.headless });
    if (state !== 'ok') throw new ForumError('PAGE_UNAVAILABLE', 'The forum did not return a readable page.', { url: snapshot.url, status: snapshot.status });
    // Do not accept a redirect to another host as forum content.
    forumUrl(snapshot.url);
    this.pendingChallengeUrl = undefined;
    return snapshot;
  }

  private async currentDocument(page: Page, input: string, allowRecent = true): Promise<PageSnapshot | undefined> {
    if (!sameForumPage(page.url(), input)) return;
    const snapshot = await this.snapshot(page);
    const state = identifyAccess(snapshot.html, snapshot.url, snapshot.status, snapshot.cloudflareChallenge);
    // Preserve a pending challenge rather than destroying its verification state.
    if (state === 'challenge' || state === 'ok' && this.pendingChallengeUrl && sameForumPage(snapshot.url, this.pendingChallengeUrl)) {
      this.metrics.documentReuses++;
      return this.inspect(page, this.lastStatus);
    }
    // A stale permission/error page must not hide a newer sign-in performed in
    // another tab. Retrying after its cooldown should make a real request.
    if (state !== 'ok' || !allowRecent) return;
    if (Date.now() - Date.parse(snapshot.fetchedAt) > this.config.cacheTtlMs) return;
    this.metrics.documentReuses++;
    return this.requireReadable(snapshot);
  }

  private async document(page: Page, input: string, fresh: boolean): Promise<PageSnapshot> {
    const current = await this.currentDocument(page, input, !fresh);
    if (current) return current;
    if (this.config.browserFetch && isForumDocument(page.url())) {
      const currentPage = await this.snapshot(page);
      if (identifyAccess(currentPage.html, currentPage.url, currentPage.status, currentPage.cloudflareChallenge) === 'ok') {
        await this.throttle();
        this.metrics.browserFetches++;
        const result = await readInBrowser(page, input, this.config.navigationTimeoutMs, fresh);
        if (result.ok) {
          if (result.status === 429) this.setRetryAfter(result.retryAfter);
          const snapshot: PageSnapshot = { ...result, url: publicUrl(result.url), title: load(result.html)('title').text(), fromCache: false, transport: 'browser_fetch' };
          const state = identifyAccess(snapshot.html, snapshot.url, snapshot.status, snapshot.cloudflareChallenge);
          if (state === 'ok' || state === 'login_required' || state === 'rate_limited') return this.requireReadable(snapshot, state);
          // A fetch cannot execute an interstitial; let ordinary navigation show it.
        }
      }
    }
    return this.navigateInPage(page, input);
  }

  async navigateInPage(page: Page, input: string): Promise<PageSnapshot> {
    const url = forumUrl(input);
    await this.throttle();
    this.metrics.navigations++;
    let response;
    try { response = await page.goto(url, { waitUntil: this.config.browserEngine === 'camoufox' ? 'load' : 'domcontentloaded', timeout: this.config.navigationTimeoutMs }); }
    catch (error) {
      throw new ForumError('NAVIGATION_FAILED', 'Chrome could not load the forum page.', { url, reason: error instanceof Error ? error.message.split('\n')[0] : 'navigation failed' });
    }
    this.lastStatus = response?.status() ?? 200;
    this.lastCloudflareChallenge = response?.headers?.()['cf-mitigated']?.toLowerCase() === 'challenge';
    if (this.lastStatus === 429) {
      this.setRetryAfter(response?.headers()['retry-after']);
    }
    return { ...await this.inspect(page, this.lastStatus), transport: 'navigation' };
  }

  private setRetryAfter(header?: string): void {
    const now = Date.now();
    const numeric = header?.trim() ? Number(header) : Number.NaN;
    const duration = Number.isFinite(numeric) ? numeric * 1000 : header ? Date.parse(header) - now : 60_000;
    this.retryAfter = Math.max(this.retryAfter, now + Math.min(86_400_000, Math.max(60_000, Number.isFinite(duration) ? duration : 60_000)));
  }

  async read(input: string, fresh = false): Promise<PageSnapshot> {
    if (this.closing) throw new ForumError('SESSION_CLOSED', 'The browser session is shutting down.');
    if (requestSignal.getStore()?.aborted) throw new ForumError('REQUEST_CANCELLED', 'The forum read was cancelled.');
    const url = forumUrl(input);
    const nativeSearchResult = new URL(url).pathname === '/forum/search.php' && new URL(url).searchParams.has('searchid');
    if (nativeSearchResult && this.config.transport === 'solver') throw new ForumError('BROWSER_REQUIRED', 'Saved native search results require their normal browser session.');
    if (!nativeSearchResult && (this.config.transport === 'solver' || this.solverPreferred)) return this.solver.get(url, { fresh, signal: requestSignal.getStore() });
    const cached = this.cache.get(url);
    if (!fresh && cached && cached.expiresAt > Date.now()) { this.metrics.cacheHits++; return { ...cached.snapshot, fromCache: true }; }
    return this.withPage(async page => {
      if (this.solverPreferred && !nativeSearchResult) return this.solver.get(url, { fresh, signal: requestSignal.getStore() });
      // Recheck after acquiring the queue: concurrent identical reads share the result.
      const existing = this.cache.get(url);
      if (!fresh && existing && existing.expiresAt > Date.now()) { this.metrics.cacheHits++; return { ...existing.snapshot, fromCache: true }; }
      const snapshot = await this.document(page, url, fresh);
      requestSignal.getStore()?.throwIfAborted();
      this.cache.set(url, { snapshot, expiresAt: Date.now() + this.config.cacheTtlMs });
      while (this.cache.size > this.config.maxCachePages) this.cache.delete(this.cache.keys().next().value!);
      return snapshot;
    }, async error => {
      if (nativeSearchResult || this.config.transport === 'browser' || !this.config.htmlSolverUrl || !(error instanceof ForumError) || error.code !== 'CHALLENGE_REQUIRED') throw error;
      this.solverPreferred = true;
      this.cache.clear();
      return this.solver.get(url, { fresh, signal: requestSignal.getStore() });
    });
  }

  /** Form-based search keeps the page's own security token inside the browser. */
  async search(query: string, options: { titleOnly?: boolean; author?: string; sortBy?: string } = {}): Promise<PageSnapshot> {
    const key = JSON.stringify([query.trim(), options.titleOnly ?? true, options.author ?? '', options.sortBy ?? '']);
    return this.withPage(async page => {
      const cached = this.searchCache.get(key);
      if (cached && cached.expiresAt > Date.now()) { this.metrics.cacheHits++; return { ...cached.snapshot, fromCache: true }; }
      let recoveredForm = false;
      if (this.pendingSearch?.key === key && this.pendingSearch.phase === 'results' && this.pendingChallengeUrl && sameForumPage(page.url(), this.pendingChallengeUrl)) {
        // Resume the already submitted search after normal verification. A
        // second POST would discard its result and may trigger another check.
        const snapshot = await this.inspect(page, this.lastStatus);
        if (!isAdvancedSearchForm(snapshot.html)) {
          this.pendingSearch = undefined;
          this.rememberSearch(key, snapshot);
          return snapshot;
        }
        // A verification redirect can discard the POST body and return the
        // empty advanced form. Submit once with the original requested query.
        recoveredForm = true;
      }
      this.pendingSearch = { key, phase: 'form' };
      const formUrl = `${FORUM_HOME}search.php`;
      if (!recoveredForm) {
        const current = new URL(page.url());
        if (isForumDocument(current.href) && current.pathname === '/forum/search.php' && isAdvancedSearchForm((await this.snapshot(page)).html)) {
          await this.inspect(page, this.lastStatus);
        } else {
          await this.currentDocument(page, formUrl) ?? await this.navigateInPage(page, formUrl);
        }
      }
      const advancedQuery = page.locator('form[action*="search.php"]:has(select[name="titleonly"]) input[name="query"]:visible').first();
      const queryField = await advancedQuery.count() ? advancedQuery : page.locator('form[action*="search.php"] input[name="query"]:visible').first();
      if (!await queryField.count()) throw new ForumError('SEARCH_UNAVAILABLE', 'The forum did not expose a search form. Authentication may be required; browse_subforum remains available.');
      const form = queryField.locator('xpath=ancestor::form');
      await queryField.fill(query);
      const author = form.locator('input[name="searchuser"]').first();
      if (await author.count()) await author.fill(options.author ?? '');
      const titleOnly = form.locator('select[name="titleonly"]').first();
      if (await titleOnly.count()) await titleOnly.selectOption(options.titleOnly === false ? '0' : '1');
      const sort = form.locator('select[name="sortby"]').first();
      if (await sort.count()) await sort.selectOption(options.sortBy ?? 'lastpost');
      await this.throttle();
      this.pendingSearch = { key, phase: 'results' };
      this.metrics.navigations++;
      const namedSubmitter = form.locator('[type="submit"][name="dosearch"]').first();
      const submitter = await namedSubmitter.count() ? namedSubmitter : form.locator('input[type="submit"], button[type="submit"]').first();
      if (!await submitter.count()) throw new ForumError('SEARCH_UNAVAILABLE', 'The forum did not expose a search submit button.');
      const response = await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: this.config.navigationTimeoutMs }),
        // Ordinary browser click runs page handlers and includes the search
        // button's value; save-preferences buttons are never selected.
        submitter.click(),
      ]).then(([response]) => response).catch(() => { throw new ForumError('SEARCH_FAILED', 'The forum search form did not complete its navigation.'); });
      this.lastStatus = response?.status() ?? 200;
      this.lastCloudflareChallenge = response?.headers?.()['cf-mitigated']?.toLowerCase() === 'challenge';
      if (this.lastStatus === 429) this.setRetryAfter(response?.headers()['retry-after']);
      const snapshot = await this.inspect(page, this.lastStatus);
      this.pendingSearch = undefined;
      if (isAdvancedSearchForm(snapshot.html)) throw new ForumError('SEARCH_FAILED', 'The forum returned its search form without processing the query. No empty result is inferred. Retry after checking the connected browser.');
      this.rememberSearch(key, snapshot);
      return { ...snapshot, transport: 'navigation' };
    });
  }

  private rememberSearch(key: string, snapshot: PageSnapshot): void {
    this.searchCache.set(key, { snapshot, expiresAt: Date.now() + this.config.cacheTtlMs });
    while (this.searchCache.size > 10) this.searchCache.delete(this.searchCache.keys().next().value!);
  }

  async openSession(input?: string): Promise<SessionStatus> {
    return this.withPage(async page => {
      if (input === undefined && isForumDocument(page.url())) {
        const status = await this.statusInPage(page);
        if (status.state === 'challenge') this.pendingChallengeUrl = status.url;
        return status;
      }
      const target = input ?? FORUM_HOME;
      try {
        const snapshot = await this.currentDocument(page, target) ?? await this.navigateInPage(page, target);
        for (const url of new Set([forumUrl(target), snapshot.url])) this.cache.set(url, { snapshot, expiresAt: Date.now() + this.config.cacheTtlMs });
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
    const access: AccessState = identifyAccess(html, snapshot.url, snapshot.status, snapshot.cloudflareChallenge);
    const authentication = identifyAuthentication(html);
    const authenticated = authentication.state === 'signed_in';
    const username = authenticated ? $('#navbar_username').text().trim() || $('.welcomelink a, .navbar a[href*="/members/"]').first().text().trim() || undefined : undefined;
    let cookies: CookieSummary | { available: false } = { available: false };
    try {
      if (this.context) cookies = summarizeCookies(await this.context.cookies([FORUM_HOME]));
    } catch { /* Diagnostics must not fail when Chrome is closing. */ }
    return {
      state: access === 'ok' ? 'ready' : access,
      authenticated, username, url: snapshot.url, title: snapshot.title, headless: this.config.headless,
      keepBrowserAlive: this.config.keepBrowserAlive, reusedBrowser: this.reusedBrowser, cookies,
      browserOwnership: this.config.attachProfileDir ? 'attached' : 'managed',
      browserEngine: this.config.browserEngine,
      authenticationState: authentication.state,
      ...(authentication.source ? { authenticationSource: authentication.source } : {}),
      ...(authenticated ? { authenticatedFrom: authentication.source } : {}),
      ...(this.config.headless && (access === 'challenge' || !authenticated) ? { guidance: access === 'challenge'
        ? 'Headless verification requires a one-time auth run with UC_HEADLESS=false and the same profile after stopping MCP. No visible window opens automatically.'
        : 'This headless page does not establish forum sign-in. If member search is needed, stop MCP and run auth once with UC_HEADLESS=false using the same profile, then reconnect headless.' } : !authenticated ? { guidance: authentication.state === 'guest'
        ? 'The forum identifies this session as a guest. Public reads can work while member search requires sign-in in this browser. Cookie presence alone does not establish sign-in.'
        : 'The current page does not establish forum sign-in. If member-only search or downloads require sign-in, use the connected browser window and retry.' } : {}),
    };
  }

  async status(): Promise<SessionStatus> {
    // Do not start Chrome solely to inspect status.
    const inspect = async () => ({ ...(this.page && !this.page.isClosed() ? await this.statusInPage(this.page) : { state: 'not_started' as const, authenticated: false, headless: this.config.headless, keepBrowserAlive: this.config.keepBrowserAlive, browserEngine: this.config.browserEngine }), transport: this.config.transport, htmlSolver: { ...this.solver.status(), fallbackTriggered: this.solverPreferred } });
    return this.page && !this.page.isClosed() ? this.operations.run(inspect, requestSignal.getStore()) : inspect();
  }

  cacheStats() { return { browserQueue: this.operations.status(), pages: this.cache.size, searchResults: this.searchCache.size, ttlMs: this.config.cacheTtlMs, requests: { ...this.metrics }, htmlSolver: this.solver.status() }; }
  clearCache(): { removed: number } { const removed = this.cache.size + this.searchCache.size + this.solver.clearCache(); this.cache.clear(); this.searchCache.clear(); return { removed }; }

  async download(input: string, expectedSha256?: string) {
    if (!this.config.enableDownloads) throw new ForumError('DOWNLOADS_DISABLED', 'Set UC_ENABLE_DOWNLOADS=true in the MCP server configuration to enable explicit attachment downloads.');
    if (this.config.browserEngine === 'camoufox') throw new ForumError('DOWNLOAD_BACKEND_UNAVAILABLE', 'Managed attachment downloads currently require the Chromium engine. Camoufox supports forum reads and passive attachment metadata.');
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

  private removeListeners(): void {
    if (this.page && this.pageResponseListener) this.page.off('response', this.pageResponseListener);
    if (this.page && this.pageDownloadListener) this.page.off('download', this.pageDownloadListener);
    if (this.browser && this.disconnectListener) this.browser.off('disconnected', this.disconnectListener);
  }

  private async disconnect(closeBrowser: boolean): Promise<void> {
    const browser = this.browser;
    if (!this.operations.status().quarantined) await this.saveCheckpoint();
    this.removeListeners();
    if (this.config.browserEngine === 'camoufox') {
      await this.context?.close().catch(() => {});
    } else if (browser?.isConnected()) {
      if (closeBrowser && !this.config.attachProfileDir) {
        const cdp = await browser.newBrowserCDPSession().catch(() => undefined);
        await cdp?.send('Browser.close').catch(() => {});
      }
      // A CDP browser.close() only detaches our client. Chrome, its session
      // cookies and the current verified page intentionally stay alive.
      await browser.close().catch(() => {});
    }
    this.page = undefined;
    this.context = undefined;
    this.browser = undefined;
    this.browserId = undefined;
    this.lastStatus = 200;
    this.lastCloudflareChallenge = false;
    this.currentDocumentAt = undefined;
    this.currentDocumentUrl = undefined;
    this.pendingChallengeUrl = undefined;
    this.pendingSearch = undefined;
    this.clearCache();
    this.child?.unref();
    this.child = undefined;
    await this.releaseLock();
  }

  /** Explicit user action: close only this dedicated Chrome; retain the profile. */
  async closeSession(): Promise<{ closed: boolean; detached: boolean; profileRetained: true }> {
    if (this.config.transport === 'solver') { this.solver.clearCache(); return { closed: false, detached: false, profileRetained: true }; }
    const task = this.operations.run(async () => {
      if (!this.ownsLock) await this.lock();
      if (this.config.browserEngine !== 'camoufox' && !this.browser?.isConnected()) this.browser = await this.connectFromPortFile(this.config.attachProfileDir ?? path.join(this.config.dataDir, 'chrome-profile'));
      const connected = !!this.browser?.isConnected();
      const closed = connected && !this.config.attachProfileDir;
      await this.disconnect(true);
      return { closed, detached: connected, profileRetained: true as const };
    }, requestSignal.getStore());
    return task;
  }

  async close(): Promise<void> {
    this.closing = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.operations.idle(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1000); })]);
    if (timer) clearTimeout(timer);
    this.operations.close();
    await this.solver.close();
    await this.disconnect(!this.config.keepBrowserAlive);
  }
}
