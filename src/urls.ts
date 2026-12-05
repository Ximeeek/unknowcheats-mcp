import { ForumError } from './errors.js';

export const FORUM_HOME = 'https://www.unknowncheats.me/forum/';
const hosts = new Set(['unknowncheats.me', 'www.unknowncheats.me']);
const readScripts = new Set(['index.php', 'forumdisplay.php', 'showthread.php', 'showpost.php', 'search.php', 'member.php', 'downloads.php', 'attachment.php', 'announcement.php']);
const readActions = new Set(['file', 'cat', 'download', 'dl', 'search', 'getnew', 'getdaily', 'finduser', 'getinfo', 'process', 'showresults']);
const readParameters = new Set(['f', 't', 'p', 'u', 'a', 'id', 'page', 'pp', 'sort', 'sortby', 'sortorder', 'order', 'daysprune', 'do', 'goto', 'attachmentid', 'd', 'searchid', 'searchtype', 'searchthreadid', 'searchquery', 'highlight', 'perpage']);

/** Only navigable public read endpoints on the forum; no arbitrary URL fetch. */
export function forumUrl(input: string, base = FORUM_HOME): string {
  let url: URL;
  try { url = new URL(input, base); } catch { throw new ForumError('INVALID_URL', 'Expected an UnknownCheats forum URL.'); }
  if (url.protocol !== 'https:' || !hosts.has(url.hostname.toLowerCase()) || url.port || url.username || url.password) {
    throw new ForumError('INVALID_URL', 'Only HTTPS UnknownCheats forum URLs on the default port are allowed.');
  }
  let pathname: string;
  try { pathname = decodeURIComponent(url.pathname); } catch { throw new ForumError('INVALID_URL', 'The forum URL has invalid encoding.'); }
  if (!pathname.startsWith('/forum/') || /[\\%]/.test(pathname) || /(?:^|\/)\.\.?($|\/)/.test(pathname)) {
    throw new ForumError('INVALID_URL', 'This is not a supported forum read endpoint.');
  }
  const script = pathname.split('/').at(-1)!.toLowerCase();
  if (script.endsWith('.php') && (!readScripts.has(script) || pathname !== `/forum/${script}`)) throw new ForumError('INVALID_URL', 'This PHP endpoint is not in the public read allowlist.');
  if (!script.endsWith('.php') && !/^\/forum\/(?:[a-z0-9_-]+\/(?:index\d*\.html)?|[a-z0-9_-]+\/\d+[^/]*\.html)?$/i.test(pathname)) throw new ForumError('INVALID_URL', 'This is not a supported forum page.');
  for (const [key, value] of url.searchParams) {
    if (!readParameters.has(key.toLowerCase()) || key.toLowerCase() === 'do' && !readActions.has(value.toLowerCase()) || key.toLowerCase() === 'goto' && !['lastpost', 'newpost', 'nextoldest', 'nextnewest'].includes(value.toLowerCase())) {
      throw new ForumError('INVALID_URL', 'This query is outside the forum read allowlist. Session credentials and write actions are not accepted.');
    }
  }
  url.hostname = 'www.unknowncheats.me';
  url.hash = '';
  return url.href;
}

export function subforumUrl(input: string): string {
  if (/^[a-z0-9]+(?:-[a-z0-9]+)*\/?$/i.test(input)) return forumUrl(`${input.replace(/\/$/, '')}/`);
  return forumUrl(input);
}

/** Works with both vBulletin rewritten and showthread/forumdisplay URLs. */
export function pageUrl(input: string, page: number): string {
  if (!Number.isInteger(page) || page < 1 || page > 100_000) throw new ForumError('INVALID_PAGE', 'Page must be between 1 and 100000.');
  const url = new URL(forumUrl(input));
  url.searchParams.delete('page');
  if (/\.php$/i.test(url.pathname)) {
    if (page > 1) url.searchParams.set('page', String(page));
  } else if (/\/index\d*\.html$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/index\d*\.html$/i, page > 1 ? `/index${page}.html` : '/');
  } else if (/\/(\d+)-[^/]+\.html$/i.test(url.pathname)) {
    // A numeric title suffix is indistinguishable from a rewritten page suffix.
    // Let vBulletin resolve the thread ID instead of rewriting the title.
    const id = url.pathname.match(/\/(\d+)-[^/]+\.html$/i)![1]!;
    url.pathname = '/forum/showthread.php';
    url.search = '';
    url.searchParams.set('t', id);
    if (page > 1) url.searchParams.set('page', String(page));
  } else {
    url.pathname = url.pathname.replace(/\/index\d*\.html$/i, '/');
    if (page > 1) url.pathname = url.pathname.replace(/\/?$/, `/index${page}.html`);
  }
  return url.href;
}

export function publicUrl(input: string): string {
  const url = new URL(input);
  for (const key of [...url.searchParams.keys()]) {
    if (/token|password|cookie|session|^s$|^sid$|^__cf_|^cf_chl_|^logouthash$|^csrf/i.test(key)) url.searchParams.delete(key);
  }
  return url.href;
}
