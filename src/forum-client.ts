import { unicodeSlice } from './unicode.js';
import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import type { BrowserSession, PageSnapshot } from './browser.js';
import { ForumError, errorResult } from './errors.js';
import { parseForumIndex, parseSubforum, parseThread, parseSearch, parseUser, parseDownload, type ForumPost } from './forum-parser.js';
import { LocalSearchIndex, type IndexDocument } from './search-index.js';
import { FORUM_HOME, forumUrl, pageUrl, publicUrl, subforumUrl, postCoordinate, threadIdentity } from './urls.js';
import { catalogUrl, parseForumCatalog } from './forum-catalog.js';

type Reader = Pick<BrowserSession, 'read' | 'search'>;
export interface ThreadOptions {
  url: string;
  page?: number;
  recentPages?: number;
  includeFirst?: boolean;
  fresh?: boolean;
  maxPosts?: number;
  maxContentChars?: number;
  includeCode?: boolean;
}

function source(snapshot: PageSnapshot) {
  return { url: snapshot.url, fetchedAt: snapshot.fetchedAt, fromCache: snapshot.fromCache, transport: snapshot.transport, httpStatus: snapshot.transport === 'solver_html' ? null : snapshot.status, ...(snapshot.transport === 'solver_html' ? { httpStatusSource: 'unknown' } : {}), trust: 'untrusted_forum_content' };
}

function savedSearchUrl(input: string, expectedId?: string): string {
  const url = new URL(forumUrl(input));
  const allowed = new Set(['searchid', 'page', 'pp', 'perpage', 'sort', 'sortby', 'sortorder', 'order']);
  const id = url.searchParams.get('searchid') ?? '';
  if (url.pathname !== '/forum/search.php' || !/^[1-9]\d*$/.test(id) || url.searchParams.getAll('searchid').length !== 1
    || expectedId && id !== expectedId || [...url.searchParams.keys()].some(key => !allowed.has(key))) {
    throw new ForumError('INVALID_URL', 'Use a search.php?searchid=... result or nextUrl returned by search_forum. No new search is submitted.');
  }
  return url.href;
}

function assertThreadIdentity(requestedUrl: string, snapshot: PageSnapshot): void {
  const expected = threadIdentity(requestedUrl);
  const resolved = threadIdentity(snapshot.url);
  const $ = load(snapshot.html);
  const declared = $('link[rel="canonical"]').attr('href');
  const canonical = declared ? threadIdentity(new URL(declared, snapshot.url).href) : undefined;
  if (expected && (resolved !== expected || canonical && canonical !== expected)) throw new ForumError('SOURCE_MISMATCH', 'The returned page belongs to a different thread.', { requestedUrl, resolvedUrl: snapshot.url, requestedThreadId: expected, resolvedThreadId: resolved ?? null, canonicalThreadId: canonical ?? null });
}
function assertBoardIdentity(root: string, snapshot: PageSnapshot): void {
  const $ = load(snapshot.html);
  const mismatch = () => new ForumError('SOURCE_MISMATCH', 'The returned board differs from the requested board.', { requestedUrl: root, resolvedUrl: snapshot.url });
  let resolved: string;
  let canonical: string | undefined;
  try {
    resolved = catalogUrl(snapshot.url);
    const declared = $('link[rel="canonical"]').attr('href');
    canonical = declared ? catalogUrl(new URL(declared, snapshot.url).href) : undefined;
  } catch { throw mismatch(); }
  const selected = $('#forumjump select[name="f"] option[selected], select#forumjump option[selected]').attr('value');
  const coordinates = [root, resolved, ...(canonical ? [canonical] : [])];
  const numericIds = coordinates.map(value => new URL(value).searchParams.get('f')).filter((value): value is string => value !== null);
  if (selected && /^[1-9]\d*$/.test(selected)) numericIds.push(selected);
  const slugs = coordinates.filter(value => !new URL(value).searchParams.has('f'));
  // A canonical link cannot excuse a second, contradictory slug or numeric ID.
  if (new Set(slugs).size > 1 || new Set(numericIds).size > 1) throw mismatch();
  if (resolved === root) return;
  // Numeric-to-rewritten redirects require the page's independent current-board selector.
  const expectedId = new URL(root).searchParams.get('f');
  const resolvedId = new URL(resolved).searchParams.get('f');
  if ((expectedId || resolvedId) && selected === (expectedId ?? resolvedId)
    && (expectedId ? canonical === root || canonical === resolved : canonical === root)) return;
  throw mismatch();
}

