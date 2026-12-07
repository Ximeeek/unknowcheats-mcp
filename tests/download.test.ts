import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readdir, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import type { Browser, Page } from 'playwright-core';
import { attachmentUrl, downloadInChrome, safeFilename } from '../src/download.js';

const url = 'https://www.unknowncheats.me/forum/downloads.php?do=download&id=123';

function chromeFixture(bytes: string, reportedBytes = Buffer.byteLength(bytes)) {
  let downloadPath = '';
  let canceled = false;
  let resets = 0;
  let detached = 0;
  class Session extends EventEmitter {
    async send(method: string, params?: { downloadPath?: string; behavior?: string }) {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } };
      if (method === 'Browser.setDownloadBehavior' && params?.downloadPath) downloadPath = params.downloadPath;
      if (method === 'Browser.setDownloadBehavior' && params?.behavior === 'default') resets++;
      if (method === 'Browser.cancelDownload') canceled = true;
      return {};
    }
    async detach() { detached++; }
  }
  const session = new Session();
  const pageSession = new Session();
  const browser = { newBrowserCDPSession: async () => session } as unknown as Browser;
  const page = {
    context: () => ({ newCDPSession: async () => pageSession }),
    goto: async () => {
      session.emit('Browser.downloadWillBegin', { frameId: 'main', guid: '1234-aaaa', suggestedFilename: '../sample.txt', url });
      await writeFile(path.join(downloadPath, '1234-aaaa'), bytes);
      session.emit('Browser.downloadProgress', { guid: '1234-aaaa', state: 'inProgress', receivedBytes: reportedBytes, totalBytes: reportedBytes });
      if (reportedBytes < 1000) session.emit('Browser.downloadProgress', { guid: '1234-aaaa', state: 'completed', receivedBytes: reportedBytes, totalBytes: reportedBytes });
    },
  } as unknown as Page;
  return { browser, page, canceled: () => canceled, cleanup: () => ({ resets, detached, listeners: session.eventNames() }) };
}

test('only direct forum attachment endpoints are accepted and filenames stay inside managed directory', () => {
  assert.equal(attachmentUrl(url), url);
  for (const invalid of ['https://example.com/a.exe', 'https://www.unknowncheats.me/forum/downloads.php?do=file&id=123', 'https://www.unknowncheats.me/forum/attachment.php?attachmentid=../../bad']) assert.throws(() => attachmentUrl(invalid));
  assert.equal(safeFilename('../sample.txt'), '.._sample.txt');
  assert.equal(safeFilename('CON.txt'), 'attachment-CON.txt');
  assert(!safeFilename('path/with\\slash.exe').includes('/'));
});

test('Chrome attachment bytes are saved with SHA-256 and never executed or extracted', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-download-test-'));
  const fake = chromeFixture('inert fixture bytes');
  try {
    const result = await downloadInChrome({ ...fake, url, dataDir: directory, maxBytes: 2000 });
    assert.equal(await readFile(result.savedPath, 'utf8'), 'inert fixture bytes');
    assert.equal(result.sha256, createHash('sha256').update('inert fixture bytes').digest('hex'));
    assert(result.savedPath.startsWith(path.join(directory, 'downloads') + path.sep));
    assert.equal(result.executed, false);
    assert.equal(result.extracted, false);
    assert.deepEqual(fake.cleanup(), { resets: 1, detached: 2, listeners: [] });
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('oversized active downloads are canceled and partial data is removed', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-download-limit-'));
  const fake = chromeFixture('small partial bytes', 2000);
  try {
    await assert.rejects(downloadInChrome({ ...fake, url, dataDir: directory, maxBytes: 1000 }), /exceeds/);
    assert.equal(fake.canceled(), true);
    assert.deepEqual(await readdir(path.join(directory, 'downloads')), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('mismatched expected hash removes the downloaded file', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-download-hash-'));
  const fake = chromeFixture('different bytes');
  try {
    await assert.rejects(downloadInChrome({ ...fake, url, dataDir: directory, maxBytes: 2000, expectedSha256: '0'.repeat(64) }), /do not match/);
    assert.deepEqual(await readdir(path.join(directory, 'downloads')), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

for (const failure of ['browserCdp', 'pageContext', 'pageCdp', 'frameTree', 'listeners', 'setBehavior']) {
  test(`download setup cleans acquired resources when ${failure} fails`, async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'uc-download-setup-'));
    const setupError = new Error(`fixture ${failure} failure`);
    const detached: string[] = [];
    const behaviors: string[] = [];
    let navigations = 0;
    class Session extends EventEmitter {
      constructor(readonly name: string) { super(); }
      async send(method: string, params?: { behavior?: string }) {
        if (method === 'Page.getFrameTree') {
          if (failure === 'frameTree') throw setupError;
          return { frameTree: { frame: { id: 'main' } } };
        }
        if (method === 'Browser.setDownloadBehavior') {
          behaviors.push(params?.behavior ?? '');
          if (failure === 'setBehavior' && params?.behavior === 'allowAndName') throw setupError;
        }
        return {};
      }
      override on(event: string, listener: (...args: any[]) => void) {
        if (failure === 'listeners' && event === 'Browser.downloadProgress') throw setupError;
        return super.on(event, listener);
      }
      async detach() { detached.push(this.name); }
    }
    const browserSession = new Session('browser');
    const pageSession = new Session('page');
    const browser = {
      newBrowserCDPSession: async () => {
        if (failure === 'browserCdp') throw setupError;
        return browserSession;
      },
    } as unknown as Browser;
    const page = {
      context: () => {
        if (failure === 'pageContext') throw setupError;
        return { newCDPSession: async () => {
          if (failure === 'pageCdp') throw setupError;
          return pageSession;
        } };
      },
      goto: async () => { navigations++; },
    } as unknown as Page;
    try {
      await assert.rejects(downloadInChrome({ browser, page, url, dataDir: directory, maxBytes: 1024 }), error => error === setupError);
      assert.deepEqual(await readdir(path.join(directory, 'downloads')), []);
      assert.deepEqual(detached, failure === 'browserCdp' ? [] : ['pageContext', 'pageCdp'].includes(failure) ? ['browser'] : ['page', 'browser']);
      assert.deepEqual(behaviors, failure === 'setBehavior' ? ['allowAndName', 'default'] : []);
      assert.deepEqual(browserSession.eventNames(), []);
      assert.equal(navigations, 0);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}

test('cleanup failures do not hide the acquisition error or skip another acquired session', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'uc-download-cleanup-'));
  const setupError = new Error('fixture frame tree failure');
  const detached: string[] = [];
  class Session extends EventEmitter {
    constructor(readonly name: string) { super(); }
    async send() { throw setupError; }
    async detach() { detached.push(this.name); throw new Error('fixture detach failure'); }
  }
  const browser = { newBrowserCDPSession: async () => new Session('browser') } as unknown as Browser;
  const page = { context: () => ({ newCDPSession: async () => new Session('page') }) } as unknown as Page;
  try {
    await assert.rejects(downloadInChrome({ browser, page, url, dataDir: directory, maxBytes: 1024 }), error => error === setupError);
    assert.deepEqual(await readdir(path.join(directory, 'downloads')), []);
    assert.deepEqual(detached, ['page', 'browser']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
