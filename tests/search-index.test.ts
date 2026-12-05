import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LocalSearchIndex, SearchIndexError, type IndexDocument } from '../src/search-index.js';

async function fixture(t: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'uc-index-test-'));
  t.after(async () => { await rm(directory, { recursive: true, force: true }); });
  return join(directory, 'index.json');
}

function doc(id: string, overrides: Partial<IndexDocument> = {}): IndexDocument {
  return { id, title: `Thread ${id}`, text: 'A relevant forum message.', kind: 'post', url: `https://www.unknowncheats.me/forum/example/${id}.html`, fetchedAt: '2026-01-01T00:00:00.000Z', threadId: '1', subforum: 'example', ...overrides };
}

test('persists updates atomically and reopens with metadata and evidence snippets', async (t) => {
  const path = await fixture(t);
  const index = new LocalSearchIndex(path);
  assert.deepEqual(await index.upsert([doc('a', { title: 'ROB RUN', text: 'A detailed hardware identity discussion.' })]), { inserted: 1, updated: 0, evicted: 0, truncated: 0, total: 1 });
  assert.equal((await index.upsert([doc('a', { title: 'ROB RUN', text: 'Updated native hardware identity findings.' })])).updated, 1);
  const reopened = new LocalSearchIndex(path);
  const result = await reopened.search('ROB hardware');
  assert.equal(result.totalMatches, 1);
  assert.match(result.results[0]!.excerpt, /Updated native hardware/);
  assert.equal(result.results[0]!.fetchedAt, '2026-01-01T00:00:00.000Z');
  assert.ok(result.results[0]!.ageSeconds >= 0);
  assert.equal('text' in result.results[0]!, false);
  assert.equal((await reopened.stats()).posts, 1);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).version, 1);
});

test('all words must match across title and body, with filters and deterministic ranking', async (t) => {
  const index = new LocalSearchIndex(await fixture(t));
  await index.upsert([
    doc('a', { title: 'ROB RUN', text: 'GPU identity', subforum: 'Hardware' }),
    doc('b', { title: 'ROB RUN identity', text: 'GPU', subforum: 'Hardware' }),
    doc('c', { title: 'ROB', text: 'unrelated', threadId: '2' }),
  ]);
  const response = await index.search('rob identity');
  assert.equal(response.totalMatches, 2);
  assert.equal(response.results[0]!.id, 'b');
  assert.equal((await index.search('rob identity', { subforum: 'hardware' })).totalMatches, 2);
  assert.equal((await index.search('rob identity', { threadId: '2' })).totalMatches, 0);
  assert.equal((await index.search('rob identity', { limit: 1 })).results.length, 1);
});

test('normalizes Unicode compatibility and case without losing original evidence', async (t) => {
  const index = new LocalSearchIndex(await fixture(t));
  await index.upsert([doc('u', { title: 'ŻÓŁĆ ＲＯＢ', text: 'cafe\u0301 ŁÓDŹ identity' })]);
  const result = await index.search('żółć rob café łódź');
  assert.equal(result.totalMatches, 1);
  assert.equal(result.results[0]!.title, 'ŻÓŁĆ ＲＯＢ');
});

test('evicts oldest fetched documents with stable ID tie-break and keeps memory bounded', async (t) => {
  const path = await fixture(t);
  const index = new LocalSearchIndex(path, { maxDocuments: 2 });
  const result = await index.upsert([doc('b'), doc('a'), doc('c', { fetchedAt: '2026-02-01T00:00:00Z' })]);
  assert.equal(result.evicted, 1);
  assert.deepEqual((await index.search('relevant')).results.map((item) => item.id).sort(), ['b', 'c']);
  assert.equal((await new LocalSearchIndex(path, { maxDocuments: 1 }).stats()).documents, 1);
});

test('reports corrupt index and preserves it until explicitly cleared', async (t) => {
  const path = await fixture(t);
  await writeFile(path, '{broken JSON', 'utf8');
  const index = new LocalSearchIndex(path);
  await assert.rejects(index.stats(), (error: unknown) => error instanceof SearchIndexError && error.code === 'CORRUPT_INDEX');
  assert.equal(await readFile(path, 'utf8'), '{broken JSON');
  await index.clear();
  assert.equal((await index.stats()).documents, 0);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).documents.length, 0);
});

test('rejects unsupported structures and duplicate document IDs on disk', async (t) => {
  const path = await fixture(t);
  await writeFile(path, JSON.stringify({ version: 1, updatedAt: '2026-01-01', documents: [doc('same'), doc('same')] }));
  await assert.rejects(new LocalSearchIndex(path).stats(), { code: 'CORRUPT_INDEX' });
  await writeFile(path, JSON.stringify({ version: 2, updatedAt: '2026-01-01', documents: [] }));
  await assert.rejects(new LocalSearchIndex(path).stats(), { code: 'CORRUPT_INDEX' });
});

test('failed validation changes neither memory nor persisted snapshot', async (t) => {
  const path = await fixture(t);
  const index = new LocalSearchIndex(path);
  await index.upsert([doc('good')]);
  const before = await readFile(path, 'utf8');
  await assert.rejects(index.upsert([doc('new'), doc('bad', { url: 'javascript:alert(1)' })]), { code: 'INVALID_DOCUMENT' });
  assert.equal((await index.stats()).documents, 1);
  assert.equal(await readFile(path, 'utf8'), before);
});

test('serializes concurrent updates and persists all documents', async (t) => {
  const path = await fixture(t);
  const index = new LocalSearchIndex(path);
  await Promise.all(Array.from({ length: 20 }, (_, i) => index.upsert([doc(String(i))])));
  assert.equal((await new LocalSearchIndex(path).stats()).documents, 20);
});

test('bounds retained text, reports truncation, and returns matched excerpt', async (t) => {
  const path = await fixture(t);
  const index = new LocalSearchIndex(path, { maxTextChars: 1000 });
  const result = await index.upsert([doc('large', { text: `${'x '.repeat(300)}needle ${'y '.repeat(1000)}` })]);
  assert.equal(result.truncated, 1);
  const response = await index.search('needle');
  assert.match(response.results[0]!.excerpt, /needle/);
  assert.ok(response.results[0]!.excerpt.length <= 342);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).documents[0].text.length, 1000);
});

test('rejects invalid options and empty or excessive queries', async (t) => {
  const path = await fixture(t);
  assert.throws(() => new LocalSearchIndex(path, { maxDocuments: 5001 }), { code: 'INVALID_OPTIONS' });
  const index = new LocalSearchIndex(path);
  await assert.rejects(index.search('  !!! '), { code: 'INVALID_QUERY' });
  await assert.rejects(index.search('x'.repeat(501)), { code: 'INVALID_QUERY' });
  await assert.rejects(index.search('query', { limit: 101 }), { code: 'INVALID_OPTIONS' });
});

test('refuses symlinked index files without changing their targets', async (t) => {
  const path = await fixture(t);
  const target = `${path}.target`;
  await writeFile(target, 'private contents');
  try { await symlink(target, path, 'file'); }
  catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes(String((error as NodeJS.ErrnoException).code))) {
      t.skip('Creating symlinks requires an unavailable Windows privilege.');
      return;
    }
    throw error;
  }
  const index = new LocalSearchIndex(path);
  await assert.rejects(index.stats(), { code: 'UNSAFE_INDEX_PATH' });
  await assert.rejects(index.clear(), { code: 'UNSAFE_INDEX_PATH' });
  assert.equal(await readFile(target, 'utf8'), 'private contents');
});
