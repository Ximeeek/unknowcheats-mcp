# Unattended public HTML

This optional transport adds the same local FlareSolverr-compatible recovery used
by `underc0de-mcp`, adapted to UnknownCheats URL validation, native parsers,
page snapshots and member-browser behavior. It does not mean the existing
browser path always fails: earlier signed-in Chromium/Camoufox trials remain
valid dated observations. A currently challenged public read can use a separate
temporary guest browser without a manual verification step.

## Start or reuse the helper

The helper already deployed for Underc0de can serve this MCP too. Reuse the one
loopback service; do not start a second helper on the same port.

For a new Docker deployment:

```sh
docker compose -f compose.html-solver.yaml up -d
```

On Windows without Docker:

```powershell
powershell -NoProfile -File scripts/start-html-solver.ps1
```

The Windows script reuses an already-ready v3.5.2 helper. Otherwise it downloads
the pinned official release into the current user's app-data directory, checks
its SHA-256, starts it headlessly on `127.0.0.1:8191` and checks readiness. It
does not alter global MCP settings. The independently running Windows process
must be relaunched after reboot or exit. Docker has a restart policy. Both
deployments bind only to loopback on the host; public helper URLs are rejected.

## Configure MCP

Set these values in the MCP process environment and restart the connection:

```json
{
  "UC_TRANSPORT": "solver",
  "UC_HTML_SOLVER_URL": "http://127.0.0.1:8191",
  "UC_HTML_SOLVER_TIMEOUT_MS": "60000"
}
```

See [the complete example](../mcp.solver.example.json). `.env` files are not loaded
automatically. Allow the helper deadline plus at least ten seconds in the MCP
client's tool timeout. Solver-only reads do not need an installed Chrome,
Camoufox runtime, personal profile, `open_session` or `auth`. Call `forum_catalog`,
`list_subforums`, `browse_subforum` or `read_thread` directly.

`UC_TRANSPORT=auto` is the compatibility default: use the normal browser first,
then recover a public read's `CHALLENGE_REQUIRED` through the helper if configured.
Without a helper URL, browser behavior stays unchanged. `browser` explicitly
disables recovery. `LOGIN_REQUIRED`, rate limits and unrelated navigation errors
never trigger a guest fallback.

Native/member search and managed downloads require the normal browser. Existing
native `searchid` continuations also stay there under `auto`; a guest helper
cannot inherit a signed-in search. Solver-only stateful operations return
`BROWSER_REQUIRED`. `search_forum` with `subforum` continues to provide its bounded
title scan through public page reads, with the same limited coverage as before.

## Bounds and provenance

Only validated forum page reads reach the helper, using `request.get`. Native
submission actions and raw download routes are rejected. Each request uses a
temporary helper-owned browser. Cookie values, browser state and raw driver
errors are neither imported nor returned by MCP. Public source URLs omit
ephemeral session/challenge parameters.

Reads are serialized and paced, with at most 32 pending helper requests. The
default decoded HTML limit is 4 MiB; JSON envelope bytes have a separate bound.
The configured solve deadline plus five seconds also bounds an unresponsive
HTTP/streaming helper. HTML caching is memory-only, uses the existing page-count
limit and a 32 MiB serialized budget, and preserves original retrieval time.
`fresh` bypasses it. Failed solves and challenge/login pages are not cached as
forum evidence. Normal parsed public evidence may still enter the existing
local search index, under its established bounds.

Successful public metadata reports `transport: "solver_html"` and
`httpStatus: null`. FlareSolverr's Selenium backend hardcodes a synthetic 200;
that is not an observed forum HTTP status. `session_status.htmlSolver` exposes
configuration, request/queue/cache counts and fallback state. Its outer state
still describes the separate normal browser. Actual readiness requires parsed
forum records, not helper configuration or a successful MCP handshake.

## Validation

Run the explicit real-child-process acceptance without manual interaction:

```powershell
$env:UC_HTML_SOLVER_URL = 'http://127.0.0.1:8191'
$env:UC_SOLVER_LIVE_REPORT = 'docs/solver-validation.json'
npm run test:live:solver
```

The script uses an isolated temporary index/data directory, records only counts
and provenance, and verifies that the normal browser remains unstarted. The
[metadata-only report](solver-validation.json) records the actual outcome.
Offline regressions cover routing, preserved member continuations, cookie/error
sanitization, limits, cache behavior and helper shutdown. These guest checks do
not claim signed-in search or private-board access.

On **2026-12-06**, the real stdio acceptance passed **11 checks** without manual
interaction: 23-tool discovery, native directory parsing (8 categories and 231
guest-visible boards), a live listing, an attributable thread page, exact post
selection, inert code extraction, a bounded title scan, the explicit member
search boundary, an unstarted normal browser and clean protocol diagnostics.
The run made five helper requests; cached parsed-page reuse is distinct from
another network read. These counts describe the observed guest page, not hidden
or signed-in forum coverage. All **102 offline tests**, type checking, build and
the production dependency audit pass. Package checks include the solver module,
MCP example and both deployment helpers, excluding profiles, cookies and archives.

Live guest checks also exposed the legacy `showpost.php?p=...` route redirecting
to the directory. Exact post reads now use `showthread.php?p=...` to resolve the
containing page and still require the originally requested post ID. A missing
ID remains `POST_NOT_FOUND`; the first post is never substituted.

Primary helper references: [v3.5.2 release](https://github.com/FlareSolverr/FlareSolverr/releases/tag/v3.5.2),
[pinned API documentation](https://github.com/FlareSolverr/FlareSolverr/blob/v3.5.2/README.md)
and [temporary-driver cleanup/status implementation](https://github.com/FlareSolverr/FlareSolverr/blob/v3.5.2/src/flaresolverr_service.py).
