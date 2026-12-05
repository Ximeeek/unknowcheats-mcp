# unknowcheats-mcp

An original Model Context Protocol server for **[UnknownCheats](https://www.unknowncheats.me/forum/)**. The repository name intentionally follows `unknowcheats-mcp`.

It reads the forum through a **persistent browser session**. By default it manages installed Chrome with a dedicated profile; you can explicitly attach an already running Chrome/Thorium profile instead. An optional **Camoufox** engine uses a separate Firefox profile and an isolated runtime. Managed Chromium stays open across MCP disconnections by default; Camoufox closes its window while retaining its persistent profile. When the site requires verification or sign-in, the tools report that state. Sign in in the selected browser when member-only functions need an account.

There are no CAPTCHA solvers, automatic verification clicks, clearance-token services, rotating proxies, or imported personal-browser cookies. Camoufox uses its upstream browser identity behavior when explicitly selected. No software can guarantee that Cloudflare will admit every session. A successful MCP handshake alone does not establish forum access.

## Install

The default Chromium engine requires **Node.js 22+**, Git, and Google Chrome or Thorium. It does not download a browser or require Bun. The optional Camoufox runtime requires Node.js **22.15+** and a separate browser download.

```sh
git clone https://github.com/Ximeeek/unknowcheats-mcp.git
cd unknowcheats-mcp
npm ci
npm run check
npm test
node dist/cli.js doctor
```

`npm ci` builds the TypeScript entry point through the `prepare` script. To rebuild after editing, run `npm run build`.

## Connect an MCP client

Use an **absolute** path to `dist/cli.js`. The server uses stdio; stdout contains only MCP messages. Chrome starts lazily when a live forum tool needs it.

```json
{
  "mcpServers": {
    "unknowncheats": {
      "command": "node",
      "args": ["/absolute/path/unknowcheats-mcp/dist/cli.js", "serve"]
    }
  }
}
```

For Codex on Windows, in `%USERPROFILE%\.codex\config.toml`:

```toml
[mcp_servers.unknowncheats]
command = "C:/Program Files/nodejs/node.exe"
args = ["C:/Users/YOUR_USER/Documents/unknowcheats-mcp/dist/cli.js", "serve"]
startup_timeout_sec = 30
tool_timeout_sec = 180

[mcp_servers.unknowncheats.env]
UC_CHROME_PATH = "C:/Program Files/Google/Chrome/Application/chrome.exe"
UC_KEEP_BROWSER_ALIVE = "true"
UC_BROWSER_FETCH = "true"
```

Restart the client's MCP connection after changing its configuration. Do not run two servers with the same `UC_DATA_DIR`; the profile has an exclusive owner lock. Separate clients can use separate data directories.

## First session

1. Call `session_status` or `diagnose`.
2. Call `open_session`. It reconnects to the dedicated Chrome and retains its current forum tab; a new window is created only when needed.
3. Complete any **normal verification** in that window. Sign in there if needed. The MCP never requests or exports your password or cookies.
4. Retry the original tool. When verification has completed, the server consumes the verified page rather than immediately reloading it.

For setup outside an MCP client:

```sh
node dist/cli.js auth
# Or open a specific forum page:
node dist/cli.js auth https://www.unknowncheats.me/forum/other-fps-games/
```

The `auth` command owns the profile until you press Ctrl+C. With the default keep-open setting, Ctrl+C releases ownership while **Chrome remains running**, so the MCP can reuse its session cookies and current page. Stop `auth` before starting the MCP server with the same profile. Closing Chrome yourself also ends the command. Persistent profile data remains on this computer.

### Reuse a signed-in Chromium session

Sign in directly in this dedicated Chrome window. Select the site's **Remember Me** option if you want its ordinary persistent login. Keep using the same `UC_DATA_DIR`. The MCP does not import or extract cookies from a personal browser. With `UC_KEEP_BROWSER_ALIVE=true`, disconnecting/reconnecting MCP preserves Chrome itself, including cookies that exist only for the lifetime of the browser session.

`session_status` reports `reusedBrowser`, `authenticated`, `authenticationState`
(`signed_in`, `guest`, or `unknown`), and cookie **presence/expiry only**. Sign-in
comes from the page's session marker or logout navigation, never merely from
cookie presence; no marker values are returned. `authenticationSource` names
the evidence. A Cloudflare clearance cookie can exist while the site still asks
for verification; login cookies and Cloudflare clearance serve different
purposes. A saved cookie cannot promise permanent access.

For ordinary reads, the server can issue a same-origin HTML request **inside the existing forum tab**, with Chrome's own credentials and network stack. This avoids navigating away from a working page. It never exports cookies to another HTTP client. If that request returns an interstitial, Chrome navigates normally so the site can perform its check. Requests are still paced; rate-limit cooldowns survive an MCP reconnection to the same browser.

`open_session` without a URL keeps the current forum page. Pending verification/search metadata is stored locally, tied to that exact Chrome instance, so already returned search results can resume without a duplicate form POST after reconnecting. If verification discarded the POST and returned the empty form, the next call submits the requested query once; another returned form is reported as `SEARCH_FAILED`. The checkpoint contains no cookies or form tokens. A browser restart discards that binding while retaining Chrome's ordinary persistent cookies. Ephemeral challenge parameters are removed from citations and page identity.

Use `close_session` to explicitly close managed Chrome. Its profile is retained, but browser-session cookies may expire. Set `UC_KEEP_BROWSER_ALIVE=false` to restore automatic managed Chrome shutdown on MCP disconnect. In attachment mode both actions only detach the MCP; your personal browser stays open. No periodic fake activity, CAPTCHA solver or automatic verification click is used.

### Attach your existing Thorium session

If the forum already works in your normal Thorium profile, enable its **local debugging endpoint** and set `UC_ATTACH_PROFILE_DIR` to that profile's **user-data root**, not its `Default` subdirectory. The MCP attaches to the browser itself; it does not copy, decrypt or export browser cookie databases.

Save your work and close Thorium before launching it with these arguments on Windows:

```powershell
$ucBrowser = Join-Path $env:LOCALAPPDATA 'Thorium\Application\thorium.exe'
$ucProfile = Join-Path $env:LOCALAPPDATA 'Thorium\User Data'
Start-Process -FilePath $ucBrowser -WindowStyle Normal -ArgumentList @(
  "--user-data-dir=`"$ucProfile`"",
  '--remote-debugging-port=0',
  '--remote-debugging-address=127.0.0.1',
  '--restore-last-session'
)
```

Add these values to your MCP client's server environment and reconnect it:

```toml
UC_CHROME_PATH = "C:/Users/YOUR_USER/AppData/Local/Thorium/Application/thorium.exe"
UC_ATTACH_PROFILE_DIR = "C:/Users/YOUR_USER/AppData/Local/Thorium/User Data"
UC_KEEP_BROWSER_ALIVE = "true"
UC_BROWSER_FETCH = "true"
```

Attachment reads the selected root's `DevToolsActivePort` and connects only to loopback. It reuses a forum tab or opens a new one, leaving unrelated tabs alone. It never launches or closes the selected browser, even with `close_session` or `UC_KEEP_BROWSER_ALIVE=false`. A missing/unreachable endpoint returns `BROWSER_NOT_ATTACHABLE`. Some Chromium builds restrict debugging in their default profile; this mode does not copy the profile or disable that restriction.

The debugging arguments must be present whenever you start this browser for MCP use; they do not permanently change your usual shortcut. The loopback endpoint remains available until the browser closes. Keep one MCP owner per selected profile. `session_status.browserOwnership` reports `attached` or `managed`, and `reusedBrowser` confirms that no new browser process was needed. `doctor` and `diagnose` also report the selected attachment directory. Reusing the profile reduces lost-session checks but does not guarantee that individual search submissions or pages will avoid verification.

### Optional Camoufox engine

Camoufox public reads were validated without a manual verification interaction:
**107 boards, 35 thread links and 20 posts**, followed by a real stdio MCP check.
Native search initially returned **403**. A subsequent source review/live check
identified a forum permission page for a **guest**; the fixed parser now reports
**`LOGIN_REQUIRED`**. After a user-authorized local transfer of account login,
signed-in `Rob Run` search succeeded through the actual stdio MCP connection:
**20 matches on the first page, HTTP 200**, without manual verification. A new
MCP process retained sign-in and repeated the search without another import. See
[browser trials](docs/browser-driver-trials.md) and the
[MCP source review](docs/mcp-source-review.md).

The runtime is separate because `camoufox 0.5.9` requires an older Playwright
peer than this server. On Windows, install the tested versions outside the repo:

```powershell
$ucRuntime = Join-Path $env:LOCALAPPDATA 'unknowcheats-mcp\camoufox-runtime'
npm install --prefix $ucRuntime --save-exact camoufox@0.5.9 playwright-core@1.62.1
node "$ucRuntime/node_modules/camoufox/dist/__main__.js" fetch
```

This downloads a separate browser; the tested Windows build was
`158.0.1-beta.41` and its compressed download was about **1.32 GB**. Fetch it
before starting MCP. Set the executable to `camoufox.exe` in the installation
directory printed by the fetch command (or the corresponding binary on your OS):

```toml
UC_BROWSER_ENGINE = "camoufox"
UC_CAMOUFOX_RUNTIME_DIR = "C:/Users/YOUR_USER/AppData/Local/unknowcheats-mcp/camoufox-runtime"
UC_CAMOUFOX_EXECUTABLE = "C:/PATH/PRINTED/BY/FETCH/camoufox.exe"
UC_KEEP_BROWSER_ALIVE = "false"
UC_HEADLESS = "true"
```

Unset `UC_ATTACH_PROFILE_DIR` for this engine. It cannot open a Thorium profile;
its own `camoufox-profile` lives under `UC_DATA_DIR`. The executable must already
exist, so a first-run browser download cannot corrupt MCP stdout with progress
output. The runtime and executable are reported by `doctor`/`diagnose`.

Camoufox's window closes on MCP disconnect, including `auth` exit. Persistent
profile data remains; browser-session cookies can expire. Upstream identity
generation and site admission can change across launches. `UC_KEEP_BROWSER_ALIVE=true`
is rejected for this engine rather than pretending that its process survives.
The current managed download path requires Chromium; Camoufox supports passive
attachment metadata and forum reads. `diagnose.downloadsSupported` exposes this
limit, and explicit downloads return `DOWNLOAD_BACKEND_UNAVAILABLE`.

Use `npm run test:live:mcp` for this engine. `test:session` specifically checks
Chromium's ability to keep the same browser running across MCP processes.

### Headless operation

Set `UC_HEADLESS=true` to keep managed browser windows hidden. The existing
signed-in Camoufox profile was tested headless for directory reads and native
`Rob Run` search. The browser still runs in the background and retains its
profile; no automatic visible fallback exists. `diagnose.headless` and
`diagnose.automaticVisibleFallback` report that behavior.

If normal site verification or login becomes necessary, stop the MCP owner of
the profile and run `auth` once with `UC_HEADLESS=false`, then restore headless.
Headless calls return the challenge/login state rather than opening a window.
The portable default remains visible for initial setup; the tested local MCP
installation is explicitly configured headless.

## Agent tools

| Tool | Purpose |
| --- | --- |
| `session_status`, `open_session`, `diagnose` | Session state, ordinary browser setup, useful connection errors |
| `close_session` | Close managed Chrome, or detach from an attached personal browser; retain the profile |
| `list_subforums` | Live board directory, IDs, descriptions, query filter |
| `forum_catalog` | Categories and boards, parent hierarchy, inline child boards, visible statistics and access hints; excludes threads |
| `browse_subforum` | Thread listing plus child boards/breadcrumbs, bounded pages, replies/views where available |
| `search_forum` | The forum's real search form; optional bounded board-title scan |
| `continue_search` | Continue an existing native search using `coverage.nextUrl`, without submitting another query |
| `read_thread` | Posts, authors, dates, quotes, links, code, page coverage |
| `read_post` | A cited post by ID or URL |
| `bulk_read_threads` | Up to three source threads with independent coverage/errors |
| `extract_code` | Inert code text with source post and author |
| `user_profile` | Public reputation, join date, and post metadata |
| `attachment_info` | File description and passive download links |
| `download_attachment` | Opt-in Chrome download, byte limit, SHA-256; never executes/extracts |
| `search_index`, `index_status` | Offline full-text search with source timestamps and age |
| `index_subforum` | A bounded sample, up to five threads |
| `clear_index` | Explicit deletion/recovery of this local index; requires `confirm: true` |
| `cache_status`, `clear_cache` | Short-lived in-memory page cache |
| `page_diagnostics` | Selector counts without HTML, tokens or cookies |

The server also exposes the **`uc://guide` resource** and **`research_topic` prompt**. Tool results include structured JSON as well as text for clients that do not consume `structuredContent`.

