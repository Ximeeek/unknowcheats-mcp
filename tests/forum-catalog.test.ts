import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogUrl, parseForumCatalog } from '../src/forum-catalog.js';

const home = 'https://www.unknowncheats.me/forum/';

test('catalog separates category groups, board rows and inline child boards from threads/navigation', () => {
  const html = `<title>Forum directory</title><table>
    <tr><td class="tcat">Top 10 Stats</td></tr>
    <tr><td class="tcat"><a href="#top"><img id="collapseimg_forumbit_1"></a>General</td></tr>
    <tbody id="collapseobj_forumbit_1"><tr>
      <td><img src="icons/forum_new.gif"></td>
      <td id="f42"><a href="example-game/">Example Game</a> (3 Viewing)
        <div class="forumdescription">Public discussion</div>
        <a href="example-child/">Child board</a><a href="example-child/">Repeated child</a>
        <a href="example-game/123-topic.html">A thread</a><a href="https://example.com/forum/foreign/">Foreign</a>
      </td><td>Private</td><td>1,200</td><td>5,000</td>
    </tr></tbody>
    <tr><td class="tcat"><img id="collapseimg_forumbit_2">Other games</td></tr>
    <tbody id="collapseobj_forumbit_2"><tr><td><img src="icons/forum_old.gif"></td>
      <td id="f84"><a href="forumdisplay.php?f=84">Another game</a></td><td>Last post</td><td>0</td><td>0</td>
    </tr></tbody></table><a href="search.php">Search</a>`;
  const result = parseForumCatalog(html, home);
  assert.equal(result.nodes.length, 5);
  assert.deepEqual(result.nodes.filter(node => node.kind === 'category').map(node => [node.id, node.title]), [[1, 'General'], [2, 'Other games']]);
  const game = result.nodes.find(node => node.id === 42)!;
  assert.equal(game.parentKey, 'category:1');
  assert.equal(game.threads, 1200);
  assert.equal(game.posts, 5000);
  assert.equal(game.viewing, 3);
  assert.equal(game.hasUnreadPosts, true);
  assert.equal(game.accessHint, 'private');
  assert.equal(game.description, 'Public discussion');
  const child = result.nodes.find(node => node.title === 'Child board')!;
  assert.equal(child.parentKey, game.key);
  assert.equal(child.id, undefined, 'A rewritten child URL does not expose a numeric ID');
  assert.equal(result.nodes.find(node => node.id === 84)?.hasUnreadPosts, false);
  assert(!result.nodes.some(node => /topic|Foreign|Search|Top 10/.test(node.title)));
});

test('board catalog exposes breadcrumbs and attaches visible child rows to the requested board', () => {
  const root = `${home}parent/`;
  const result = parseForumCatalog(`<div class="navbar"><a href="${home}">Home</a><a href="${root}">Parent</a><a href="login.php?do=logout">Log out</a></div>
    <table><tr><td id="f21"><a href="../child/">Child</a></td></tr></table>`, `${root}index2.html`);
  assert.equal(result.nodes[0]?.parentKey, root);
  assert.equal(result.nodes[0]?.threads, undefined);
  assert.deepEqual(result.breadcrumbs, [{ title: 'Home', url: home }, { title: 'Parent', url: root }]);
});

test('catalog roots accept only directory pages and forum IDs', () => {
  assert.equal(catalogUrl(), home);
  assert.equal(catalogUrl('42'), `${home}forumdisplay.php?f=42`);
  assert.equal(catalogUrl('rob-run'), `${home}rob-run/`);
  assert.equal(catalogUrl(`${home}rob-run/index2.html`), `${home}rob-run/`);
  for (const input of [`${home}rob-run/123-topic.html`, `${home}search.php?searchid=1`, `${home}member.php?u=3`, 'https://example.com/forum/']) {
    assert.throws(() => catalogUrl(input));
  }
});
