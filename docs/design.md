# Tool analysis and architecture

Reviewed **2026-12-07** for the independent, unofficial `unknowcheats-mcp`
project, version 0.1.0. UnknownCheats does not maintain or endorse this server.
The current interface has 23 tools, one guide resource and one research prompt;
146 automated tests exercise its offline behavior. Setup is documented in the
[README](../README.md), and capability gaps in the
[agent assessment](agent-capabilities.md).

## What agents need

Agents researching a forum need to discover the right board, search, read primary evidence, follow a citation, compare current discussion with older claims, and retain an explicitly dated local search corpus. A generic HTML fetch misses both the browser-session requirements and the forum's post/page structure. A tool that returns only an old opening post for a "latest" request can be misleading even when its network connection succeeds.

| Need | Design decision |
| --- | --- |
| Reach the site through its ordinary verification | Persistent managed Chromium/Camoufox or explicit Chromium attachment; visible setup, tested headless reads and actionable challenge state |
| Recover from startup failures on Windows | Chrome chooses port zero; read its profile-specific DevToolsActivePort; bounded connection attempts; no hardcoded/stale debugging port |
| Preserve private authentication | Site sign-in stays in the configured browser profile; no passwords/cookie values returned by tools or stored in repository files |
| Discover topics | Board directory, native search form, clearly identified bounded board scan |
| Navigate categories and nested boards | `forum_catalog` distinguishes category groups from boards, preserves parents and exposes inline children; explicit page-only coverage |
| Continue search evidence | Validate existing `searchid` pagination and consume `nextUrl` without resubmitting the form |
| Assess current claims | First + newest pages, explicit page failures, fetched timestamps, separate output truncation |
| Attribute evidence | Post IDs/URLs, author/profile, source date labels, ISO only when unambiguous |
| Read implementation evidence | Code extraction as inert text; quoted material separated from author text |
| Compare sources efficiently | Bounded bulk reads with independent results and early stop on session/rate-limit errors |
| Assess provenance | Public author reputation as a signal, never proof |
| Inspect attachments | Metadata first; explicit opt-in bounded downloads with hashes; no execution or archive extraction |
| Reuse evidence offline | Bounded persistent index with snippets, dates and age; explicit corruption handling |
| Troubleshoot without leaking session data | Safe selector counts, profile owner errors and Chrome discovery diagnostics |

Posting, private messages and account changes do not help the research path enough to justify additional write surfaces here. The MCP deliberately offers forum reads and local evidence management.

## Components

`cli.ts` selects stdio MCP, ordinary browser sign-in/setup, or local doctor output. `server.ts` declares Zod-validated tool contracts, resources/prompts, annotations, error envelopes and a response text budget. `forum-client.ts` orchestrates evidence reads and coverage. `forum-parser.ts` is a pure Cheerio parser tested with synthetic fixtures. `search-index.ts` implements persistent offline search with no network.

`forum-catalog.ts` parses the page-visible category/board hierarchy separately
from discussion rows. `forum_catalog` exposes optional filtering/pagination,
statistics/access hints and breadcrumbs. Existing board browsing reuses its
first fetched document for child-board discovery. The
[agent capability assessment](agent-capabilities.md) describes the current tool
coverage, missing capabilities and headless operation.

`browser.ts` owns a serialized work queue. In managed mode it starts the system Chrome/Thorium executable without stealth flags, uses the browser's ephemeral debugging port on loopback, and connects through Playwright's CDP client. The browser remains running across normal MCP disconnections by default; the client detaches, removes its listeners, and releases the data-directory owner lock. A subsequent client reuses that browser and its session cookies/current document. `close_session` explicitly closes the managed browser, and `UC_KEEP_BROWSER_ALIVE=false` restores shutdown-on-disconnect.

Setting `UC_ATTACH_PROFILE_DIR` explicitly opts into a running personal Chrome/Thorium profile. Attachment reads that root's `DevToolsActivePort`, connects only over loopback, and uses a forum tab or opens a new one without repurposing unrelated tabs. It never launches, stops, copies or rewrites the selected profile. A missing endpoint returns `BROWSER_NOT_ATTACHABLE`; both `close_session` and disconnect only detach, regardless of the keep-open setting. The data-directory lock excludes simultaneous owners using the same MCP data directory; use one server per attached profile. No cookie database extraction or replay occurs.