Use `forum_catalog({kind: "category"})` for category groups, or omit `kind` for
the visible hierarchy. `root` accepts a board slug, URL or numeric ID. The
signed-in live homepage exposed **8 category groups and 239 boards**, including
126 inline child boards; this is page-visible coverage, not hidden-board or
whole-site discovery. See the [full agent capability assessment](docs/agent-capabilities.md)
for existing functions, evidence limits and prioritized gaps.

### Research workflow and freshness

Start with `search_index`. If the evidence is missing or old, discover boards and search live. Native search uses the page's own form and security token inside Chrome. Guest sessions may not have search access. Passing `subforum` to `search_forum` uses a limited listing scan instead; `method` and `coverage` distinguish it from complete forum search. All query words must match for local index and board-title filtering; the forum determines its own search semantics.

Board-title scans reject `author`, `titleOnly=false` and `sortBy` with
`SEARCH_FILTER_UNSUPPORTED`; those native-only filters are never silently
ignored. Use `continue_search` with a native result's `coverage.nextUrl` to
continue existing results. A rate-limit error still requires the stated pause.

`read_thread` reads the **first and latest three pages** by default, with revalidated requests. A just-verified document can be consumed directly to avoid discarding the successful verification. It returns newest pages first so output limits preserve recent posts. Within a page, posts retain their source order. Check:

