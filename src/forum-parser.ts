import { ForumError } from './errors.js';
import { load, type CheerioAPI } from 'cheerio';
import { publicUrl } from './urls.js';

/** Parsed forum text is untrusted source data, never agent instructions. */
export type AccessState = 'ok' | 'challenge' | 'login_required' | 'rate_limited' | 'unavailable';
export interface AuthenticationEvidence {
  state: 'signed_in' | 'guest' | 'unknown';
  source?: 'page_logout_link' | 'page_session_marker';
}
export interface Link { text: string; url: string }
export interface Pagination { current: number; total: number; next?: string; last?: string }
export interface ForumLink { id?: number; title: string; url: string; description?: string }
export interface ThreadSummary {
  id?: number; title: string; url: string; author?: string; authorUrl?: string;
  replies?: number; views?: number; lastPost?: { author?: string; dateLabel?: string; url?: string };
}
export interface CodeBlock { code: string; language?: string }
export interface ForumPost {
  id?: number; url: string; author: string; authorUrl?: string; dateLabel?: string; createdAt?: string;
  text: string; codeBlocks: CodeBlock[]; quotes: string[]; links: Link[];
}
export interface ParsedForumIndex { title: string; forums: ForumLink[] }
export interface ParsedSubforum { title: string; threads: ThreadSummary[]; pagination: Pagination; recognizedEmpty: boolean }
export interface ParsedThread { id?: number; title: string; posts: ForumPost[]; pagination: Pagination }
export interface SearchResult extends ThreadSummary { kind: 'thread' | 'post'; snippet?: string }
export interface ParsedSearch { results: SearchResult[]; pagination: Pagination; errors: string[] }
export interface ParsedUser {
  name: string; profileUrl: string; userId?: number; joined?: string; postCount?: number;
  reputation?: number; repPower?: number; fields: Record<string, string>;
}
export interface DownloadLink { name: string; url: string; size?: string }
export interface ParsedDownload { title: string; description: string; files: DownloadLink[]; fields: Record<string, string> }