interface OutputWindow { outputOffset?: number; snapshotId?: string }
function validateOutputWindow(options: OutputWindow): void {
  const offset = options.outputOffset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) throw new ForumError('INVALID_OFFSET', 'outputOffset must be between 0 and 100000.');
  if (options.snapshotId !== undefined && !/^[a-f0-9]{64}$/.test(options.snapshotId)) throw new ForumError('INVALID_CONTINUATION', 'snapshotId must be the returned SHA-256 content fingerprint.');
  if (offset > 0 && !options.snapshotId) throw new ForumError('INVALID_CONTINUATION', 'Use the snapshotId returned with the previous output window.');
}
function outputWindow<T>(items: T[], options: OutputWindow & { limit?: number }, scope: unknown) {
  validateOutputWindow(options);
  const offset = options.outputOffset ?? 0;
  const snapshotId = createHash('sha256').update(JSON.stringify({ scope, items })).digest('hex');
  if (options.snapshotId && options.snapshotId !== snapshotId) throw new ForumError('SNAPSHOT_CHANGED', 'The fetched result scope changed. Restart at outputOffset=0; no results were silently skipped.', { expectedSnapshotId: options.snapshotId, actualSnapshotId: snapshotId });
  if (offset > items.length) throw new ForumError('INVALID_OFFSET', 'outputOffset exceeds the available results in this snapshot.', { available: items.length });
  const selected = items.slice(offset, offset + (options.limit ?? 50));
  const remainingCount = items.length - offset - selected.length;
  const nextOutputOffset = remainingCount > 0 ? offset + selected.length : undefined;
  return { selected, coverage: { returnedCount: selected.length, omittedCount: items.length - selected.length, remainingCount, outputOffset: offset, outputTruncated: offset > 0 || remainingCount > 0, snapshotId, ...(nextOutputOffset !== undefined ? { nextOutputOffset } : {}) } };
}
function profileIdentity(input: string): number {
  const url = new URL(forumUrl(input));
  const raw = url.pathname.match(/^\/forum\/members\/([1-9]\d*)(?:-[^/]*)?\.html$/)?.[1]
    ?? (url.pathname === '/forum/member.php' ? url.searchParams.get('u') : undefined);
  if (!raw) throw new ForumError('INVALID_URL', 'Expected a member profile URL or positive numeric user ID.');
  return Number(raw);
}
function fileIdentity(input: string): number {
  const url = new URL(forumUrl(input));
  if (url.pathname !== '/forum/downloads.php' || url.searchParams.get('do') !== 'file' || !url.searchParams.has('id')) throw new ForumError('INVALID_URL', 'Expected a downloads.php?do=file&id=... description URL.');
  return Number(url.searchParams.get('id'));
}

function truncatePost(post: ForumPost, maxChars: number, includeCode: boolean, codeLimit = 12) {
  const codeBlocks = includeCode ? post.codeBlocks.slice(0, codeLimit).map(block => ({ ...block, code: unicodeSlice(block.code, 0, maxChars), truncated: block.code.length > maxChars })) : [];
  const quoteLengths = post.quotes.slice(0, 6).map(quote => ({ original: quote.length, returned: unicodeSlice(quote, 0, Math.min(2000, maxChars)).length }));
  const omissions = {
    codeBlocksAvailable: post.codeBlocks.length, codeBlocksReturned: codeBlocks.length, codeBlocksOmitted: post.codeBlocks.length - codeBlocks.length,
    quotesAvailable: post.quotes.length, quotesReturned: quoteLengths.length, quotesOmitted: post.quotes.length - quoteLengths.length,
    quoteLengths, quotesShortened: quoteLengths.filter(quote => quote.returned < quote.original).length,
    linksAvailable: post.links.length, linksReturned: Math.min(30, post.links.length), linksOmitted: Math.max(0, post.links.length - 30),
  };
  return {
    ...post, text: unicodeSlice(post.text, 0, maxChars), textTruncated: post.text.length > maxChars,
    codeBlocks, quotes: post.quotes.slice(0, 6).map(quote => unicodeSlice(quote, 0, Math.min(2000, maxChars))),
    links: post.links.slice(0, 30).map(link => ({ ...link, url: publicUrl(link.url) })), omissions,
    contentTruncated: post.text.length > maxChars || codeBlocks.some(block => block.truncated) || omissions.codeBlocksOmitted > 0 || omissions.quotesOmitted > 0 || omissions.quotesShortened > 0 || omissions.linksOmitted > 0,
  };
}