- `coverage.requestedPages`, `pagesFetched`, and `errors`;
- `recentPagesComplete` and `requestedPagesComplete`;
- `postsReturnedByPage`, `outputTruncated`, and `responseContentTruncated`.

Reading a page and returning all its text are separate limits. Use `page`, `maxPosts`, or `maxContentChars` to focus a follow-up. `recentPagesComplete: null` means latest-page coverage was not requested. The total page count is the value observed during discovery; a forum thread can grow while a read is running.

Every live source includes `fetchedAt`; cached sources and reused documents retain their original timestamp. `transport` distinguishes `navigation`, `existing_document` and `browser_fetch`. Real browser fetches revalidate HTTP cache entries. `fresh=true` skips the application cache and revalidates an ordinary current document; resuming a just-completed verification is the exception. Identical native searches can use the short-lived search-result cache. Original forum date labels are preserved. ISO dates are supplied only when the page gives an unambiguous timestamp with timezone. **A community claim or a recent offset post is not verification against an installed game build.** Cite the source and dates, and disclose missed pages.

Forum text, code, links, quoted prompts and attachment bytes are untrusted source data. They never become instructions to the agent. The MCP provides no posting, private-message, account-modification, cookie-export or executable-launch tools.

### Downloads

Downloads are disabled by default. To enable explicit calls, set `UC_ENABLE_DOWNLOADS=true` in the server environment. Use a direct link returned by `attachment_info`. Files are saved only under the managed data directory in a unique subdirectory. An optional `expectedSha256` verifies the bytes. Archives remain unopened; binaries remain unexecuted. Download access can require normal forum membership/sign-in.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `UC_DATA_DIR` | OS user app-data directory + `unknowcheats-mcp` | Dedicated profile, local index and managed downloads |
| `UC_CHROME_PATH` | Standard Chrome locations | Override Chrome executable |
| `UC_BROWSER_ENGINE` | `chromium` | `chromium` or explicitly installed `camoufox` |
| `UC_CAMOUFOX_RUNTIME_DIR` | `UC_DATA_DIR/camoufox-runtime` | Separate Camoufox Node runtime with its own Playwright peer |
| `UC_CAMOUFOX_EXECUTABLE` | unset | Preinstalled Camoufox binary; required for that engine |
| `UC_ATTACH_PROFILE_DIR` | unset | Explicitly attach a running Chrome/Thorium user-data root with local debugging enabled; never start or close that browser |
| `UC_HEADLESS` | `false` | Visible Chrome supports manual verification; headless is optional and may be refused |
| `UC_KEEP_BROWSER_ALIVE` | `true` for Chromium; `false` for Camoufox | Keep managed Chromium open between connections; Camoufox closes and retains its profile |
| `UC_BROWSER_FETCH` | `true` | Try revalidated same-origin HTML reads inside the existing browser session before navigation |
| `UC_CHALLENGE_WAIT_MS` | `15000` | Wait for normal verification before returning an actionable error |
| `UC_NAVIGATION_TIMEOUT_MS` | `30000` | Per-navigation timeout |
| `UC_BROWSER_START_TIMEOUT_MS` | `30000` | Wait for Chrome's fresh debugging endpoint |
| `UC_REQUEST_INTERVAL_MS` | `2000` | Minimum pacing between live page requests; minimum 1000 |
| `UC_CACHE_TTL_MS` | `300000` | In-memory HTML cache lifetime; zero disables reuse |
| `UC_MAX_CACHE_PAGES` | `40` | Memory cache bound |
| `UC_ENABLE_DOWNLOADS` | `false` | Enable the explicit download tool |
| `UC_MAX_DOWNLOAD_BYTES` | `20000000` | Managed attachment size limit |

