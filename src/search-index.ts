import { unicodeSlice } from './unicode.js';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface IndexDocument {
  id: string;
  url: string;
  title: string;
  text: string;
  kind: 'thread' | 'post';
  threadId?: string;
  subforum?: string;
  author?: string;
  publishedAt?: string;
  fetchedAt: string;
}

export interface SearchIndexOptions {
  /** Maximum retained documents; the absolute limit is 5,000. */
  maxDocuments?: number;
  /** Text retained per document; longer input is explicitly counted as truncated. */
  maxTextChars?: number;
}

export interface SearchOptions {
  limit?: number;
  subforum?: string;
  threadId?: string;
}

export type SearchResult = Omit<IndexDocument, 'text'> & {
  excerpt: string;
  score: number;
  ageSeconds: number;
};

export interface SearchResponse {
  query: string;
  terms: string[];
  results: SearchResult[];
  totalMatches: number;
  generatedAt: string;
  source: 'local_index';
}

export interface IndexStats {
  documents: number;
  threads: number;
  posts: number;
  maxDocuments: number;
  maxTextChars: number;
  oldestFetchedAt: string | null;
  newestFetchedAt: string | null;
  updatedAt: string | null;
  fileExists: boolean;
  source: 'local_index';
}

export interface UpsertResult {
  inserted: number;
  updated: number;
  evicted: number;
  truncated: number;
  total: number;
}

export class SearchIndexError extends Error {
  constructor(public readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'SearchIndexError';
  }
}

interface Snapshot {
  version: 1;
  updatedAt: string;
  documents: IndexDocument[];
}

const ABSOLUTE_MAX_DOCUMENTS = 5_000;
const MAX_FILE_BYTES = 300 * 1024 * 1024;
const MAX_QUERY_CHARS = 500;
const normalize = (value: string): string => value.normalize('NFKC').toLocaleLowerCase('en-US');
const termsOf = (value: string): string[] => [...new Set(normalize(value).match(/[\p{L}\p{N}_]+/gu) ?? [])];
const errorCode = (error: unknown): string | undefined =>
  typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined;

