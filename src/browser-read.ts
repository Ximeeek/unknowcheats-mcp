import type { Page } from 'playwright-core';
import { forumUrl } from './urls.js';

export type BrowserReadResult = {
  ok: true; url: string; status: number; html: string; fetchedAt: string; retryAfter?: string; cloudflareChallenge?: boolean;
} | { ok: false; reason: 'different_origin' | 'network_error' | 'not_html' | 'too_large' };

/** The current site's own browser context makes the request, including its normal cookies. */
export async function readInBrowser(page: Page, input: string, timeoutMs: number, fresh: boolean): Promise<BrowserReadResult> {
  const url = forumUrl(input);
  if (new URL(page.url()).origin !== new URL(url).origin) return { ok: false, reason: 'different_origin' };
  try {
    return await page.evaluate(async ({ target, timeout, revalidate, maxBytes }) => {
      if (location.origin !== new URL(target).origin) return { ok: false as const, reason: 'different_origin' as const };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeout);
      try {
        // No cookie export/replay, header impersonation, or network interception.
        // Redirects are left for normal navigation so a fetch never follows offsite.
        const response = await fetch(target, {
          credentials: 'same-origin', redirect: 'error',
          // Our own HTML cache tracks original fetch dates. Every browser
          // request revalidates so HTTP cache hits cannot invent a newer date.
          cache: 'no-cache', signal: controller.signal,
          headers: { Accept: 'text/html,application/xhtml+xml' },
        });
        if (!/text\/html|application\/xhtml\+xml/i.test(response.headers.get('content-type') ?? '') || !response.body) return { ok: false as const, reason: 'not_html' as const };
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > maxBytes) { await reader.cancel(); return { ok: false as const, reason: 'too_large' as const }; }
          chunks.push(chunk.value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        const charset = response.headers.get('content-type')?.match(/charset=["']?([\w-]+)/i)?.[1];
        let decoder: TextDecoder;
        try { decoder = new TextDecoder(charset || 'utf-8'); } catch { decoder = new TextDecoder(); }
        return { ok: true as const, url: response.url, status: response.status, html: decoder.decode(bytes), fetchedAt: new Date().toISOString(), cloudflareChallenge: response.headers.get('cf-mitigated')?.toLowerCase() === 'challenge', ...(response.headers.get('retry-after') ? { retryAfter: response.headers.get('retry-after')! } : {}) };
      } catch { return { ok: false as const, reason: 'network_error' as const }; }
      finally { clearTimeout(timer); }
    }, { target: url, timeout: timeoutMs, revalidate: fresh, maxBytes: 4_000_000 });
  } catch { return { ok: false, reason: 'network_error' }; }
}