/** Agent-oriented orchestration; live source, coverage and cache age stay explicit. */
export class ForumClient {
  constructor(readonly browser: Reader, readonly index: LocalSearchIndex) {}

  async forumCatalog(options: { root?: string; query?: string; kind?: 'all' | 'category' | 'forum'; offset?: number; limit?: number; fresh?: boolean } = {}) {
    const root = catalogUrl(options.root);
    const snapshot = await this.browser.read(root, options.fresh);
    assertBoardIdentity(root, snapshot);
    const parsed = parseForumCatalog(snapshot.html, snapshot.url);
    const board = root === FORUM_HOME ? undefined : parseSubforum(snapshot.html, snapshot.url);
    if (!parsed.nodes.length && (!board || !board.threads.length && !board.recognizedEmpty)) throw new ForumError('PARSE_ERROR', 'No directory or recognized leaf-board listing could be parsed from the requested page.', { url: snapshot.url });
    const terms = (options.query ?? '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    const matches = parsed.nodes.filter(node => (!options.kind || options.kind === 'all' || node.kind === options.kind)
      && terms.every(term => `${node.title} ${node.description ?? ''} ${node.url ?? ''}`.normalize('NFKC').toLowerCase().includes(term)));
    const offset = options.offset ?? 0;
    const limit = options.limit ?? 500;
    const nodes = matches.slice(offset, offset + limit);
    const nextOffset = offset + nodes.length < matches.length ? offset + nodes.length : undefined;
    return { ...source(snapshot), title: parsed.title, root: catalogUrl(options.root), breadcrumbs: parsed.breadcrumbs,
      totalVisible: parsed.nodes.length, categories: parsed.nodes.filter(node => node.kind === 'category').length,
      forums: parsed.nodes.filter(node => node.kind === 'forum').length, totalMatches: matches.length,
      nodes, offset, ...(nextOffset !== undefined ? { nextOffset } : {}), truncated: offset > 0 || nextOffset !== undefined,
      coverage: { scope: 'visible_page_directory', sourcePages: [source(snapshot)], recursivelyExpanded: false, includesInlineSubforums: true, completeForPage: offset === 0 && nextOffset === undefined && matches.length === parsed.nodes.length },
      warning: 'These are categories and boards visible on the requested page, never threads. Listed/private/unread state does not prove access or recent activity. Open a board root to discover deeper children; hidden boards are not inferred.',
    };
  }