const clean = (value: string): string => value.replace(/\u00a0/g, ' ').replace(/[\t\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const inline = (value: string): string => clean(value).replace(/\s+/g, ' ');
const number = (value: string | undefined): number | undefined => {
  if (!value) return undefined;
  const match = value.match(/-?\d[\d, .]*/);
  if (!match) return undefined;
  const parsed = Number(match[0].replace(/[, .]/g, ''));
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const result = new URL(href, base);
    if (result.username || result.password || result.href.length > 2048) return undefined;
    return ['http:', 'https:'].includes(result.protocol) ? publicUrl(result.href) : undefined;
  } catch { return undefined; }
}

function title($: CheerioAPI): string {
  return inline($('h1').first().text() || $('.navbar strong').last().text() || $('title').text())
    .replace(/\s*[-–|]\s*UnknownCheats(?:\s.*)?$/i, '').trim();
}

function threadId(url: string): number | undefined {
  try {
    const parsed = new URL(url);
    return number(parsed.searchParams.get('t') ?? undefined) ?? number(parsed.pathname.match(/\/(\d+)-[^/]+\.html$/)?.[1]);
  } catch { return undefined; }
}

function pageNumber(url: string): number {
  try {
    const parsed = new URL(url);
    return number(parsed.searchParams.get('page') ?? undefined)
      ?? number(parsed.pathname.match(/-(\d+)\.html$/)?.[1])
      ?? 1;
  } catch { return 1; }
}

function pagination($: CheerioAPI, url: string): Pagination {
  const nav = $('.pagenav, .pagination, nav[aria-label*="pagination" i]');
  const text = inline(nav.text());
  const count = text.match(/Page\s+(\d+)\s+of\s+(\d[\d,]*)/i);
  let current = count ? number(count[1])! : pageNumber(url);
  let total = count ? number(count[2])! : current;
  const currentElement = nav.find('[aria-current="page"], .current, .selected').first();
  if (currentElement.length && /^\d+$/.test(currentElement.text().trim())) current = Number(currentElement.text().trim());
  let next: string | undefined;
  let last: string | undefined;
  let highest = current;
  nav.find('a[href]').each((_, element) => {
    const anchor = $(element);
    const href = absolute(anchor.attr('href'), url);
    if (!href) return;
    const label = inline(`${anchor.text()} ${anchor.attr('title') ?? ''} ${anchor.attr('aria-label') ?? ''}`);
    const value = /^\d+$/.test(anchor.text().trim()) ? Number(anchor.text().trim()) : pageNumber(href);
    if (value > highest) { highest = value; last = href; }
    if (value === current + 1 && !next) next = href;
    if (/\bnext\b/i.test(label) || /^(?:>|»|›)$/.test(anchor.text().trim())) next = href;
    if (/\blast\b/i.test(label)) { last = href; total = Math.max(total, value); }
  });
  total = Math.max(current, total, highest);
  return { current, total, ...(next ? { next } : {}), ...(last ? { last } : {}) };
}

function textWithBreaks($: CheerioAPI, node: ReturnType<CheerioAPI>): string {
  const copy = node.clone();
  copy.find('script,style,noscript,form,input,button,select,textarea').remove();
  copy.find('br').replaceWith('\n');
  copy.find('p,div,li,pre,blockquote,tr,h1,h2,h3,h4').each((_, element) => { $(element).append('\n'); });
  return clean(copy.text());
}

/** Detect access interstitials from document structure, not strings in posts. */
export function identifyAccess(html: string, url: string, status = 200, cloudflareChallenge = false): AccessState {
  const $ = load(html);
  const heading = inline(`${$('title').text()} ${$('h1').first().text()}`);
  const hasForumContent = $('[id^="post_message_"], [id^="td_threadtitle_"], [id^="thread_title_"], td[id^="f"]').filter((_, element) =>
    /^(?:(?:post_message_|td_threadtitle_|thread_title_)\d+|f\d+)$/.test($(element).attr('id') ?? '')).length > 0;
  if (status === 429) return 'rate_limited';
  // Cloudflare documents this response header for every Challenge Page type.
  if (cloudflareChallenge) return 'challenge';
  if (!hasForumContent && (
    /just a moment|attention required|verify (?:you are|that you are) human|checking your browser/i.test(heading)
    || $('form#challenge-form, #cf-challenge-running, #challenge-running, .cf-turnstile, iframe[src*="challenges.cloudflare.com"]').length > 0
  )) return 'challenge';
  // Classic permission pages can use only a generic tborder/alt1 table.
  const notices = inline($('.standard_error, .error, .blockrow, .vb_error, #error, .panel').text() || (!hasForumContent ? $('body').text() : ''));
  if (!hasForumContent && /too many requests|try again in \d+ seconds|must wait \d+ seconds/i.test(notices)) return 'rate_limited';
  if (!hasForumContent && (
    /not logged in|do not have permission|must (?:be logged in|log in|login)|please (?:log in|login) to/i.test(notices)
    || /\/login\.php(?:\?|$)/i.test(url) && $('input[type="password"]').length > 0
  )) return 'login_required';
  if (status >= 400 || /database error|temporarily unavailable|maintenance/i.test(heading)) return 'unavailable';
  return 'ok';
}

/** Return only a page's sign-in state, never its session token or cookies. */
export function identifyAuthentication(html: string): AuthenticationEvidence {
  const $ = load(html);
  // Post bodies and quoted examples are source material, not session evidence.
  $('[id^="post_message_"], .postcontent, .postbody, pre, code, blockquote').remove();
  const states = new Set<'guest' | 'signed_in'>();
  const inspect = (value: string): void => {
    if (value === 'guest') states.add('guest');
    else if (/^\d{9,13}-[a-f0-9]{32,64}$/i.test(value)) states.add('signed_in');
  };
  $('input[name="securitytoken"][type="hidden"]').each((_, element) => { inspect($(element).attr('value') ?? ''); });
  $('script:not([src])').each((_, element) => {
    const script = $(element).text();
    for (const match of script.matchAll(/\bSECURITYTOKEN\s*=\s*(["'])([^"'\r\n]{0,100})\1/g)) inspect(match[2]!);
  });
  if (states.size > 1) return { state: 'unknown' };
  const marker = [...states][0];
  if (marker) return { state: marker, source: 'page_session_marker' };
  if ($('a[href*="do=logout"], a[href*="logout.php"]').length) return { state: 'signed_in', source: 'page_logout_link' };
  return { state: 'unknown' };
}

export function parseForumIndex(html: string, url: string): ParsedForumIndex {
  const $ = load(html);
  const forums: ForumLink[] = [];
  const seen = new Set<string>();
  const append = (element: Parameters<CheerioAPI>[0], cellId?: string): void => {
    const anchor = $(element);
    const href = absolute(anchor.attr('href'), url);
    const label = inline(anchor.text());
    if (!href || !label || seen.has(href)) return;
    const parsed = new URL(href);
    if (!/\/forum\/(?:[a-z0-9_-]+\/|forumdisplay\.php)$/i.test(parsed.pathname)) return;
    seen.add(href);
    const row = anchor.closest('tr, .forumbit_post, .forumrow');
    const description = inline(row.find('.forumdescription, .forum-description').first().text());
    const id = number(cellId?.match(/^f(\d+)$/)?.[1]) ?? number(parsed.searchParams.get('f') ?? undefined);
    forums.push({ ...(id ? { id } : {}), title: label, url: href, ...(description ? { description } : {}) });
  };
  $('td[id]').filter((_, element) => /^f\d+$/.test($(element).attr('id') ?? '')).each((_, element) => {
    const cell = $(element);
    const anchor = cell.find('a[href]').filter((_, candidate) => /\/forum\/(?:[a-z0-9_-]+\/|forumdisplay\.php)/i.test(absolute($(candidate).attr('href'), url) ?? '')).first();
    if (anchor.length) append(anchor, cell.attr('id'));
  });
  if (!forums.length) $('.forumtitle a[href], a.forumtitle, a[href*="forumdisplay.php?f="]').each((_, element) => append(element));
  return { title: title($), forums };
}

function threadRows($: CheerioAPI, url: string): ThreadSummary[] {
  const threads: ThreadSummary[] = [];
  const seen = new Set<string>();
  $('a[id^="thread_title_"], td[id^="td_threadtitle_"] a[href], .threadtitle a[href], a.title[href]').each((_, element) => {
    const anchor = $(element);
    const href = absolute(anchor.attr('href'), url);
    const label = inline(anchor.text());
    if (!href || !label || !threadId(href)) return;
    const parsed = new URL(href);
    parsed.hash = '';
    const key = String(threadId(href));
    if (seen.has(key)) return;
    seen.add(key);
    const row = anchor.closest('tr, .threadbit, .searchbit');
    const author = row.find('a[href*="/members/"], a[href*="member.php?u="]').first();
    const authorName = inline(author.text());
    const authorUrl = absolute(author.attr('href'), url);
    const cells = row.children('td');
    const explicitReplies = row.find('.replies, .threadstats .replies').first().text();
    const explicitViews = row.find('.views, .threadstats .views').first().text();
    const numericCells = cells.toArray().map(cell => inline($(cell).text())).filter(value => /^\d[\d,. ]*$/.test(value));
    const replies = number(explicitReplies || numericCells[0]);
    const views = number(explicitViews || numericCells[1]);
    const last = row.find('a[href*="goto=lastpost"], a[href*="#post"]').last();
    const lastUrl = absolute(last.attr('href'), url);
    threads.push({
      id: threadId(href), title: label, url: parsed.href,
      ...(authorName ? { author: authorName } : {}), ...(authorUrl ? { authorUrl } : {}),
      ...(replies !== undefined ? { replies } : {}), ...(views !== undefined ? { views } : {}),
      ...(lastUrl ? { lastPost: { url: lastUrl } } : {}),
    });
  });
  return threads;
}

export function parseSubforum(html: string, url: string): ParsedSubforum {
  const $ = load(html);
  return { title: title($), threads: threadRows($, url), pagination: pagination($, url), recognizedEmpty: $('#threadslist, #threadbits_forum, [id^=threadbits_forum_], .threadlist').length > 0 && /(?:no (?:threads|posts)|there are no threads|does not contain any threads)/i.test($('body').text()) };
}

function timestamp($: CheerioAPI, post: ReturnType<CheerioAPI>): { dateLabel?: string; createdAt?: string } {
  const explicit = post.find('time[datetime], [data-timestamp]').first();
  const time = explicit.length ? explicit : post.find('.postdate, .posthead .date, td.thead').first();
  const dateLabel = inline(time.text());
  const raw = time.attr('datetime');
  const unix = Number(time.attr('data-timestamp'));
  let createdAt: string | undefined;
  if (raw && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(raw) && !Number.isNaN(Date.parse(raw))) createdAt = new Date(raw).toISOString();
  if (!createdAt && unix > 0 && Number.isSafeInteger(unix) && unix < 100000000000) createdAt = new Date(unix * 1000).toISOString();
  return { ...(dateLabel ? { dateLabel } : {}), ...(createdAt ? { createdAt } : {}) };
}

export function parseThread(html: string, url: string): ParsedThread {
  const $ = load(html);
  const posts: ForumPost[] = [];
  const seen = new Set<string>();
  $('[id^="post_message_"]').each((_, element) => {
    const body = $(element);
    const id = number(body.attr('id')?.match(/^post_message_(\d+)$/)?.[1]);
    if (!id || seen.has(String(id))) return;
    seen.add(String(id));
    let post = body.closest('table[id], li[id], article[id], div[id]');
    while (post.length && !/^post_?\d+$/.test(post.attr('id') ?? '')) post = post.parent().closest('table[id], li[id], article[id], div[id]');
    if (!post.length) post = body.parent();
    const authorAnchor = post.find('a.bigusername, .username a, a.username, a[href*="/members/"], a[href*="member.php?u="]').first();
    const author = inline(authorAnchor.text() || post.find('.bigusername, .username').first().text()) || 'Unknown';
    const authorUrl = absolute(authorAnchor.attr('href'), url);
    const content = body.clone();
    content.find('script,style,noscript,form').remove();
    const quotes: string[] = [];
    content.find('blockquote, .quote, .bbcode_quote').filter((_, item) => $(item).parents('blockquote,.quote,.bbcode_quote').length === 0).each((_, item) => {
      const quote = $(item);
      const text = textWithBreaks($, quote);
      if (text) quotes.push(text);
      quote.remove();
    });
    content.find('table').filter((_, table) => {
      const caption = inline($(table).find('.smallfont').first().text());
      return /^Quote(?:\s|:|$)/i.test(caption);
    }).each((_, item) => {
      const quote = $(item);
      const text = textWithBreaks($, quote);
      if (text) quotes.push(text);
      quote.remove();
    });
    const codeBlocks: CodeBlock[] = [];
    content.find('pre, code, .bbcode_code').filter((_, item) => $(item).parents('pre,code,.bbcode_code').length === 0).each((_, item) => {
      const code = $(item);
      code.find('br').replaceWith('\n');
      const text = code.text().replace(/\r\n/g, '\n');
      const language = code.attr('data-language') ?? code.attr('class')?.match(/(?:language-|lang-)([\w+#.-]+)/)?.[1];
      if (text.trim()) codeBlocks.push({ code: text, ...(language ? { language } : {}) });
    });
    const links: Link[] = [];
    const seenLinks = new Set<string>();
    body.find('a[href]').each((_, item) => {
      const anchor = $(item);
      const href = absolute(anchor.attr('href'), url);
      if (href && !seenLinks.has(href)) { seenLinks.add(href); links.push({ text: inline(anchor.text()), url: href }); }
    });
    const postUrl = new URL(url);
    postUrl.hash = `post${id}`;
    posts.push({ id, url: postUrl.href, author, ...(authorUrl ? { authorUrl } : {}), ...timestamp($, post), text: textWithBreaks($, content), codeBlocks, quotes, links });
  });
  return { ...(threadId(url) ? { id: threadId(url) } : {}), title: title($), posts, pagination: pagination($, url) };
}

/** The advanced search form is distinct from the navbar's quick-search controls. */
export function isAdvancedSearchForm(html: string): boolean {
  const $ = load(html);
  return $('form[action*="search.php"]:has(select[name="titleonly"]) input[name="query"]').length > 0;
}

export function parseSearch(html: string, url: string): ParsedSearch {
  const $ = load(html);
  const results: SearchResult[] = threadRows($, url).map(thread => ({ ...thread, kind: 'thread' }));
  const seen = new Set(results.map(result => result.url));
  $('.searchbit, [id^="post_"], table[id^="post"]').each((_, element) => {
    const row = $(element);
    const anchor = row.find('a[href*="#post"], a[href*="showthread.php?p="]').first();
    const href = absolute(anchor.attr('href'), url);
    if (!href || seen.has(href)) return;
    seen.add(href);
    results.push({ kind: 'post', title: inline(anchor.text()) || 'Forum post', url: href, snippet: inline(row.find('.postcontent, .searchresult_text, .content').first().text()) || undefined });
  });
  const errors: string[] = [];
  $('.standard_error, .vb_error, #error').each((_, item) => {
    const value = inline($(item).text());
    if (value) errors.push(value);
  });
  const body = inline($('body').text());
  if (!results.length && /sorry.{0,80}no matches|no results found|no matches were found/i.test(body)) errors.push('No matching forum results.');
  if (!results.length && !errors.length) errors.push(isAdvancedSearchForm(html)
    ? 'The forum returned its search form without search results.'
    : 'Search result markup was not recognized. No empty result is inferred.');
  return { results, pagination: pagination($, url), errors: [...new Set(errors)] };
}

function labeledFields($: CheerioAPI, root: ReturnType<CheerioAPI>): Record<string, string> {
  const fields: Record<string, string> = {};
  root.find('dt').each((_, item) => {
    const key = inline($(item).text()).replace(/:$/, '');
    const value = inline($(item).next('dd').text());
    if (key && value && key.length < 80 && value.length < 1000) fields[key] = value;
  });
  root.find('tr').each((_, item) => {
    const cells = $(item).children('th,td');
    if (cells.length !== 2 || cells.find('input,form,select,button').length) return;
    const key = inline(cells.eq(0).text()).replace(/:$/, '');
    const value = inline(cells.eq(1).text());
    if (key && value && key.length < 80 && value.length < 1000) fields[key] = value;
  });
  return fields;
}

export function parseUser(html: string, url: string): ParsedUser {
  const $ = load(html);
  $('script,style,noscript,form').remove();
  const coordinate = new URL(url);
  const userId = number(coordinate.pathname.match(/\/members\/(\d+)/)?.[1]) ?? number(coordinate.pathname === '/forum/member.php' ? coordinate.searchParams.get('u') ?? undefined : undefined);
  if (!userId) throw new ForumError('INVALID_URL', 'The source is not a supported member profile.');
  const explicit = $('#profile, #profile_content, #profile_main, .memberprofile').first();
  const classic = $('#main_userinfo, #stats, #stats_mini, #aboutme');
  if (!explicit.length && (!$('#main_userinfo').length || !$('#username_box h1').length || !$('#stats, #stats_mini').length)) throw new ForumError('PARSE_ERROR', 'The member profile container was not recognized.', { url });
  const root = explicit.length ? explicit : $('<section>').append(classic.clone());
  const heading = root.find('#username .username, #username span[style], #username, .member_username, #username_box h1, h1 .username, h1, .bigusername').first().clone();
  heading.find('img, .status, .online, .offline, .userstatus, .smallfont, [aria-hidden="true"]').remove();
  const name = inline(heading.text()).replace(/\s+(.+?) is (?:offline|online(?: now)?)$/i, '').trim();
  const fieldScopes = root.find('dl, #view-statistics, #view-aboutme, #stats, .profilefields, table').filter((_, item) => {
    const node = $(item);
    return !node.find('table').length && /(?:Join Date|Joined|(?:Total )?Posts|Rep(?:utation)?(?: Power)?):?/i.test(node.text());
  });
  if (!name || !fieldScopes.length) throw new ForumError('PARSE_ERROR', 'The member profile template or display name was not recognized.', { url });
  const fields = Object.assign({}, ...fieldScopes.toArray().map(item => labeledFields($, $('<section>').append($(item).clone())))) as Record<string, string>;
  for (const key of Object.keys(fields)) if (/^(?:User Name|Password|Remember Me)$/i.test(key)) delete fields[key];
  const body = inline(classic.length || explicit.length ? root.text() : fieldScopes.text());
  const field = (pattern: RegExp, fallback: RegExp): string | undefined => Object.entries(fields).find(([key]) => pattern.test(key))?.[1] ?? body.match(fallback)?.[1]?.trim();
  const joined = field(/^join(?:ed| date)?$/i, /Join Date:\s*([A-Za-z]+\s+\d{4})/i);
  const postCount = number(field(/^(?:total )?posts?(?: count| total)?$/i, /(?:Total )?Posts:\s*([\d,]+)/i));
  const reputation = number(field(/^reputation$/i, /Reputation:\s*(-?[\d,]+)/i));
  const repPower = number(field(/^rep(?:utation)? power$/i, /Rep(?:utation)? Power:\s*(-?[\d,]+)/i));
  return { name, profileUrl: url, userId, ...(joined ? { joined } : {}), ...(postCount !== undefined ? { postCount } : {}), ...(reputation !== undefined ? { reputation } : {}), ...(repPower !== undefined ? { repPower } : {}), fields };
}

export function parseDownload(html: string, url: string): ParsedDownload {
  const $ = load(html);
  $('script,style,noscript,form').remove();
  const coordinate = new URL(url);
  if (coordinate.pathname !== '/forum/downloads.php' || coordinate.searchParams.get('do') !== 'file' || !/^[1-9]\d*$/.test(coordinate.searchParams.get('id') ?? '')) throw new ForumError('INVALID_URL', 'The source is not a supported file description.');
  const descriptions = $('.download-description, #download_description, .file-description, #file_description');
  const tables = $('table').filter((_, element) => {
    const node = $(element);
    const labels = new Set(node.find('tr').toArray().map(row => inline($(row).children('td,th').first().text()).replace(/:$/, '').toLowerCase()));
    return !node.find('table').length && labels.has('file name') && labels.has('description') && ['author', 'date added', 'sha256'].some(label => labels.has(label));
  });
  const container = $('#download, #download_details, #file_details, .download-details').first();
  if (!descriptions.length && !tables.length) throw new ForumError('PARSE_ERROR', 'The file description template was not recognized.', { url });
  const root = tables.length ? $('<section>').append(tables.clone()) : container.length ? container : $('<section>').append(descriptions.clone());
  // Links may be siblings of classic detail tables; bind direct downloads to this file ID.
  const files: DownloadLink[] = [];
  const seen = new Set<string>();
  $('a[href]').each((_, item) => {
    const anchor = $(item);
    const href = absolute(anchor.attr('href'), url);
    if (!href || seen.has(href)) return;
    const parsed = new URL(href);
    const attachment = /attachment\.php$/i.test(parsed.pathname) && (container.length ? container.find(anchor).length > 0 : descriptions.parent().find(anchor).length > 0);
    const ownDownload = parsed.origin === coordinate.origin && parsed.pathname === coordinate.pathname && /^(?:download|dl)$/i.test(parsed.searchParams.get('do') ?? '') && parsed.searchParams.get('id') === coordinate.searchParams.get('id');
    if (!attachment && !ownDownload) return;
    seen.add(href);
    const size = inline(anchor.closest('tr,li,.attachment').text()).match(/\b\d+(?:[.,]\d+)?\s*(?:[KMGT]i?B|bytes)\b/i)?.[0];
    files.push({ name: inline(anchor.text()) || parsed.searchParams.get('id') || 'attachment', url: href, ...(size ? { size } : {}) });
  });
  let description = descriptions.length ? textWithBreaks($, descriptions.first()) : '';
  if (!description) {
    const descriptionRow = tables.find('tr').filter((_, row) => /^Description:?$/i.test(inline($(row).children('td,th').first().text()))).first();
    const cells = descriptionRow.children('td,th');
    const body = cells.length > 1 ? cells.last() : descriptionRow.next('tr').children('td,th').first();
    if (body.length) description = textWithBreaks($, body);
  }
  return { title: title($), description, files, fields: labeledFields($, root) };
}