`UC_BROWSER_ENGINE=camoufox` explicitly selects the optional Firefox backend.
`camoufox.ts` resolves it from a separate runtime directory so its older
Playwright peer does not replace the Chromium driver's dependency. It requires
an already installed executable, starts a dedicated persistent Firefox context,
and uses the same serialized browser reads, URL validation, parsers and MCP
contracts. Firefox navigation waits for `load` so a transient empty document is
not parsed as a completed forum page. The context closes on disconnect and its
profile remains; keep-open and Chromium attachment options are rejected for
this engine. Managed downloads report an explicit unsupported-backend error.
Startup failures close an already-created context and release its owner lock.
The [browser trials](browser-driver-trials.md) distinguish public reads, the
initial guest search denial and the later validated signed-in native search.

Both managed engines honor `UC_HEADLESS`. The tested local Camoufox deployment
uses `true`; the portable setup default remains `false`. No automatic visible
fallback exists. A headless verification or sign-in requirement directs the
operator to stop MCP, run visible `auth` with the same engine/profile/runtime
settings, then reconnect headless. This launch option does not change the mode
of an already running attached personal browser.

Cloudflare interstitials are identified from document structure, not arbitrary words inside a post. The session waits a bounded time for the site/person, then returns an actionable state while keeping Chrome open. The next read can consume the manually verified page. Main-frame statuses are tracked through redirects and DOM reads tolerate transient navigation. Public tool URLs use a read endpoint/action allowlist, and the final document is validated again. Chrome traffic is not intercepted or rewritten, so its ordinary network stack and cache remain active.

Access detection requires numeric forum/post/thread IDs; navigation cells such
as `forumjump` do not establish forum content. This keeps a guest permissions
page distinguishable from a generic 403 or an active challenge. The documented
`cf-mitigated: challenge` header is retained as a boolean through navigation,
reconnected-document checkpoints and browser reads. Background detection
scripts alone do not establish a challenge. Authentication diagnostics use
non-post session markers or logout links and report only state/source, never
marker values; cookie presence is separate evidence.

Search fills the actual advanced form and clicks its search button, keeping fields scoped to that form rather than unrelated navbar searches or preference controls. Its anti-CSRF token remains in the browser and is never serialized into a tool result. Pending searches can consume verified results without another POST. If verification instead returns the empty advanced form, the next call submits the requested query once; a form that still returns without results is a search failure. Unknown result markup is reported explicitly, not treated as an empty successful search. Browsing and search retain partial-page errors rather than presenting incomplete results as a complete crawl. Member search stays in that browser even when public page reads use the optional helper.

## Optional unattended HTML transport

`html-solver.ts` sends only validated public page GET requests to a configured
loopback FlareSolverr-compatible helper. `UC_TRANSPORT=solver` bypasses ordinary
browser startup; `auto` retains the existing browser-first behavior and recovers
only typed `CHALLENGE_REQUIRED` failures when the helper is configured. Explicit
`browser` mode, login failures and rate limits never change into guest reads.
Existing native search result IDs stay in the member browser under `auto`.

The helper uses a temporary browser per request and returns rendered HTML to the
same parsers/index. Its cookies and driver errors are discarded. Selenium's
synthetic 200 is represented internally as unknown status 0, and public source
metadata reports `httpStatus: null` with `solver_html` transport. Reads serialize,
enforce pacing, response/envelope byte limits, a real deadline, a bounded pending
queue and a 32 MiB serialized cache. The absolute deadline starts at admission
and includes queue wait, pacing, helper I/O and body reads. Caller cancellation
removes queued work and aborts active local I/O. Cache clear generations and
abort checks prevent cleared or cancelled work from refilling the cache.
Closing MCP aborts waiting and active helper work. FlareSolverr owns eventual
temporary-browser cleanup; its submitted solve timeout uses the remaining budget. The
normal browser/profile lifecycle remains independent; solver-only session close
does not attach, lock, launch or close a normal browser.