function boundedInteger(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new SearchIndexError('INVALID_OPTIONS', `${label} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

function requiredString(value: unknown, key: string, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim()) || value.length > maxLength) {
    throw new SearchIndexError('INVALID_DOCUMENT', `${key} must be ${allowEmpty ? 'a' : 'a nonempty'} string of at most ${maxLength} characters.`);
  }
  return value;
}

function timestamp(value: unknown, key: string): string {
  const input = requiredString(value, key, 64);
  const milliseconds = Date.parse(input);
  if (!Number.isFinite(milliseconds)) {
    throw new SearchIndexError('INVALID_DOCUMENT', `${key} must be a valid timestamp.`);
  }
  return new Date(milliseconds).toISOString();
}

function cleanDocument(input: unknown, maxTextChars: number): { document: IndexDocument; truncated: boolean } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new SearchIndexError('INVALID_DOCUMENT', 'Each index document must be an object.');
  }
  const item = input as Record<string, unknown>;
  const url = requiredString(item.url, 'url', 4096);
  let parsedUrl: URL;
  try { parsedUrl = new URL(url); }
  catch { throw new SearchIndexError('INVALID_DOCUMENT', 'url must be an absolute HTTP or HTTPS URL.'); }
  if (!['http:', 'https:'].includes(parsedUrl.protocol) || parsedUrl.username || parsedUrl.password) {
    throw new SearchIndexError('INVALID_DOCUMENT', 'url must be an absolute HTTP or HTTPS URL without credentials.');
  }
  if (item.kind !== 'thread' && item.kind !== 'post') {
    throw new SearchIndexError('INVALID_DOCUMENT', 'kind must be thread or post.');
  }
  if (typeof item.text !== 'string') {
    throw new SearchIndexError('INVALID_DOCUMENT', 'text must be a string.');
  }
  const document: IndexDocument = {
    id: requiredString(item.id, 'id', 512),
    url,
    title: requiredString(item.title, 'title', 1024, true),
    text: unicodeSlice(item.text, 0, maxTextChars),
    kind: item.kind,
    fetchedAt: timestamp(item.fetchedAt, 'fetchedAt'),
  };
  for (const key of ['threadId', 'subforum', 'author'] as const) {
    if (item[key] !== undefined) document[key] = requiredString(item[key], key, 512, true);
  }
  if (item.publishedAt !== undefined) document.publishedAt = timestamp(item.publishedAt, 'publishedAt');
  return { document, truncated: item.text.length > maxTextChars };
}

function oldestFirst(a: IndexDocument, b: IndexDocument): number {
  return a.fetchedAt.localeCompare(b.fetchedAt) || a.id.localeCompare(b.id, 'en');
}

function excerpt(text: string, terms: string[], maxChars = 340): string {
  const compact = text.replace(/\s+/gu, ' ').trim();
  if (compact.length <= maxChars) return compact;
  // NFKC can change string length; the original slice still provides nearby evidence.
  const searchable = normalize(compact);
  const positions = terms.map((term) => searchable.indexOf(term)).filter((position) => position >= 0);
  const first = positions.length ? Math.min(...positions) : 0;
  const start = Math.max(0, Math.min(first - 80, compact.length - maxChars));
  const end = Math.min(compact.length, start + maxChars);
  return `${start ? '…' : ''}${unicodeSlice(compact, start, end)}${end < compact.length ? '…' : ''}`;
}

/** Local, bounded, read/search cache. This class never performs a network request. */
export class LocalSearchIndex {
  readonly indexPath: string;
  readonly maxDocuments: number;
  readonly maxTextChars: number;
  private documents = new Map<string, IndexDocument>();
  private loaded = false;
  private fileExists = false;
  private updatedAt: string | null = null;
  private operation: Promise<unknown> = Promise.resolve();

  constructor(indexPath: string, options: SearchIndexOptions = {}) {
    this.indexPath = resolve(indexPath);
    this.maxDocuments = boundedInteger(options.maxDocuments ?? ABSOLUTE_MAX_DOCUMENTS, 1, ABSOLUTE_MAX_DOCUMENTS, 'maxDocuments');
    this.maxTextChars = boundedInteger(options.maxTextChars ?? 16_000, 100, 50_000, 'maxTextChars');
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const result = this.operation.then(action, action);
    this.operation = result.catch(() => undefined);
    return result;
  }

  private async assertRegularFile(): Promise<boolean> {
    try {
      const stat = await lstat(this.indexPath);
      if (stat.isSymbolicLink() || !stat.isFile()) {
        throw new SearchIndexError('UNSAFE_INDEX_PATH', 'The index path must be a regular file, not a symlink or directory.');
      }
      if (stat.size > MAX_FILE_BYTES) {
        throw new SearchIndexError('INDEX_TOO_LARGE', `Index exceeds the ${MAX_FILE_BYTES}-byte limit.`);
      }
      return true;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return false;
      throw error;
    }
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    if (!(await this.assertRegularFile())) {
      this.loaded = true;
      return;
    }
    let snapshot: unknown;
    try {
      snapshot = JSON.parse(await readFile(this.indexPath, 'utf8'));
    } catch (error) {
      throw new SearchIndexError('CORRUPT_INDEX', 'Cannot read the local index JSON. The existing file was preserved; repair it or explicitly clear the index.', { cause: error });
    }
    if (typeof snapshot !== 'object' || snapshot === null || !('version' in snapshot) || snapshot.version !== 1 ||
      !('documents' in snapshot) || !Array.isArray(snapshot.documents) || snapshot.documents.length > ABSOLUTE_MAX_DOCUMENTS ||
      !('updatedAt' in snapshot) || typeof snapshot.updatedAt !== 'string') {
      throw new SearchIndexError('CORRUPT_INDEX', 'Invalid or unsupported local index structure. The existing file was preserved.');
    }
    let validated: IndexDocument[];
    let updatedAt: string;
    try {
      validated = snapshot.documents.map((document: unknown) => cleanDocument(document, this.maxTextChars).document);
      updatedAt = timestamp(snapshot.updatedAt, 'updatedAt');
      if (new Set(validated.map((document) => document.id)).size !== validated.length) {
        throw new Error('Duplicate document IDs.');
      }
    } catch (error) {
      throw new SearchIndexError('CORRUPT_INDEX', 'The local index contains invalid documents. The existing file was preserved.', { cause: error });
    }
    const retained = validated.sort(oldestFirst).slice(-this.maxDocuments);
    this.documents = new Map(retained.map((document) => [document.id, document]));
    this.updatedAt = updatedAt;
    this.fileExists = true;
    this.loaded = true;
  }

  private async save(documents: Map<string, IndexDocument>, updatedAt: string): Promise<void> {
    await mkdir(dirname(this.indexPath), { recursive: true, mode: 0o700 });
    await this.assertRegularFile();
    const temporaryPath = `${this.indexPath}.${process.pid}.${randomUUID()}.tmp`;
    const snapshot: Snapshot = { version: 1, updatedAt, documents: [...documents.values()].sort(oldestFirst) };
    const encoded = JSON.stringify(snapshot);
    if (Buffer.byteLength(encoded, 'utf8') > MAX_FILE_BYTES) {
      throw new SearchIndexError('INDEX_TOO_LARGE', `Index exceeds the ${MAX_FILE_BYTES}-byte limit; reduce retained documents or text length.`);
    }
    let file;
    try {
      file = await open(temporaryPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      await file.writeFile(encoded, 'utf8');
      await file.sync();
      await file.close();
      file = undefined;
      await rename(temporaryPath, this.indexPath);
    } finally {
      await file?.close();
      await rm(temporaryPath, { force: true });
    }
    this.fileExists = true;
  }

  async upsert(input: IndexDocument[]): Promise<UpsertResult> {
    return this.serialize(async () => {
      if (!Array.isArray(input) || input.length > ABSOLUTE_MAX_DOCUMENTS) {
        throw new SearchIndexError('INVALID_DOCUMENT', 'upsert accepts at most 5,000 documents per call.');
      }
      const validated = input.map((document) => cleanDocument(document, this.maxTextChars));
      await this.load();
      const next = new Map(this.documents);
      let inserted = 0;
      let updated = 0;
      let truncated = 0;
      for (const { document, truncated: wasTruncated } of validated) {
        if (next.has(document.id)) updated += 1;
        else inserted += 1;
        if (wasTruncated) truncated += 1;
        next.set(document.id, document);
      }
      const evicted = Math.max(0, next.size - this.maxDocuments);
      if (evicted) {
        for (const document of [...next.values()].sort(oldestFirst).slice(0, evicted)) next.delete(document.id);
      }
      if (validated.length) {
        const updatedAt = new Date().toISOString();
        await this.save(next, updatedAt);
        this.documents = next;
        this.updatedAt = updatedAt;
      }
      return { inserted, updated, evicted, truncated, total: next.size };
    });
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResponse> {
    return this.serialize(async () => {
      if (typeof query !== 'string' || query.length > MAX_QUERY_CHARS) {
        throw new SearchIndexError('INVALID_QUERY', `query must contain at most ${MAX_QUERY_CHARS} characters.`);
      }
      const terms = termsOf(query);
      if (!terms.length || terms.length > 24) {
        throw new SearchIndexError('INVALID_QUERY', 'query must contain between 1 and 24 distinct words.');
      }
      const limit = boundedInteger(options.limit ?? 20, 1, 100, 'limit');
      await this.load();
      const now = Date.now();
      const results: SearchResult[] = [];
      for (const document of this.documents.values()) {
        if (options.subforum !== undefined && normalize(document.subforum ?? '') !== normalize(options.subforum)) continue;
        if (options.threadId !== undefined && document.threadId !== options.threadId) continue;
        const title = normalize(document.title);
        const body = normalize(document.text);
        const haystack = `${title}\n${body}`;
        if (!terms.every((term) => haystack.includes(term))) continue;
        let score = 0;
        for (const term of terms) {
          if (title.includes(term)) score += 8;
          const count = body.split(term).length - 1;
          score += Math.min(5, count);
        }
        if (title.includes(normalize(query.trim()))) score += 10;
        const { text: _text, ...metadata } = document;
        results.push({ ...metadata, excerpt: excerpt(document.text || document.title, terms), score, ageSeconds: Math.max(0, Math.floor((now - Date.parse(document.fetchedAt)) / 1000)) });
      }
      results.sort((a, b) => b.score - a.score || b.fetchedAt.localeCompare(a.fetchedAt) || a.id.localeCompare(b.id, 'en'));
      return { query, terms, results: results.slice(0, limit), totalMatches: results.length, generatedAt: new Date(now).toISOString(), source: 'local_index' };
    });
  }

  async stats(): Promise<IndexStats> {
    return this.serialize(async () => {
      await this.load();
      const ordered = [...this.documents.values()].sort(oldestFirst);
      return {
        documents: ordered.length,
        threads: ordered.filter((document) => document.kind === 'thread').length,
        posts: ordered.filter((document) => document.kind === 'post').length,
        maxDocuments: this.maxDocuments,
        maxTextChars: this.maxTextChars,
        oldestFetchedAt: ordered[0]?.fetchedAt ?? null,
        newestFetchedAt: ordered.at(-1)?.fetchedAt ?? null,
        updatedAt: this.updatedAt,
        fileExists: this.fileExists,
        source: 'local_index',
      };
    });
  }

  async clear(): Promise<{ removed: number }> {
    return this.serialize(async () => {
      // Explicit clear also recovers corrupt JSON, while refusing symlinks.
      await this.assertRegularFile();
      let removed = this.loaded ? this.documents.size : 0;
      if (!this.loaded) {
        try { await this.load(); removed = this.documents.size; }
        catch (error) { if (!(error instanceof SearchIndexError && error.code === 'CORRUPT_INDEX')) throw error; }
      }
      const next = new Map<string, IndexDocument>();
      const updatedAt = new Date().toISOString();
      await this.save(next, updatedAt);
      this.documents = next;
      this.updatedAt = updatedAt;
      this.loaded = true;
      return { removed };
    });
  }
}
