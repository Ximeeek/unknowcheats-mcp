# UnknownCheats MCP and challenge-library review

This review belongs to the independent, unofficial `unknowcheats-mcp` project.
It is not published, maintained or endorsed by UnknownCheats. Refer to the
[README](../README.md#project-status-and-documentation) for the current server
and documentation map; the external projects below are research references.

Reviewed **2026-12-05**. Repository claims, inspected source, and local live
results are separate evidence. No third-party MCP or solver was executed, no
verification widget was automated, and no source project was forked or copied
into this implementation.

## Requested listings

| Listing | Available evidence | Finding |
| --- | --- | --- |
| [LobeHub: 33jrdd/uc-mcp](https://lobehub.com/mcp/33jrdd-uc-mcp) | Preserved description/README; the listing says **Unvalidated**. Its [GitHub source](https://github.com/33jrdd/uc-mcp) and GitHub API returned 404. | Describes `puppeteer-real-browser`, automatic Turnstile handling and `cookies.json`. The inaccessible source could not be checked against those claims. |
| [PulseMCP: amaralkaff](https://www.pulsemcp.com/servers/amaralkaff-unknowncheats) | Catalogue entry claiming six tools and Cloudflare bypass. Its [GitHub source](https://github.com/amaralkaff/mcp-unknowncheat) and GitHub API returned 404. | This entry is discovery evidence; a description and visitor/star counts do not establish working forum access. |

A 404 does not distinguish deletion, a private repository or a moved project.
The available `amangly/mcp-unknowncheat` has a matching topic and related name;
this review does not assume it is the same repository as the missing sources.

## Accessible implementations

- **[amangly/mcp-unknowncheat](https://github.com/amangly/mcp-unknowncheat/blob/d9db7a6fefe78d7f490c85582135954348ed6973/src/browser.ts#L103)**
  launches `puppeteer-real-browser` with `turnstile: true`, a persistent Chrome
  profile and a local debugging port. It also saves cookies separately. Its
  [challenge wait](https://github.com/amangly/mcp-unknowncheat/blob/d9db7a6fefe78d7f490c85582135954348ed6973/src/browser.ts#L157)
  still explicitly asks for manual verification and reports failure if the
  challenge remains. Its [search fallback](https://github.com/amangly/mcp-unknowncheat/blob/d9db7a6fefe78d7f490c85582135954348ed6973/src/search-fallback.ts#L49)
  scans up to three board listings; that is bounded title discovery rather than
  successful native forum search.
- **[BunsDev/unknowncheats-mcp](https://github.com/BunsDev/unknowncheats-mcp/blob/445adc45913eb2d5172b2b139aeb5031e2742a6d/src/cloudflare.rs#L25)**
  delegates to `antibot-rs` with the Byparr provider, automatic provider startup
  and provider session caching. It passes existing cookies to that provider
  and receives HTML/cookies back. This is another browser/solver service and
  additional runtime requirements, not evidence that a forum account is no
  longer needed. Its implementation was inspected but not run locally.
- **[0111-0222/uc-mcp](https://github.com/0111-0222/uc-mcp/blob/8594cfa61154d3c6e79a3249cace2d2f0e479339/uc_http.py#L255)**
  separates Cloudflare block markers, guest session markers and authenticated
  forum state. It uses `curl_cffi`, a persistent request/cache store, and saved
  or browser-derived login cookies. Its browser-cookie extraction and HTTP
  cookie replay are not used here: this server keeps forum requests in the
  browser. The useful finding is that a permission/error page may lack a logout
  link while still identifying the current forum session as a guest or member.

## What the GitHub Turnstile topic contains

The first topic page contained 20 entries when inspected. Three representative
topic projects and the browser library used by the MCP listings were reviewed;
this was not an execution test of every topic repository.

| Source | Mechanism shown in code | Limit relevant to this MCP |
| --- | --- | --- |
| [puppeteer-real-browser](https://github.com/ZFC-Digital/puppeteer-real-browser/blob/510939f606df79e70688cc112e74b93eb1420a2d/lib/esm/module/pageController.mjs#L29) | `turnstile: true` starts a polling loop; the [widget helper clicks coordinates](https://github.com/ZFC-Digital/puppeteer-real-browser/blob/510939f606df79e70688cc112e74b93eb1420a2d/lib/esm/module/turnstile.mjs#L40). | Automatic interaction with an existing verification, rather than elimination of verification. Its [tests](https://github.com/ZFC-Digital/puppeteer-real-browser/blob/510939f606df79e70688cc112e74b93eb1420a2d/test/esm/test.js#L52) use demo sites, not native UnknownCheats search. |
| [Theyka/Turnstile-Solver](https://github.com/Theyka/Turnstile-Solver/blob/a1fca97759defd2d6438ee05c3b09b887b8081e4/sync_solver.py#L108) | Replaces a requested document with its own widget HTML and reads a response token. | A widget token does not establish a signed-in forum session or a completed forum search. |
| [EzSolver](https://github.com/ismoiloffS/EzSolver/blob/5eefb0043825389d7b93664295803da95328a79b/solver.py#L103) | Keeps a browser running, replaces DOM content and automates widget clicks. | Persistent processes are useful for session continuity, but replacement DOM/token extraction is a different operation from reading the real forum. Its README also says a token does not guarantee server acceptance. |
| [cloudflare-turnstile-reversed](https://github.com/CircuitSavage/cloudflare-turnstile-reversed/blob/e517fc489d9457e8cb5df3028ddd727de0964a5b/README.md#L43) | Challenge research and parameter capture; the optional solve path calls an external API with a key. | Not a demonstrated self-contained free native-search solution. |

The inspected third-party sources provide no verified native `Rob Run` search
result on UnknownCheats. This server's separate signed-in validation is recorded
below. The topic label itself is not a compatibility or success test.

Cloudflare documents [two different artifacts](https://developers.cloudflare.com/cloudflare-challenges/concepts/clearance/):
a browser/device-bound clearance cookie and a Turnstile response token. A
[response token expires after 300 seconds and is intended for single use](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/).
It cannot be treated as a permanent replacement for browser clearance or forum
authentication. Cloudflare also documents
[`cf-mitigated: challenge`](https://developers.cloudflare.com/cloudflare-challenges/challenge-types/challenge-pages/detect-response/)
as a reliable response signal for Challenge Pages. A background detection script
or `server: cloudflare` alone does not identify an active challenge.

## Local finding and resulting fix

The existing Camoufox profile was tested without exporting its cookies or
printing session tokens. Its public directory returned 200 and 107 parsed board
links. Its `search.php` response returned 403 but contained a normal forum
permission notice and a **guest** session marker. No active verification widget
or `cf-mitigated: challenge` response signal was observed in that request.

The parser's broad `td[id^="f"]` check could treat navigation cells as forum
records, hiding the permission notice and producing `PAGE_UNAVAILABLE`. A
regression fixture covers `forumjump`; the exact offending live cell ID was not
recorded. The check now requires actual numeric forum/post/thread IDs. The
live stdio MCP check subsequently returned **`LOGIN_REQUIRED`** for `Rob Run`,
while directory/listing/thread reads and offline search still passed without
manual verification.

Session diagnostics now distinguish `signed_in`, `guest` and `unknown` using
page evidence, returning no token values. Challenge response evidence is
preserved through ordinary navigation and browser fetch reads. The MCP can
therefore direct the agent to the actual next step: sign in once in the
**Camoufox profile used by the server**, then retry member search. Being signed
in in Thorium does not sign in the separate Firefox profile.

This identified the blocker in that guest test. A later
[signed-in Camoufox check](browser-driver-trials.md#signed-in-camoufox-follow-up)
validated native `Rob Run` search with 20 parsed matches on the first page,
including after a new stdio MCP process started. The account owner explicitly
authorized a local transfer of two persistent login cookies from Thorium;
Cloudflare clearance was not transferred. No manual verification interaction
was needed in those two search checks. This is evidence for that account and
profile, not a guarantee against future site checks or a result produced by the
third-party projects reviewed above.

## Current implementation after the review

The maintained interface now has 23 tools, including `forum_catalog` and
`continue_search`, and 86 automated tests. The
[headless follow-up](browser-driver-trials.md#headless-catalogue-and-search)
validated 8 category groups, 239 boards, and the first two native `Rob Run`
result pages. A rate-limited continuation succeeded after its 60-second pause.
No manual verification interaction or automatic visible fallback was used in
that check. The [capability assessment](agent-capabilities.md) distinguishes
implemented navigation from proposed extensions.

These later local results do not validate the unavailable third-party
repositories, establish official support from the forum, or guarantee that a
future request will avoid a site check. Persistent forum login and Cloudflare
clearance remain separate evidence.
