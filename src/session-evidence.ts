import { FORUM_HOME, forumUrl } from './urls.js';

/** Privacy-preserving presence evidence, not proof of forum authentication. */
export interface CookieSummary {
  available: true;
  loginCookiePresent: boolean;
  forumSessionCookiePresent: boolean;
  clearanceCookiePresent: boolean;
  clearanceExpiresAt?: string;
  clearanceSessionOnly?: boolean;
}

export interface CookieMetadata {
  name: string;
  domain: string;
  /** Seconds since the Unix epoch, or -1 for a browser-session cookie. */
  expires: number;
}

const cookieDomains = new Set(['unknowncheats.me', '.unknowncheats.me', 'www.unknowncheats.me']);
const forumHosts = new Set(['unknowncheats.me', 'www.unknowncheats.me']);
const loginNames = new Set(['bbuserid', 'bbpassword', 'bb_userid', 'bb_password', 'userid', 'password']);
const sessionNames = new Set(['sessionhash', 'bbsessionhash', 'bb_sessionhash']);

/**
 * Inspect metadata only. Values, complete cookie objects, and even cookie names
 * are never copied into the result. Persistent-cookie presence can outlive a
 * server-side sign-out, so callers must use page evidence for authentication.
 */
export function summarizeCookies(cookies: readonly CookieMetadata[], nowMs = Date.now()): CookieSummary {
  if (!Number.isFinite(nowMs)) throw new RangeError('nowMs must be a finite timestamp.');
  const summary: CookieSummary = {
    available: true,
    loginCookiePresent: false,
    forumSessionCookiePresent: false,
    clearanceCookiePresent: false,
  };
  let persistentClearanceExpiry: number | undefined;
  let sessionClearance = false;
  for (const cookie of cookies) {
    if (!cookieDomains.has(cookie.domain.toLowerCase())) continue;
    const sessionOnly = cookie.expires === -1;
    const expiryMs = cookie.expires * 1000;
    if (!sessionOnly && (!Number.isFinite(expiryMs) || expiryMs <= nowMs || expiryMs > 8.64e15)) continue;
    const name = cookie.name.toLowerCase();
    if (loginNames.has(name)) summary.loginCookiePresent = true;
    if (sessionNames.has(name)) summary.forumSessionCookiePresent = true;
    if (name === 'cf_clearance') {
      summary.clearanceCookiePresent = true;
      if (sessionOnly) sessionClearance = true;
      else persistentClearanceExpiry = Math.max(persistentClearanceExpiry ?? expiryMs, expiryMs);
    }
  }
  if (persistentClearanceExpiry !== undefined) {
    summary.clearanceExpiresAt = new Date(persistentClearanceExpiry).toISOString();
    summary.clearanceSessionOnly = false;
  } else if (sessionClearance) summary.clearanceSessionOnly = true;
  return summary;
}

function canonicalForumPage(input: string): string | undefined {
  try {
    // A normal verification can temporarily append challenge parameters to the
    // same document. They are neither a new page identity nor reusable evidence.
    const candidate = new URL(input, FORUM_HOME);
    for (const key of [...candidate.searchParams.keys()]) if (/^__cf_|^cf_chl_/i.test(key)) candidate.searchParams.delete(key);
    const url = new URL(forumUrl(candidate.href));
    if (url.pathname === '/forum/index.php') url.pathname = '/forum/';
    // Stable sorting normalizes independent parameter order without changing
    // the order of repeated parameters, which a server may interpret differently.
    url.searchParams.sort();
    return url.href;
  } catch { return undefined; }
}

/** Supported read pages only; a fragment is a citation within the same page. */
export function sameForumPage(a: string, b: string): boolean {
  const first = canonicalForumPage(a);
  return first !== undefined && first === canonicalForumPage(b);
}

/**
 * Recognize the browser's current forum document, including a manual sign-in
 * page. This does not authorize navigation to arbitrary account/write endpoints.
 */
export function isForumDocument(input: string): boolean {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || !forumHosts.has(url.hostname.toLowerCase()) || url.port || url.username || url.password) return false;
    const pathname = decodeURIComponent(url.pathname);
    return pathname.startsWith('/forum/') && !/[\\%]/.test(pathname) && !/(?:^|\/)\.\.?($|\/)/.test(pathname);
  } catch { return false; }
}