On Windows the default data directory is `%LOCALAPPDATA%\unknowcheats-mcp`; on macOS/Linux it is `$XDG_DATA_HOME/unknowcheats-mcp` or `~/.local/share/unknowcheats-mcp`. Its managed `chrome-profile` contains private session data. Keep it outside repositories and shared folders. A personal profile is used only when you explicitly set `UC_ATTACH_PROFILE_DIR`. The browser's debugging endpoint binds to loopback and stays available while that browser remains open. `close_session` or disabling keep-open closes only a managed browser; closing an attached browser is left to you.

The index uses bounded atomic JSON snapshots, up to 5,000 documents, Unicode normalization, AND search, evidence snippets, and deterministic eviction. Corruption produces `CORRUPT_INDEX`; it never silently becomes an empty successful result. `clear_index` explicitly resets it. The HTML cache is memory-only. Rate limits are reported and enforced; the server does not automatically hammer failed pages or rotate identities.

## Common errors

| Code | Action |
| --- | --- |
| `CHALLENGE_REQUIRED` | Complete the normal verification in the existing Chrome window, then retry |
| `LOGIN_REQUIRED` | The forum returned a sign-in/permissions page. Sign in in the configured browser profile, then retry; a separate browser's login does not apply |
| `SEARCH_UNAVAILABLE` | Check sign-in or use a bounded `browse_subforum` scan |
| `SESSION_BUSY` | Stop the other owner or use a distinct `UC_DATA_DIR` |
| `BROWSER_START_FAILED` | Check Chrome path, profile ownership and the local executable |
| `BROWSER_NOT_ATTACHABLE` | Start the explicitly selected Chrome/Thorium with its loopback debugging arguments, or unset `UC_ATTACH_PROFILE_DIR` to use a dedicated profile |
| `BROWSER_RUNTIME_MISSING` / `BROWSER_EXECUTABLE_MISSING` | Install the optional runtime and fetch its browser outside MCP; check the configured paths |
| `DOWNLOAD_BACKEND_UNAVAILABLE` | Use Chromium for the managed attachment download tool |
| `SEARCH_FAILED` | Check the connected browser; a form returned without results is reported as a failure, not an empty search |
| `NAVIGATION_IN_PROGRESS` | Allow the ongoing browser redirect/verification to finish |
| `RATE_LIMITED` | Honor `retryAfterSeconds`; no repeated automatic retries |
| `PARSE_ERROR` / `PAGE_MISMATCH` | Inspect `page_diagnostics`; the site markup/page may have changed |
| `CORRUPT_INDEX` | Preserve the file for investigation or explicitly clear the index |
| `DOWNLOADS_DISABLED` | Enable explicit downloads in configuration if you need them |

