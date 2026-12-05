import test from 'node:test';
import assert from 'node:assert/strict';
import type { Page } from 'playwright-core';
import { readInBrowser } from '../src/browser-read.js';

const input = 'https://www.unknowncheats.me/forum/search.php';

async function withBrowserEnvironment<T>(response: () => Response | Promise<Response>, run: () => Promise<T>) {
  const previousFetch = globalThis.fetch;
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  globalThis.fetch = async () => response();
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'https://www.unknowncheats.me' } });
  try { return await run(); }
  finally {
    globalThis.fetch = previousFetch;
    if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
    else Reflect.deleteProperty(globalThis, 'location');
  }
}

function fixture() {
  return { url: () => input, evaluate: async (fn: (args: unknown) => unknown, args: unknown) => fn(args) } as unknown as Page;
}

test('same-origin document request uses browser credentials, not exported cookie values', async () => {
  let options: RequestInit | undefined;
  const oldFetch = globalThis.fetch;
  try {
    await withBrowserEnvironment(() => new Response('<title>Search</title>', { headers: { 'content-type': 'text/html; charset=utf-8' } }), async () => {
      const realMock = globalThis.fetch;
      globalThis.fetch = async (url, init) => { assert.equal(url, input); options = init; return realMock(url, init); };
      const result = await readInBrowser(fixture(), input, 2000, true);
      assert.equal(result.ok, true);
      if (result.ok) assert.equal(result.html, '<title>Search</title>');
    });
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(options?.credentials, 'same-origin');
  assert.equal(options?.redirect, 'error');
  assert.equal(options?.cache, 'no-cache');
  assert(!JSON.stringify(options).toLowerCase().includes('cookie'));
});

test('different origin, binary payload, oversized body and network failure all leave navigation as fallback', async () => {
  const different = { url: () => 'about:blank' } as unknown as Page;
  assert.equal((await readInBrowser(different, input, 2000, false)).ok, false);
  await withBrowserEnvironment(() => new Response('binary', { headers: { 'content-type': 'application/octet-stream' } }), async () => {
    assert.deepEqual(await readInBrowser(fixture(), input, 2000, false), { ok: false, reason: 'not_html' });
  });
  await withBrowserEnvironment(() => new Response('x'.repeat(4_000_001), { headers: { 'content-type': 'text/html' } }), async () => {
    assert.deepEqual(await readInBrowser(fixture(), input, 2000, false), { ok: false, reason: 'too_large' });
  });
  await withBrowserEnvironment(() => { throw new Error('Network unavailable'); }, async () => {
    assert.deepEqual(await readInBrowser(fixture(), input, 2000, false), { ok: false, reason: 'network_error' });
  });
});

test('read helper enforces the forum allowlist before page evaluation', async () => {
  await assert.rejects(readInBrowser(fixture(), 'https://example.com/', 2000, true), /Only HTTPS UnknownCheats/);
});

test('browser reads preserve the challenge response signal without returning unrelated headers', async () => {
  await withBrowserEnvironment(() => new Response('<title>Forum</title>', { status: 403, headers: { 'content-type': 'text/html', 'cf-mitigated': 'challenge', 'set-cookie': 'private=value' } }), async () => {
    const result = await readInBrowser(fixture(), input, 2000, true);
    assert(result.ok);
    assert.equal(result.cloudflareChallenge, true);
    assert(!JSON.stringify(result).includes('private=value'));
  });
});
