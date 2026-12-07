# Forum tools an agent needs

This assessment describes the independent, unofficial `unknowcheats-mcp`
project. It is not an UnknownCheats product or a statement from its forum staff.
The current server exposes 23 tools; the checked suite contains 146 tests. See
the [README](../README.md#project-status-and-documentation) for setup and the
documentation map.

Assessment updated **2026-12-07**; earlier browser observations retain their original dates. The goal is to let an
agent find the right place, obtain attributable evidence, assess freshness and
continue work efficiently. Tool count alone does not establish those abilities.

The [deep audit repairs](deep-audit-remediation-2026-12-07.md) document current
source binding, admission-time cancellation and recoverable output windows.

## Categories, boards and threads are different

The forum homepage exposes category groups such as **First-Person Shooters**,
boards such as **ROB RUN**, and smaller boards listed inside their parent rows.
A thread is a discussion inside a board. A directory tool should return the
first three structures and omit discussion links, latest-thread links, account
navigation, statistics widgets and external sites.

`list_subforums` remains a flat list of primary board rows. In the
signed-in headless session it found **113** rows. `forum_catalog` also
identified **8 category groups** and **126 inline child boards**, for **239
boards and 247 directory nodes** exposed on that homepage. These counts depend
on the current forum layout and account, and are not hardcoded expectations.

`forum_catalog` returns `key`, `kind`, optional numeric `id`, `title`, `url`, and
`parentKey` relationships. Observed counts, viewer counts, private-board hints
and unread icons are included when present. Numeric IDs are not guessed from
rewritten URLs or a child's title. Category headings without a real link do not
receive an invented URL.

- `forum_catalog({kind: "category"})` returns only category groups.
- `forum_catalog({kind: "forum"})` includes boards and inline child boards.
- `forum_catalog({query: "Rob Run"})` locates the relevant board.
- `forum_catalog({root: "rob-run"})` inspects that board's visible children and
  breadcrumbs; a numeric forum ID or board URL is also accepted.
- `limit`, `offset` and `nextOffset` bound returned nodes. The default limit is
  500, enough for the observed homepage. Reuse the same cached source when
  paging a directory to avoid mixing changing snapshots.

The directory is complete for the **observed page** when reported as such. It
does not claim to enumerate hidden forums or recursively visit every nested
board. Agents can explicitly inspect a selected parent. `browse_subforum` also
returns child boards and breadcrumbs from its existing first page, so a
category-only page is not mistaken for an empty discussion board. No extra
request is needed to obtain those children.

“Active” needs a definition. A listed board is currently visible; a “new posts”
icon is relative to this account's read state; neither proves recent posting or
permission to read every thread. Relative labels and missing dates must not be
turned into invented activity timestamps.

## Capability assessment

| Agent task | Available capability | Remaining gap or limit |
| --- | --- | --- |
| Discover the forum's structure | Hierarchical `forum_catalog`, flat `list_subforums`, board breadcrumbs and child boards | Only page-visible structure; no hidden-board inference or unbounded recursive crawl |
| Find discussion across the site | Native `search_forum`, author/title/sort controls, bounded board-title scans | A supplied `subforum` selects a title scan, not native board-scoped full-text search |
| Continue a useful search | `continue_search` follows an existing `searchid` and `nextUrl`, without another form submission | Search IDs are session-bound and can expire; each call remains page-limited |
| Inspect a selected board | `browse_subforum`, replies/views, pagination and explicit partial-page failures | Reliable last-post author/date extraction and richer prefix/sticky/closed metadata are still incomplete |
| Read primary evidence | `read_thread`, `read_post`, author/date/source URLs, quotes and code separation | Post edits, deleted replies and relative dates need careful interpretation |
| Check current discussion | First and newest three pages by default, requested/missing page coverage and per-page returned counts | No saved “last seen” cursor or change feed; bounded latest-page coverage can miss a long gap |
| Compare several sources | Bounded `bulk_read_threads`, independent results and source coverage | The agent still evaluates agreement; no generated agreement score is substituted for posts |
| Assess an author's provenance | `user_profile`, join date, public reputation and post counts | Reputation is not a correctness guarantee; private messages/account data are outside this workflow |
| Inspect assets | `attachment_info`, optional Chromium download with size/hash checks | Camoufox download backend and structured post image/attachment inventories are missing |
| Reuse collected evidence | Persistent offline `search_index`, timestamps/age, board/thread filters, bounded indexing | Author/type/date/freshness filters would make the existing corpus easier to query |
| Diagnose failures | Session/authentication states, `diagnose`, selector counts and cache/index health; optional local helper for unattended public HTML | Member sign-in remains in the normal browser; guest solver reads do not grant membership |
| Control cost and traffic | Serialized paced requests, caches, page/content budgets and rate-limit errors | Server limits still apply to result pagination; this is not a whole-site mirror |

## Changes implemented with this assessment

The catalogue exposes hierarchy and inline children. Existing
board browsing returns child boards without another fetch.
`continue_search` closes the gap between a returned `coverage.nextUrl` and an
agent's ability to consume it. It accepts only existing native-search result
URLs, validates pagination against the same search ID and reports expired or
unrecognized results explicitly. It never silently submits a replacement query.

Headless is now a tested operating mode for the existing persistent Camoufox
account. Diagnostics expose both the selected mode and the absence of an
automatic visible fallback. A headless challenge reports how to recover the
same profile through a one-time visible `auth` operation.

## Unattended public-page access

The optional local helper removes the manual verification dependency from the
configured public HTML path. `UC_TRANSPORT=solver` reads guest pages directly;
`auto` recovers browser challenges through the configured helper while preserving
normal reads when they work. Native/member search, member search continuations
under `auto`, and explicit downloads remain separate browser operations. Guest
solver success never establishes membership or access to private material.

Directory discovery, bounded listing/title scans, thread/post reads, inert code
extraction and indexing keep their existing parsers and coverage limits. Sources
identify `solver_html` and unknown HTTP status rather than inventing an observed
200. [Deployment and acceptance](unattended-html.md) distinguish real live checks
from synthetic regression coverage. Existing signed-in browser trials are not
reclassified as broken or replaced by the guest tests.

## Highest-value later extensions

1. **Native board-scoped search.** Add a separately named native forum-ID filter
   to the real form, rather than silently changing the existing `subforum`
   title-scan contract. Unsupported native-only filters on a board scan now
   return `SEARCH_FILTER_UNSUPPORTED` instead of being silently ignored.
   Preserve the selected filters in results and search
   cache identities. Tests must verify that the actual form receives the scope.
2. **Read updates after a cursor.** A last-seen post ID and bounded recent-page
   read can reduce repeated text. Report whether the previous boundary was
   found; otherwise report an unresolved gap. New post IDs alone do not detect
   edits or deletions of older material.
3. **Structured post assets.** Expose source-linked image, attachment and
   cross-post references before downloading anything. Keep quoted assets
   distinct from the current author's assets and preserve external origins.
4. **Richer offline filters.** The index already stores author, type and optional
   publication time. Add filters for those values and maximum fetch age;
   unknown publication dates must not match a constrained date interval.

These are analysis priorities, not claims that those extensions already exist.
Posting, private messages and account changes are separate workflows and were
not needed for the research capabilities assessed here.

## Headless operation and live checks

Set `UC_HEADLESS=true` for the server. This starts the browser process without a
visible window while retaining its configured persistent profile. It does not
remove the browser dependency. Managed Camoufox closes on MCP disconnect; its
persistent login was verified across a new process. The local installation used
for these checks is configured headless. Portable defaults remain visible for
initial account setup.

An attachment to an already running visible Chrome/Thorium keeps that browser's
mode. `UC_HEADLESS` controls managed launches; it does not hide a personal browser.

There is no automatic switch to a visible browser. An interactive site check
returns `CHALLENGE_REQUIRED`; a guest permissions page returns `LOGIN_REQUIRED`.
To recover a profile, stop its MCP owner, run `auth` with `UC_HEADLESS=false`,
complete the normal site step, then reconnect with headless enabled. Ordinary
MCP calls do not open an interactive window as a fallback. Keep the same engine,
data directory and runtime/executable settings for `auth`; a separate shell does
not inherit an MCP client's server environment automatically.

The opt-in `test:live:catalog` check exercises the actual stdio tool contracts:
session, complete visible homepage directory, category-only/query views, a
selected board's directory, native `Rob Run` search and existing result-page
continuation. `--require-headless --require-login` asserts the tested operating
mode. `--wait-rate-limit` permits one retry after a server-reported cooldown of
at most 120 seconds; a longer cooldown remains a reported failure. Forum bodies,
cookies and credentials are excluded from its summary and this repository.

The headless stdio check observed 23 tools, the catalogue counts above, a
signed-in account, and HTTP 200 with 20 matches on each of the first two native
`Rob Run` result pages. The first continuation attempt returned `RATE_LIMITED`;
after honoring its 60-second cooldown, the same continuation succeeded without
another form submission. No interactive verification or visible fallback was
used. These observations establish this workflow, not guaranteed future access.