Stateful browser operations return `BROWSER_REQUIRED` in solver-only mode.
Bounded board-title search works through page reads. Direct attachment downloads
and native submission routes are excluded from helper reads. See
[deployment details and live evidence](unattended-html.md).

`continue_search` accepts an existing native search ID, validates subsequent
pagination against that same ID and reuses the result collector without another
form submission. Expired/unrecognized results return `SEARCH_RESULTS_UNAVAILABLE`.
The `subforum` option on `search_forum` remains a bounded title scan; author,
body-search and sort controls there return `SEARCH_FILTER_UNSUPPORTED`.

`browser-read.ts` makes bounded same-origin HTML requests from within a readable forum document, using Chrome's own credentials. It revalidates cache entries and reports the real request timestamp. It does not follow fetch redirects or replace Chrome's cookie store with copied tokens. If a response needs normal document verification, the ordinary navigation path displays it. Existing readable documents may be reused without relabeling their navigation timestamp; ordinary `fresh=true` reads revalidate instead. A completed verification is consumed once before another request.

`session-evidence.ts` reports only cookie presence and clearance expiry; values/names never leave this helper. A cookie flag never proves authentication. `browser-state.json` is a bounded optional local checkpoint containing current document identity, pending search/query state and request cooldowns. It is tied to a hash of the specific Chrome debugging instance, contains no cookies or form tokens, and is not reused after a browser restart. Changed/old checkpoints cannot replace the browser profile.

## Bounds and evidence limits

Live reads are serialized and paced. Tools cap pages, threads, posts, code blocks and content length; a shared response content budget preserves source/coverage metadata. Memory HTML cache entries retain their fetch date. The offline index contains only extracted evidence, is capped at 5,000 documents and uses atomic snapshots. A failed/corrupt index does not erase a successful live read; the result reports the indexing error.

Listing and search caps disclose returned/omitted counts separately from fetched
page completeness. Bounded intra-page continuation fingerprints the deduplicated
results and page state; changed snapshots fail explicitly. Attachment description
windows disclose original/returned lengths and a Unicode-safe recovery offset,
including cuts imposed by the aggregate response budget. Numeric URL identities
must be positive safe integers before reads or comparisons. See the
[deep audit repair contracts](deep-audit-content-repairs-2026-12-06.md).

Thread page URLs use vBulletin's thread ID when necessary. This avoids treating a numeric word in a title as a page suffix. Default output prioritizes the latest pages, and per-page returned post counts distinguish fetched coverage from returned content. Relative or timezone-free forum dates remain source labels rather than guessed ISO dates.

The public forum can be tested without an account after normal verification. Native search and downloads may require a member session; code and offline fixtures cannot establish that the site will grant a particular account access. Live validation must state exactly which functions and pages succeeded. No claim of universal Cloudflare acceptance is made.


## Browser operation admission and cancellation

The browser has a physical queue capped at 32 queued-plus-active operations (configurable
lower). Its absolute operation deadline starts at admission, including queue wait,
startup, navigation, body extraction and checkpoint work. MCP cancellation is scoped
through AsyncLocalStorage to the requesting operation. Queued cancellation removes the
entry immediately. A cancelled or timed-out active operation remains quarantined until
its underlying work actually drains; new work fails explicitly with
`BROWSER_RECOVERY_REQUIRED`, avoiding overlapping writes to the shared browser page.
The server does not close a personal tab to force a cancellation. Session shutdown
allows a short drain grace, rejects remaining queue work, and closes only its managed
runtime or detaches from an explicitly attached browser.

Thread reads bind both resolved and canonical thread IDs before merge/indexing.
Board reads require recognizable thread/child-board/explicit-empty markup and check
resolved board coordinates. Renamed thread slugs retain their numeric identity;
recognized canonical board aliases and selected native forum IDs can resolve legacy
board redirects. Profile extraction requires explicit/native profile anchors. File
metadata uses a recognizable description node or native File Name/Description/detail
table, never an arbitrary Author sidebar row. Per-post omission metadata is separate
from page-fetch completeness. All UTF-16 budgets preserve scalar boundaries.
