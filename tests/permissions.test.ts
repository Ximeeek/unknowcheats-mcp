import test from 'node:test';
import assert from 'node:assert/strict';
import { identifyAccess } from '../src/forum-parser.js';

test('classic generic vBulletin permission table is a login requirement after Cloudflare completes', () => {
  const html = '<title>Message - UnknownCheats</title><table class="tborder"><tr><td class="thead">Message</td></tr><tr><td class="alt1">You are not logged in or you do not have permission to access this page. This could be due to one of several reasons:<form><input name="vb_login_username"><input type="password" name="vb_login_password"></form>The administrator may have required you to register before you can view this page.</td></tr></table>';
  assert.equal(identifyAccess(html, 'https://www.unknowncheats.me/forum/search.php'), 'login_required');
});

test('an actual post quoting a permission message remains readable evidence', () => {
  const html = '<title>Discussion</title><table id="post123"><div id="post_message_123">You are not logged in or you do not have permission to access this page.</div></table>';
  assert.equal(identifyAccess(html, 'https://www.unknowncheats.me/forum/test/123-discussion.html'), 'ok');
});
