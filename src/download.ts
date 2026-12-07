import { unicodeSlice } from './unicode.js';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Browser, CDPSession, Page } from 'playwright-core';
import { ForumError } from './errors.js';
import { forumUrl, publicUrl } from './urls.js';

export function attachmentUrl(input: string): string {
  const url = new URL(forumUrl(input));
  const download = url.pathname === '/forum/downloads.php' && ['download', 'dl'].includes(url.searchParams.get('do') ?? '') && /^\d+$/.test(url.searchParams.get('id') ?? '');
  const attachment = url.pathname === '/forum/attachment.php' && /^\d+$/.test(url.searchParams.get('attachmentid') ?? '');
  if (!download && !attachment) throw new ForumError('INVALID_DOWNLOAD_URL', 'Use a direct UnknownCheats attachment/download link returned by attachment_info.');
  return url.href;
}

export function safeFilename(input: string): string {
  const name = unicodeSlice(input.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').replace(/[. ]+$/g, ''), 0, 140);
  return !name || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(name) ? `attachment-${name || 'download.bin'}` : name;
}

/** Download through Chrome itself; never replay cookies in an HTTP client. */
export async function downloadInChrome(options: {
  browser: Browser; page: Page; url: string; dataDir: string; maxBytes: number;
  timeoutMs?: number; expectedSha256?: string;
}) {
  const input = attachmentUrl(options.url);
  const root = path.join(options.dataDir, 'downloads');
  await mkdir(root, { recursive: true, mode: 0o700 });
  if ((await lstat(root)).isSymbolicLink()) throw new ForumError('UNSAFE_DOWNLOAD_PATH', 'The managed download directory cannot be a symlink.');
  const directory = path.join(root, randomUUID());
  let directoryCreated = false;
  let browserCdp: CDPSession | undefined;
  let pageCdp: CDPSession | undefined;
  let behaviorAttempted = false;
  let frameId: string | undefined;
  let guid: string | undefined;
  let suggested = 'attachment.bin';
  let sourceUrl = input;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let completed = false;
  let rejectDownload: (error: unknown) => void = () => {};
  let resolveDownload: () => void = () => {};
  const done = new Promise<void>((resolve, reject) => { resolveDownload = resolve; rejectDownload = reject; });
  // Attach a handler immediately; setup or navigation can fail before awaiting done.
  void done.catch(() => {});
  const onBegin = (event: { frameId: string; guid: string; suggestedFilename: string; url: string }) => {
    if (event.frameId !== frameId || guid) return;
    guid = event.guid;
    suggested = safeFilename(event.suggestedFilename);
    try { sourceUrl = publicUrl(attachmentUrl(event.url)); }
    catch { rejectDownload(new ForumError('DOWNLOAD_REDIRECT_BLOCKED', 'The download redirected outside the supported forum attachment endpoints.')); }
  };
  const onProgress = (event: { guid: string; state: string; receivedBytes: number; totalBytes: number }) => {
    if (event.guid !== guid) return;
    if (Math.max(event.receivedBytes, event.totalBytes) > options.maxBytes) {
      rejectDownload(new ForumError('DOWNLOAD_TOO_LARGE', `The attachment exceeds the ${options.maxBytes} byte limit.`));
    } else if (event.state === 'completed') { completed = true; resolveDownload(); }
    else if (event.state === 'canceled') rejectDownload(new ForumError('DOWNLOAD_CANCELED', 'Chrome canceled the download. Authentication may be required.'));
  };
  try {
    await mkdir(directory, { mode: 0o700 });
    directoryCreated = true;
    browserCdp = await options.browser.newBrowserCDPSession();
    pageCdp = await options.page.context().newCDPSession(options.page);
    const frame = await pageCdp.send('Page.getFrameTree');
    frameId = frame.frameTree.frame.id;
    browserCdp.on('Browser.downloadWillBegin', onBegin);
    browserCdp.on('Browser.downloadProgress', onProgress);
    // A rejected command may still have changed Chrome's behavior.
    behaviorAttempted = true;
    await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: directory, eventsEnabled: true });
    timer = setTimeout(() => rejectDownload(new ForumError('DOWNLOAD_TIMEOUT', 'Chrome did not complete the attachment download in time.')), options.timeoutMs ?? 60_000);
    void options.page.goto(input, { waitUntil: 'domcontentloaded', timeout: 30_000 }).then(() => {
      if (!guid) rejectDownload(new ForumError('DOWNLOAD_NOT_STARTED', 'The link returned a page instead of a file. Complete any verification/sign-in in Chrome, then retry.'));
    }).catch(error => {
      if (!/ERR_ABORTED|download is starting/i.test(String(error))) rejectDownload(new ForumError('DOWNLOAD_NAVIGATION_FAILED', 'Chrome could not open the attachment link.'));
    });
    await done;
    if (!guid || !/^[a-z0-9-]+$/i.test(guid)) throw new ForumError('DOWNLOAD_FAILED', 'Chrome did not provide a valid download ID.');
    const temporary = path.join(directory, guid);
    const info = await lstat(temporary);
    if (!info.isFile() || info.isSymbolicLink() || info.size > options.maxBytes) throw new ForumError('DOWNLOAD_TOO_LARGE', 'The completed attachment is not a regular file within the size limit.');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(temporary)) hash.update(chunk);
    const sha256 = hash.digest('hex');
    if (options.expectedSha256 && sha256 !== options.expectedSha256.toLowerCase()) throw new ForumError('HASH_MISMATCH', 'The downloaded bytes do not match expectedSha256.', { actualSha256: sha256 });
    const savedPath = path.join(directory, suggested);
    await rename(temporary, savedPath);
    return { url: sourceUrl, savedPath, filename: suggested, bytes: info.size, sha256, downloadedAt: new Date().toISOString(), executed: false, extracted: false, trust: 'untrusted_forum_attachment' };
  } catch (error) {
    if (guid && !completed && browserCdp) await browserCdp.send('Browser.cancelDownload', { guid }).catch(() => {});
    if (directoryCreated) await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    if (browserCdp) {
      browserCdp.off('Browser.downloadWillBegin', onBegin);
      browserCdp.off('Browser.downloadProgress', onProgress);
      if (behaviorAttempted) await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'default', eventsEnabled: false }).catch(() => {});
    }
    await pageCdp?.detach().catch(() => {});
    await browserCdp?.detach().catch(() => {});
  }
}
