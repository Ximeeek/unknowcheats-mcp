import test from 'node:test';
import assert from 'node:assert/strict';
import { unicodeSlice } from '../src/unicode.js';
import { boundOutput } from '../src/server.js';
import { LocalSearchIndex } from '../src/search-index.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
const wellFormed = (s: string) => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s);
test('F10 every slice boundary and response budget preserves Unicode scalars', () => {
  const value = 'a'.repeat(199) + '\uD83D\uDE42' + 'b'.repeat(150) + '\uD83D\uDE42tail';
  assert.equal(value.codePointAt(199), 0x1f642);
  for (let end = 0; end <= value.length; end++) for (const start of [0, 199, 200, 201, 350]) {
    const output = unicodeSlice(value, start, end);
    assert.ok(wellFormed(output));
    assert.ok(output.length <= Math.max(0, end - Math.max(0, start)));
  }
  for (let budget = 0; budget <= value.length; budget++) {
    const output = boundOutput({ text: value, quotes: [value], code: value }, budget);
    assert.ok(wellFormed(JSON.stringify(output.data)));
    for (const text of Object.values(output.data as Record<string, unknown>).flat()) if (typeof text === 'string') assert.ok(wellFormed(text));
  }
});
test('F10 local index text and excerpts preserve Unicode at both boundaries', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'uc-unicode-'));
  try {
    const index = new LocalSearchIndex(path.join(dir, 'index.json'), { maxTextChars: 200 });
    const saved = await index.upsert([{ id: 'p1', kind: 'post', title: 'Unicode', url: 'https://example.com', text: 'a'.repeat(199) + '\uD83D\uDE42tail', fetchedAt: new Date().toISOString() }]);
    assert.equal(saved.truncated, 1);
    const result = await index.search('aaa');
    assert.ok(wellFormed(result.results[0]!.excerpt));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
