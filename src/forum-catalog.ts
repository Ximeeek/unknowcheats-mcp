import { load } from 'cheerio';
import { FORUM_HOME, forumUrl, publicUrl, subforumUrl } from './urls.js';
import { ForumError } from './errors.js';

export interface CatalogNode {
  key: string;
  kind: 'category' | 'forum';
  id?: number;
  title: string;
  url?: string;
  parentKey?: string;
  description?: string;
  threads?: number;
  posts?: number;
  viewing?: number;
  accessHint?: 'private';
  hasUnreadPosts?: boolean;
}
export interface CatalogLink { title: string; url: string }

const text = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** A directory root must be a board/category, never a thread or account action. */
export function catalogUrl(input?: string): string {
  if (!input) return FORUM_HOME;
  const candidate = /^[1-9]\d*$/.test(input) ? `${FORUM_HOME}forumdisplay.php?f=${input}` : subforumUrl(input);
  const parsed = new URL(forumUrl(candidate));
  if (parsed.pathname === '/forum/' || parsed.pathname === '/forum/index.php') return FORUM_HOME;
  if (parsed.pathname === '/forum/forumdisplay.php' && /^[1-9]\d*$/.test(parsed.searchParams.get('f') ?? '')) {
    return `${FORUM_HOME}forumdisplay.php?f=${parsed.searchParams.get('f')}`;
  }
  if (/^\/forum\/[a-z0-9_-]+\/(?:index\d*\.html)?$/i.test(parsed.pathname)) return `${parsed.origin}${parsed.pathname.replace(/index\d*\.html$/i, '')}`;
  throw new ForumError('INVALID_URL', 'Expected a forum directory, board slug or numeric forum ID, not a thread or search page.');
}

/** Only the categories and boards actually exposed by this one document. */
export function parseForumCatalog(html: string, url: string) {
  const $ = load(html);
  const nodes = new Map<string, CatalogNode>();
  const categories = new Map<number, string>();
  const boardLink = (href: string | undefined): string | undefined => {
    if (!href || href.startsWith('#')) return;
    try {
      const target = catalogUrl(publicUrl(new URL(href, url).href));
      return target === FORUM_HOME ? undefined : target;
    } catch { return; }
  };
  const upsert = (node: CatalogNode): void => {
    const previous = nodes.get(node.key);
    // A full board row supplies better evidence than a repeated inline link.
    nodes.set(node.key, { ...previous, ...node });
  };

  // vBulletin category headers are paired with collapseobj_forumbit_N bodies.
  // Other tcat cells (statistics, users online) are not forum categories.
  $('[id^="collapseimg_forumbit_"]').each((_, element) => {
    const id = Number($(element).attr('id')?.match(/^collapseimg_forumbit_(\d+)$/)?.[1]);
    if (!Number.isSafeInteger(id) || id < 1) return;
    const header = $(element).closest('td, th, .forumhead');
    const title = text(header.text());
    if (!title) return;
    const key = `category:${id}`;
    const link = header.find('a[href]').toArray().map(anchor => boardLink($(anchor).attr('href'))).find(Boolean);
    upsert({ key, kind: 'category', id, title, ...(link ? { url: link } : {}) });
    categories.set(id, key);
  });

  const rows = $('td[id]').filter((_, element) => /^f\d+$/.test($(element).attr('id') ?? ''));
  rows.each((_, element) => {
    const cell = $(element);
    const row = cell.closest('tr');
    const links = cell.find('a[href]').toArray().map(anchor => ({
      url: boardLink($(anchor).attr('href')), title: text($(anchor).text()),
    })).filter((link): link is CatalogLink => !!link.url && !!link.title);
    const first = links[0];
    if (!first) return;
    const id = Number(cell.attr('id')!.slice(1));
    const groupId = Number(cell.closest('tbody').attr('id')?.match(/^collapseobj_forumbit_(\d+)$/)?.[1]);
    const parentKey = categories.get(groupId);
    const description = text(cell.find('.forumdescription, .forum-description').first().text());
    const countCells = row.children('td').slice(-2).toArray().map(item => text($(item).text()));
    const count = (value: string | undefined): number | undefined => value && /^\d[\d, .]*$/.test(value) ? Number(value.replace(/[, .]/g, '')) : undefined;
    const threads = countCells.length === 2 && row.children('td').length >= 4 ? count(countCells[0]) : undefined;
    const posts = countCells.length === 2 && row.children('td').length >= 4 ? count(countCells[1]) : undefined;
    const viewingMatch = cell.text().match(/\(([\d,]+)\s+Viewing\)/i);
    const statusIcon = row.children('td').first().find('img[src*="/forum_"]').first().attr('src');
    const unread = statusIcon?.match(/forum_(new|old)(?:[_.])/i)?.[1]?.toLowerCase();
    const privateRow = row.children('td').toArray().some(item => item !== element && /^private$/i.test(text($(item).text())));
    upsert({ key: first.url, kind: 'forum', id, title: first.title, url: first.url,
      ...(parentKey ? { parentKey } : {}), ...(description ? { description } : {}),
      ...(threads !== undefined ? { threads } : {}), ...(posts !== undefined ? { posts } : {}),
      ...(viewingMatch ? { viewing: Number(viewingMatch[1]!.replaceAll(',', '')) } : {}),
      ...(privateRow ? { accessHint: 'private' as const } : {}),
      ...(unread ? { hasUnreadPosts: unread === 'new' } : {}),
    });
    for (const child of links.slice(1)) {
      if (child.url === first.url || nodes.has(child.url)) continue;
      const childId = Number(new URL(child.url).searchParams.get('f'));
      upsert({ key: child.url, kind: 'forum', title: child.title, url: child.url, parentKey: first.url,
        ...(Number.isSafeInteger(childId) && childId > 0 ? { id: childId } : {}),
      });
    }
  });
  if (!rows.length) {
    $('.forumtitle a[href], a.forumtitle, a[href*="forumdisplay.php?f="]').each((_, element) => {
      const link = boardLink($(element).attr('href'));
      const title = text($(element).text());
      if (!link || !title || nodes.has(link)) return;
      const id = Number(new URL(link).searchParams.get('f'));
      upsert({ key: link, kind: 'forum', title, url: link, ...(id > 0 ? { id } : {}) });
    });
  }
  const breadcrumbs: CatalogLink[] = [];
  const seen = new Set<string>();
  $('.navbar a[href], .breadcrumb a[href], [itemprop="itemListElement"] a[href]').each((_, element) => {
    try {
      const target = catalogUrl(publicUrl(new URL($(element).attr('href')!, url).href));
      const title = text($(element).text());
      if (title && !seen.has(target)) { breadcrumbs.push({ title, url: target }); seen.add(target); }
    } catch { /* Thread, account and external links are not directory ancestors. */ }
  });
  const root = catalogUrl(url);
  // A board page exposes its children; preserve their relationship to its root.
  if (root !== FORUM_HOME) for (const node of nodes.values()) if (!node.parentKey && node.key !== root) node.parentKey = root;
  return { title: text($('h1').first().text() || $('title').text()), nodes: [...nodes.values()], breadcrumbs };
}
