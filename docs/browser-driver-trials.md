# Alternative browser trials

This is a validation record for the independent, unofficial `unknowcheats-mcp`
project, not a report issued or endorsed by UnknownCheats. Documentation reviewed
**2026-12-05**. Setup and supported tools are in the [README](../README.md).

These are bounded live observations from **2026-12-05**, not a guarantee of
Cloudflare admission or a benchmark of browser detection. The probes ran on the
local Windows desktop with no proxy configured by the probe, no user-agent
override and no automated verification interaction. No cookies, credentials or
forum HTML were saved in this repository.

## Latest validated state

The current server exposes **23 tools**. Its signed-in Camoufox profile was
tested headless for a directory containing **8 categories and 239 boards** and
for native `Rob Run` result pages 1 and 2, each with **20 matches and HTTP 200**.
Continuation succeeded after honoring a 60-second rate-limit response. The
earlier guest/visible trials below are retained as dated observations, not the
current member-search outcome. The offline suite contains **86 tests**; CI
covers Windows/Linux and Node.js 22/24.

## Patchright

`patchright-core` **1.64.3** was installed separately from the MCP dependencies
and connected over loopback CDP to the running, visible **Thorium
138.0.7204.303**. It used the existing profile's browser-owned session rather
than importing cookies. A new test tab opened:

`https://www.unknowncheats.me/forum/search.php`

After DOM content loaded and a bounded **15-second** wait for normal site
verification, the document remained **HTTP 403**, titled **Just a moment...**.
The advanced search form was absent, so the probe did not submit `Rob Run` and
did not obtain search results. The test tab closed and the CDP client detached;
the personal browser remained running.

This establishes that substituting this driver did not admit this request in
that existing session. It does not identify whether browser state, network
reputation, site policy or another input caused the challenge, or establish how
Patchright behaves with every browser/profile combination.

## Camoufox

`camoufox` **0.5.9**, its **playwright-core 1.62.1** peer, and browser build
**158.0.1-beta.41** were installed separately. The visible browser used a fresh
persistent Firefox test profile, without importing the Thorium account or
cookies. Parsed records established successful public reads without a manual
verification interaction:

| Page | HTTP status | Parsed records |
| --- | --- | --- |
| Forum index | 200 | 107 boards |
| `other-fps-games/` | 200 | 35 thread links |
| `other-fps-games/178856-dead-daylight.html` | 200 | 20 posts |
| `search.php` | 403 | No advanced search form |

A subsequent check of the earlier server through a real **stdio MCP client** discovered 21 declared
tools and exercised directory/listing/thread reads and offline search. The bounded thread
response returned two posts from a page containing 20 and reported complete
requested-page coverage. Native `Rob Run` search returned `PAGE_UNAVAILABLE`
with status 403; no native search results were obtained. This generic denial
does not identify its cause or prove that a signed-in session would be admitted.

A follow-up [MCP source review and live check](mcp-source-review.md) identified
the 403 as a forum permission response for a guest, rather than an observed
interactive challenge. A broad cell-ID check had hidden that notice from access
detection; a `forumjump` regression fixture now covers that failure. After the
parser fix, the live MCP call reports
`LOGIN_REQUIRED`; public reads still pass. This superseded the earlier generic
classification; that guest check did not test signed-in native search.

The Camoufox and Patchright profiles were different. These observations do not
isolate one causal difference between the drivers or compare their general
success rates.

## Signed-in Camoufox follow-up

On **2026-12-05**, the account owner requested a local transfer from Thorium to
Camoufox. Two persistent forum-account cookies were transferred in memory into
the dedicated Firefox context. Cloudflare clearance was not transferred, no
cookie database was copied, and no cookie values were logged or committed.
Camoufox then reported `signed_in` from the forum's page session marker.

Native title search for **`Rob Run`**, sorted by latest post, returned HTTP 200
with **20 parsed matches on page 1**, 10 returned results, no coverage errors
and more pages available. It used `method: forum_search_form`. After closing
that context, a fresh **stdio MCP process** retained the account login and
repeated the same successful search without reimporting cookies. Neither test
required a manual verification interaction. Only the first result page was
requested; this establishes the tested signed-in search and profile persistence.

## Headless catalogue and search

A later **headless** stdio MCP check retained the signed-in Camoufox account.
The hierarchical directory exposed 8 categories and 239 boards, including 126
inline children omitted by the earlier primary-row listing. Native `Rob Run`
search and continuation to page 2 each returned HTTP 200 and 20 parsed matches.
The first continuation was rate-limited; the same existing-result read succeeded
after the requested 60-second pause. No manual verification or automatic visible
fallback occurred. The local MCP configuration now sets `UC_HEADLESS=true`.

The repeatable check, with the configured browser environment applied to its
process, is:

```sh
npm run test:live:catalog -- --require-headless --require-login --wait-rate-limit
```

The server's portable default remains visible for
setup; attaching a running personal Chromium browser preserves its own mode.
Recovery from a later headless challenge uses visible `auth` with the same
profile/settings, followed by a headless reconnect. No visible fallback starts
automatically.

## Integration constraints

Patchright supports Chromium; its API similarity does not promise admission to
a specific site. Its upstream documentation also describes behavioral
differences and incomplete Playwright test compatibility.

Camoufox uses Firefox and cannot reuse a Thorium user-data directory as its
Firefox profile. The published Node package **camoufox 0.5.9** declares a
`playwright-core <1.63` peer dependency; this MCP currently resolves
**playwright-core 1.65.2**. Testing it requires an isolated dependency tree and a
separate browser profile. The MCP's current Chromium CDP attachment and download
paths require an adapter rather than only changing an import. The optional
adapter now uses a dedicated persistent Firefox context, closes it on MCP
disconnect, and exposes its download limitation explicitly. It requires a
preinstalled executable so browser download progress stays outside MCP stdio.

Claims that headless mode always triggers verification, or that a particular
driver is universally undetectable, cannot be established from these probes.
Persistent profiles preserve session state; they do not control a site's
decision to present another check.

## Upstream references

- [Patchright driver documentation](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright)
- [Patchright Node package](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs)
- [Camoufox browser](https://github.com/daijro/camoufox)
- [Camoufox TypeScript launcher documentation](https://github.com/CamouBrowser/camoucore/blob/main/typescript/camoufox/docs/README.md)

Upstream descriptions are the projects' claims. The live results above are the
observations made by this project on the stated date.
