import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BrowserSession } from '../src/browser.js';
import { loadConfig } from '../src/config.js';
import { ForumClient } from '../src/forum-client.js';
import { LocalSearchIndex } from '../src/search-index.js';
import { errorResult } from '../src/errors.js';
const directory = await mkdtemp(path.join(tmpdir(), 'uc-metadata-verification-'));
const browser = new BrowserSession(loadConfig({ ...process.env, UC_DATA_DIR: directory, UC_KEEP_BROWSER_ALIVE: 'false', UC_ATTACH_PROFILE_DIR: '', UC_ENABLE_DOWNLOADS: 'false' }));
const client = new ForumClient(browser, new LocalSearchIndex(path.join(directory, 'index.json')));
const records: unknown[] = [];
try {
  await assert.rejects(client.userProfile('https://www.unknowncheats.me/forum/index.php'), { code: 'INVALID_URL' });
  records.push({ check: 'homepage profile rejected before network access', verified: true });
  const profile = await client.userProfile('398315');
  assert.equal(profile.name, 'DrWhat'); assert.equal(profile.userId, 398315); assert.equal(profile.fields['User Name'], undefined);
  records.push({ check: 'actual public profile', url: profile.url, fetchedAt: profile.fetchedAt, transport: profile.transport, name: profile.name, userId: profile.userId, postCount: profile.postCount, fieldNames: Object.keys(profile.fields), verified: true });
  const file = await client.attachmentInfo('https://www.unknowncheats.me/forum/downloads.php?do=file&id=60244');
  assert.equal(file.title, 'Pavlov'); assert.ok(file.fields.Author); assert.ok(file.fields.SHA256); assert.equal(file.fields['User Name'], undefined); assert.equal(Object.keys(file.fields).filter(key => /Xenos|Injector|CSGhost|modest-menu|Winject/i.test(key)).length, 0); assert.ok(file.description.length > 0);
  records.push({ check: 'actual passive file description; no binary fetched', url: file.url, fetchedAt: file.fetchedAt, transport: file.transport, title: file.title, fieldNames: Object.keys(file.fields), descriptionCharacters: file.description.length, downloaded: file.downloaded, verified: true });
} catch (error) { process.exitCode = 1; records.push({ error: errorResult(error) }); }
finally {
  await browser.close(); await rm(directory, { recursive: true, force: true });
  await mkdir('docs/audit-evidence', { recursive: true });
  await writeFile('docs/audit-evidence/2026-12-06-repair-live-metadata.json', JSON.stringify({ checkedAt: new Date().toISOString(), kind: 'live public metadata through an isolated managed browser profile; no member sign-in, attachment download or account changes', records }, null, 2));
  console.log(JSON.stringify(records, null, 2));
}