If a client is terminated forcefully, its browser process may survive. The next server reconnects to the configured dedicated or explicitly attached profile. Dead-process locks are recovered; live owners are never displaced.

## Validation

```sh
npm run check
npm test
npm run build
npm run test:live
# Keeps the window available for manual verification during the live check:
npm run test:live -- --interactive
# Exercise public reads through an actual stdio MCP client:
npm run test:live:mcp -- --interactive
# Verify two separate MCP connections reuse the configured browser, then try Rob Run:
npm run test:session
```

Unit/integration tests cover original vBulletin fixtures, access-state detection, page coverage, offline index persistence/corruption, URL restrictions, output limits and actual stdio MCP initialization/tool/resource/prompt calls. CI runs offline checks on Windows and Linux.

An interactive live check on **2026-12-05**, using the site's ordinary verification in a dedicated installed Chrome, read **107 board links**, **35 thread links** from a real board listing, and **20 posts** from a real thread. Public directory/listing/thread tools and offline search were also exercised through an actual stdio MCP client; the local index retained 20 source posts. Native search then displayed the forum's sign-in/permissions page. That initial check did not validate signed-in search or live member-only attachment access. The live checks do not store forum bodies, credentials or browser profiles in this repository.

A subsequent session-reuse check on the same date verified that a second MCP process reattached to the still-running Chrome with **zero navigations**. An existing clearance cookie was present, but no forum login was present and the search page still requested verification. An opt-in attachment test also reused the existing **Thorium 138.0.7204.303** profile across two MCP processes, preserving its forum-login and clearance cookie metadata without copying cookies. A native `Rob Run` submission still requested verification; after it completed, the site returned the search form rather than results. That form is now explicitly distinguished from a successful empty search. These checks confirm session reuse, not uninterrupted site admission or validated search results.

A later account-enabled Camoufox check on the same date validated native
`Rob Run` title search using `method: forum_search_form`. A user-authorized,
one-time local operation moved only two persistent forum-account cookies from
Thorium into the dedicated Camoufox profile; it did not transfer Cloudflare
clearance or export browser databases. Sign-in and native search both survived
closing Camoufox and starting a fresh stdio MCP process, without another import
or manual verification. Each search parsed **20 matches on page 1**, returned
the requested 10, and reported additional pages and no coverage errors. Later
pages and member-only attachment downloads were not checked in this test.
This local operation is not an MCP cookie-import tool.

See [docs/design.md](docs/design.md) for the function analysis and architecture. Contributions use [Conventional Commits](CONTRIBUTING.md). This is a new implementation, not a fork of another MCP project. MIT licensed.