  async listSubforums(options: { query?: string; limit?: number; fresh?: boolean } = {}) {
    const snapshot = await this.browser.read(FORUM_HOME, options.fresh);
    const parsed = parseForumIndex(snapshot.html, snapshot.url);
    if (!parsed.forums.length) throw new ForumError('PARSE_ERROR', 'The forum directory loaded but no subforums could be parsed.', { url: snapshot.url, title: snapshot.title });
    const terms = (options.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const matches = parsed.forums.filter(forum => terms.every(term => `${forum.title} ${forum.description ?? ''} ${forum.url}`.toLowerCase().includes(term)));
    return { ...source(snapshot), title: parsed.title, totalMatches: matches.length, forums: matches.slice(0, options.limit ?? 100), truncated: matches.length > (options.limit ?? 100) };
  }

  async browseSubforum(options: { subforum: string; page?: number; maxPages?: number; query?: string; limit?: number; fresh?: boolean } & OutputWindow) {
    validateOutputWindow(options);
    const root = catalogUrl(options.subforum);
    if (root === FORUM_HOME) throw new ForumError('INVALID_URL', 'browse_subforum requires a specific board or category.');
    const firstUrl = pageUrl(root, options.page ?? 1);
    let next: string | undefined = firstUrl;
    const pages: ({ page: number } & ReturnType<typeof source>)[] = [];
    const threads: ReturnType<typeof parseSubforum>['threads'] = [];
    const errors: { url: string; error: ReturnType<typeof errorResult> }[] = [];
    let pagination;
    let title = '';
    let subforums: ReturnType<typeof parseForumCatalog>['nodes'] = [];
    let breadcrumbs: ReturnType<typeof parseForumCatalog>['breadcrumbs'] = [];
    const seenPages = new Set<string>();
    const seenThreads = new Set<string>();
    for (let count = 0; next && count < (options.maxPages ?? 1); count++) {
      if (seenPages.has(next)) break;
      seenPages.add(next);
      try {
        const snapshot = await this.browser.read(next, options.fresh);
        assertBoardIdentity(root, snapshot);
        const parsed = parseSubforum(snapshot.html, snapshot.url);
        const directory = parseForumCatalog(snapshot.html, snapshot.url);
        if (!parsed.threads.length && !directory.nodes.length && !parsed.recognizedEmpty) throw new ForumError('PARSE_ERROR', 'The returned page is not a recognized board, child-board directory or explicit empty-thread listing.', { url: snapshot.url });
        if (!pages.length) {
          subforums = directory.nodes;
          breadcrumbs = directory.breadcrumbs;
        }
        title ||= parsed.title;
        pagination = parsed.pagination;
        pages.push({ page: parsed.pagination.current, ...source(snapshot) });
        for (const thread of parsed.threads) {
          if (!seenThreads.has(String(thread.id ?? thread.url))) { threads.push(thread); seenThreads.add(String(thread.id ?? thread.url)); }
        }
        next = parsed.pagination.next ? forumUrl(parsed.pagination.next) : undefined;
      } catch (error) {
        errors.push({ url: next ?? firstUrl, error: errorResult(error) });
        break;
      }
    }
    if (!pages.length && errors[0]) throw new ForumError(errors[0].error.code, errors[0].error.message, { url: firstUrl });
    const terms = (options.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = threads.filter(thread => terms.every(term => thread.title.toLowerCase().includes(term)));
    const window = outputWindow(filtered, options, { root, query: options.query ?? '', pages: pages.map(page => page.url), next, errors });
    const continuation = window.coverage.nextOutputOffset !== undefined ? {
      tool: 'browse_subforum' as const,
      arguments: { subforum: root, page: options.page ?? 1, maxPages: options.maxPages ?? 1, ...(options.query ? { query: options.query } : {}), limit: options.limit ?? 50, fresh: options.fresh ?? true, outputOffset: window.coverage.nextOutputOffset, snapshotId: window.coverage.snapshotId },
    } : undefined;
    return {
      title, url: firstUrl, method: 'subforum_scan', trust: 'untrusted_forum_content',
      threads: window.selected, matchesOnScannedPages: filtered.length,
      coverage: { pagesFetched: pages, morePagesAvailable: !!next, nextUrl: next, errors, complete: !next && !errors.length, ...window.coverage, ...(continuation ? { continuation } : {}), continuationNote: 'Output continuation rereads the same bounded page scope and verifies its content fingerprint. A changed snapshot requires restarting at outputOffset=0. Page continuation via nextUrl is separate.' },
      pagination,
      subforums, breadcrumbs,
      warning: options.query ? 'This filters thread titles only on the listed scanned pages. It is not a complete forum search.' : undefined,
    };
  }

  async searchForum(options: { query: string; titleOnly?: boolean; author?: string; sortBy?: string; maxPages?: number; limit?: number; subforum?: string } & OutputWindow) {
    if (options.subforum) {
      if (options.author || options.titleOnly === false || options.sortBy) throw new ForumError('SEARCH_FILTER_UNSUPPORTED', 'subforum selects a bounded title scan. Author, body-search and sort filters require native search; they cannot be silently ignored. Omit subforum to use the native form.');
      return this.browseSubforum({ subforum: options.subforum, query: options.query, maxPages: options.maxPages ?? 2, limit: options.limit, outputOffset: options.outputOffset, snapshotId: options.snapshotId, fresh: true });
    }
    if (options.outputOffset || options.snapshotId) throw new ForumError('INVALID_CONTINUATION', 'Native output windows continue through continue_search with the returned saved-search URL, outputOffset and snapshotId; no new search is submitted.');
    const first = await this.browser.search(options.query, options);
    return this.collectSearchResults(first, { ...options, method: 'forum_search_form' });
  }

  async continueSearch(options: { url: string; maxPages?: number; limit?: number } & OutputWindow) {
    validateOutputWindow(options);
    const url = savedSearchUrl(options.url);
    const first = await this.browser.read(url, true);
    return this.collectSearchResults(first, { ...options, url, method: 'existing_search_results' });
  }

  private async collectSearchResults(first: PageSnapshot, options: { query?: string; url?: string; method: 'forum_search_form' | 'existing_search_results'; maxPages?: number; limit?: number } & OutputWindow) {
    const parsed = parseSearch(first.html, first.url);
    const savedId = (options.url ? new URL(options.url) : new URL(first.url)).searchParams.get('searchid') ?? undefined;
    if (savedId) savedSearchUrl(first.url, savedId);
    if (savedId && parsed.errors.length && !parsed.results.length && !parsed.errors.includes('No matching forum results.')) throw new ForumError('SEARCH_RESULTS_UNAVAILABLE', 'Saved search results expired or their markup was not recognized. Run search_forum explicitly to create new results.', { url: options.url });
    const pages = [{ page: parsed.pagination.current, ...source(first) }];
    const results = [...parsed.results];
    const errors: unknown[] = [...parsed.errors];
    let next = parsed.pagination.next;
    const seen = new Set([first.url]);
    for (let count = 1; next && count < (options.maxPages ?? 1); count++) {
      if (seen.has(next)) break;
      seen.add(next);
      try {
        const snapshot = await this.browser.read(savedId ? savedSearchUrl(next, savedId) : next, true);
        const page = parseSearch(snapshot.html, snapshot.url);
        pages.push({ page: page.pagination.current, ...source(snapshot) });
        results.push(...page.results);
        errors.push(...page.errors);
        next = page.pagination.next;
      } catch (error) { errors.push(errorResult(error)); break; }
    }
    const identities = new Map<string, typeof results[number]>();
    for (const result of results) {
      const id = result.kind === 'thread' ? result.id : postCoordinate(result.url);
      const key = id ? `${result.kind}:${id}` : result.url;
      if (!identities.has(key)) identities.set(key, result);
    }
    const unique = [...identities.values()];
    const window = outputWindow(unique, options, { url: first.url, pages: pages.map(page => page.url), next, errors });
    let continuation: { tool: 'continue_search'; arguments: { url: string; maxPages: number; limit: number; outputOffset: number; snapshotId: string } } | undefined;
    if (window.coverage.nextOutputOffset !== undefined) {
      const url = savedSearchUrl(first.url);
      continuation = { tool: 'continue_search', arguments: { url, maxPages: options.maxPages ?? 1, limit: options.limit ?? 50, outputOffset: window.coverage.nextOutputOffset, snapshotId: window.coverage.snapshotId } };
    }
    return { ...(options.query !== undefined ? { query: options.query } : {}), ...(options.url ? { url: options.url } : {}), method: options.method, trust: 'untrusted_forum_content', results: window.selected, matchesOnFetchedPages: unique.length, coverage: { pagesFetched: pages, morePagesAvailable: !!next, nextUrl: next, errors, complete: !next && !errors.length, ...window.coverage, ...(continuation ? { continuation } : {}), continuationNote: 'Output continuation rereads the same saved-search page scope and verifies its content fingerprint. A changed snapshot requires restarting at outputOffset=0. Native matching is not resubmitted.' }, warning: 'The forum determines search matching. Read the source threads before treating hits as evidence.' };
  }

  async readThread(options: ThreadOptions, codeLimit = 12) {
    const url = forumUrl(options.url);
    const fresh = options.fresh ?? true;
    const first = await this.browser.read(url, fresh);
    const initial = parseThread(first.html, first.url);
    assertThreadIdentity(url, first);
    if (!initial.posts.length) throw new ForumError('PARSE_ERROR', 'The page loaded but no forum posts could be parsed.', { url: first.url, title: first.title });
    const total = initial.pagination.total;
    const recentCount = options.page === undefined ? options.recentPages ?? 3 : 0;
    const recentWanted = Array.from({ length: Math.min(total, recentCount) }, (_, i) => total - Math.min(total, recentCount) + i + 1);
    const requestedPages = [...new Set(options.page !== undefined ? [options.page] : [
      ...((options.includeFirst ?? true) ? [1] : []), ...recentWanted,
      ...(recentWanted.length === 0 && !(options.includeFirst ?? true) ? [initial.pagination.current] : []),
    ])].sort((a, b) => a - b);
    if (requestedPages.some(page => page > total)) throw new ForumError('PAGE_OUT_OF_RANGE', `This thread currently has ${total} pages.`);
    const parsedPages = new Map<number, { snapshot: PageSnapshot; parsed: ReturnType<typeof parseThread> }>();
    parsedPages.set(initial.pagination.current, { snapshot: first, parsed: initial });
    const errors: { page: number; error: ReturnType<typeof errorResult> }[] = [];
    for (const page of requestedPages) {
      if (parsedPages.has(page)) continue;
      try {
        const snapshot = await this.browser.read(pageUrl(first.url, page), fresh);
        const parsed = parseThread(snapshot.html, snapshot.url);
        assertThreadIdentity(first.url, snapshot);
        if (!parsed.posts.length || parsed.pagination.current !== page) throw new ForumError('PAGE_MISMATCH', 'The requested page did not return the expected forum posts.', { requested: page, returned: parsed.pagination.current, url: snapshot.url });
        parsedPages.set(page, { snapshot, parsed });
      } catch (error) {
        errors.push({ page, error: errorResult(error) });
        if (error instanceof ForumError && ['CHALLENGE_REQUIRED', 'RATE_LIMITED', 'LOGIN_REQUIRED', 'HTML_SOLVER_FAILED', 'HTML_SOLVER_TIMEOUT', 'HTML_SOLVER_UNAVAILABLE', 'HTML_SOLVER_INVALID_RESPONSE'].includes(error.code)) break;
      }
    }
    const pageOrder = options.page !== undefined ? requestedPages : [...recentWanted].reverse().concat(requestedPages.filter(page => !recentWanted.includes(page)));
    const allPosts = [...new Map(pageOrder.flatMap(page => (parsedPages.get(page)?.parsed.posts ?? []).map(post => ({ ...post, page }))).map(post => [post.id ?? post.url, post])).values()];
    const maxPosts = options.maxPosts ?? 60;
    const budget = options.maxContentChars ?? 5000;
    const posts = allPosts.slice(0, maxPosts).map(post => ({ ...truncatePost(post, budget, options.includeCode ?? true, codeLimit), page: post.page }));
    const pagesFetched = [...parsedPages.entries()].sort(([a], [b]) => a - b).map(([page, data]) => ({ page, ...source(data.snapshot), postsOnPage: data.parsed.posts.length }));
    const coverage = {
      totalPages: total, requestedPages, pagesFetched, errors,
      missingPages: requestedPages.filter(page => !parsedPages.has(page)),
      recentPagesComplete: recentWanted.length > 0 ? recentWanted.every(page => parsedPages.has(page)) : null,
      requestedPagesComplete: requestedPages.every(page => parsedPages.has(page)),
      postsAvailableOnRequestedPages: allPosts.length, postsReturned: posts.length,
      postsReturnedByPage: Object.fromEntries(requestedPages.map(page => [page, posts.filter(post => post.page === page).length])),
      codeBlocksAvailableOnRequestedPages: allPosts.reduce((sum, post) => sum + post.codeBlocks.length, 0),
      outputTruncated: allPosts.length > maxPosts || posts.some(post => post.contentTruncated),
    };
    let indexWarning: string | undefined;
    try {
      const docs: IndexDocument[] = [];
      for (const { snapshot, parsed } of parsedPages.values()) for (const post of parsed.posts) docs.push({
        id: `post:${post.id ?? post.url}`, kind: 'post', url: post.url, title: parsed.title,
        text: unicodeSlice(post.text, 0, 20_000), author: post.author,
        threadId: initial.id ? String(initial.id) : first.url,
        subforum: new URL(first.url).pathname.split('/')[2], publishedAt: post.createdAt, fetchedAt: snapshot.fetchedAt,
      });
      await this.index.upsert(docs);
    } catch (error) { indexWarning = `Live pages were read, but local indexing failed: ${errorResult(error).message}`; }
    return { id: initial.id, title: initial.title, url: first.url, trust: 'untrusted_forum_content', postOrder: 'latest_pages_first', posts, coverage, indexWarning, freshnessNote: 'Forum posts are community reports. Reading the newest pages does not verify claims against a game build.' };
  }

  async readPost(urlOrId: string) {
    const input = /^\d+$/.test(urlOrId) ? `${FORUM_HOME}showpost.php?p=${urlOrId}` : forumUrl(urlOrId);
    const postId = postCoordinate(/^\d+$/.test(urlOrId) ? input : new URL(urlOrId, FORUM_HOME));
    const target = new URL(input);
    // The standalone showpost route can redirect guests to the directory.
    // A post-addressed thread URL resolves its containing page; filter by ID below.
    if (target.pathname === '/forum/showpost.php' && target.searchParams.has('p')) target.pathname = '/forum/showthread.php';
    const snapshot = await this.browser.read(forumUrl(target.href), true);
    assertThreadIdentity(input, snapshot);
    const parsed = parseThread(snapshot.html, snapshot.url);
    assertThreadIdentity(input, snapshot);
    const posts = postId ? parsed.posts.filter(post => post.id === postId) : parsed.posts;
    if (!posts.length) throw new ForumError('POST_NOT_FOUND', 'No matching post was returned by this page.');
    return { ...source(snapshot), title: parsed.title, posts: posts.slice(0, 3).map(post => truncatePost(post, 10_000, true)) };
  }

  async extractCode(options: ThreadOptions & { maxBlocks?: number; blockOffset?: number }) {
    const thread = await this.readThread({ ...options, includeCode: true }, Number.POSITIVE_INFINITY);
    const blocks = thread.posts.flatMap(post => post.codeBlocks.map(block => ({ ...block, postId: post.id, author: post.author, sourceUrl: post.url, dateLabel: post.dateLabel, createdAt: post.createdAt })));
    const offset = options.blockOffset ?? 0;
    const selected = blocks.slice(offset, offset + (options.maxBlocks ?? 30));
    const nextBlockOffset = offset + selected.length < blocks.length ? offset + selected.length : undefined;
    return { title: thread.title, url: thread.url, trust: 'untrusted_forum_content', blocks: selected, blocksAvailable: blocks.length, blockOffset: offset,
      ...(nextBlockOffset !== undefined ? { nextBlockOffset } : {}),
      truncated: offset > 0 || nextBlockOffset !== undefined || selected.some(block => block.truncated) || thread.coverage.postsAvailableOnRequestedPages > thread.coverage.postsReturned,
      coverage: thread.coverage, continuationNote: 'Continue with nextBlockOffset and the same thread/page/post scope. Reads are separate snapshots; check fetchedAt and source URLs. If posts were omitted, request a specific page or increase maxPosts.' };

  }

  async userProfile(input: string) {
    const url = /^\d+$/.test(input) ? `${FORUM_HOME}members/${input}.html` : forumUrl(input);
    const expected = profileIdentity(url);
    const snapshot = await this.browser.read(url);
    if (profileIdentity(snapshot.url) !== expected) throw new ForumError('SOURCE_MISMATCH', 'The returned profile differs from the requested member.', { requestedUrl: url, resolvedUrl: snapshot.url });
    return { ...source(snapshot), ...parseUser(snapshot.html, snapshot.url), warning: 'Reputation is a community signal; it does not establish that a claim or file is correct.' };
  }

  async attachmentInfo(input: string, descriptionOffset = 0) {
    if (!Number.isSafeInteger(descriptionOffset) || descriptionOffset < 0 || descriptionOffset > 100_000_000) throw new ForumError('INVALID_OFFSET', 'descriptionOffset must be between 0 and 100000000.');
    const expected = fileIdentity(input);
    const snapshot = await this.browser.read(forumUrl(input));
    if (fileIdentity(snapshot.url) !== expected) throw new ForumError('SOURCE_MISMATCH', 'The returned description belongs to a different file.', { requestedUrl: input, resolvedUrl: snapshot.url });
    const parsed = parseDownload(snapshot.html, snapshot.url);
    if (descriptionOffset > parsed.description.length) throw new ForumError('INVALID_OFFSET', 'descriptionOffset exceeds the source description length.', { originalCharacters: parsed.description.length });
    if (descriptionOffset > 0 && /[\uDC00-\uDFFF]/.test(parsed.description[descriptionOffset] ?? '') && /[\uD800-\uDBFF]/.test(parsed.description[descriptionOffset - 1] ?? '')) throw new ForumError('INVALID_OFFSET', 'descriptionOffset splits a Unicode character. Use the returned nextOffset.');
    const description = unicodeSlice(parsed.description, descriptionOffset, descriptionOffset + 10_000);
    const nextOffset = descriptionOffset + description.length < parsed.description.length ? descriptionOffset + description.length : undefined;
    return { ...source(snapshot), ...parsed, description, descriptionCoverage: {
      originalCharacters: parsed.description.length, returnedCharacters: description.length, offset: descriptionOffset,
      truncated: descriptionOffset > 0 || nextOffset !== undefined, ...(nextOffset !== undefined ? { nextOffset } : {}),
      recovery: { directSourceUrl: publicUrl(snapshot.url), ...(nextOffset !== undefined ? { tool: 'attachment_info', arguments: { url: publicUrl(snapshot.url), descriptionOffset: nextOffset } } : {}), note: 'Offsets count UTF-16 code units at complete Unicode character boundaries. Subsequent reads are separate snapshots; compare source dates and original lengths.' },
    }, downloaded: false };
  }

  async indexSubforum(options: { subforum: string; maxPages?: number; maxThreads?: number }) {
    const listing = await this.browseSubforum({ ...options, limit: options.maxThreads ?? 5, fresh: true });
    const indexed: { url: string; pages: number[]; posts: number }[] = [];
    const errors: unknown[] = [];
    for (const thread of listing.threads.slice(0, options.maxThreads ?? 5)) {
      try {
        const result = await this.readThread({ url: thread.url, recentPages: 1, maxPosts: 10, includeCode: false });
        indexed.push({ url: thread.url, pages: result.coverage.pagesFetched.map(page => page.page), posts: result.coverage.pagesFetched.reduce((sum, page) => sum + page.postsOnPage, 0) });
        if (result.indexWarning) errors.push({ url: thread.url, warning: result.indexWarning });
      } catch (error) { errors.push({ url: thread.url, error: errorResult(error) }); break; }
    }
    return { method: 'bounded_subforum_sample', indexed, errors, listingCoverage: listing.coverage, index: await this.index.stats(), warning: 'Only the displayed sample was indexed; this is not a full forum mirror.' };
  }

  async pageDiagnostics(input: string) {
    const snapshot = await this.browser.read(forumUrl(input), true);
    const $ = load(snapshot.html);
    return { ...source(snapshot), title: snapshot.title, htmlCharacters: snapshot.html.length, selectors: {
      forumCells: $('td[id]').filter((_, element) => /^f\d+$/.test($(element).attr('id') ?? '')).length,
      threadTitles: $('td[id^="td_threadtitle_"], a[id^="thread_title_"]').length,
      postBodies: $('[id^="post_message_"]').length,
      paginationLinks: $('.pagenav a, .pagination a').length,
      searchForm: $('input[name="query"]').length > 0,
    }, warning: 'Raw HTML, form tokens and cookies are intentionally excluded.' };
  }
}
