# UnknownCheats audit repairs - 6 December 2026

This implements every UnknownCheats portion of the second research-reliability audit
(F06-F12 and the browser side of F14). The original audit and its original ledgers
remain unchanged. These are wrapper reliability repairs, not certification of every
future response or authenticated/admitted browser state.

| Finding | Repair and regression |
| --- | --- |
| F06 | Verify requested/resolved/canonical numeric thread identity before merging/indexing first or later pages. Wrong-thread page-two results remain explicit missing-page/source errors and are never indexed under the requested thread. Exact post selectors retain their global ID check; whole-thread URLs passed to read_post also retain the requested thread identity. Renamed slugs with the same numeric ID remain valid. |
| F07 | Validate board/profile/file routes and expected markup. A board needs thread records, child-board directory records or an explicit empty thread-list marker. A profile requires a native/explicit profile container. A native file detail table needs File Name, Description and actual metadata labels. Generic/plausibly labeled ordinary HTML does not become a complete domain result. |
| F08 | Profile fields come only from verified profile sections; the display name excludes online/offline/status decorations. File fields come from native file detail tables/description containers; unrelated login labels and top-download rows are excluded. Actual native file description text is recovered as passive text. |
| F09 | Each post reports available/returned/omitted code, quote and link counts, plus quote-length cuts. Every omission affects aggregate output coverage. `extract_code.blocksAvailable` is counted before its return cap and before the ordinary per-post 12-block cap; `blockOffset`/`nextBlockOffset` recover later blocks with the same source/page/post scope. |
| F10 | Shared boundary-aware UTF-16 slicing covers post/code/quote/description text, global response budgets, retained index text, excerpt start/end and attachment filenames. Limits may return one fewer UTF-16 code unit to retain an intact scalar. |
| F11 | Saved native search URLs in solver-only mode return `BROWSER_REQUIRED` before any helper request. Native results remain bound to their member browser in auto mode. |
| F12 | Reject duplicate identity/query keys, invalid numeric identities, contradictory thread coordinates and invalid/conflicting explicit post anchors before normalization/network reads. Whole-thread URLs without an explicit post selector retain bounded whole-page support. |
| F14 | Physical queued-plus-active browser admission defaults/caps at 32. Absolute deadlines include queue wait/start/navigation/body/checkpoint. SDK request cancellation reaches the matching browser operation. Cancelled queued work is physically removed; interrupted active work is quarantined until drained to prevent overlapping page mutations. All normal failures release slots, and shutdown handles a delayed Camoufox launch without orphaning its late context. |

## Verification

- `npm test`: **121 passing**, zero failed/skipped; **19 added** over the 102-test baseline.
- `npm run check` and `npm run build`: passed.
- `npm run test:audit`: **10 compiled MCP dispatch checks**, including discovery,
  malformed exact targets, false board results, clean profile names, cross-thread
  attribution rejection, Unicode at the public 200-unit boundary, all 15 code
  blocks across continuation, and actual SDK cancellation reaching the browser queue.
- `npm pack --dry-run`: passed. Production dependency audit: **zero vulnerabilities**.
- Local gated promises, not public load, verify admission, pending cleanup,
  absolute deadlines, active quarantine, recovery and shutdown/startup races.
- `tests/audit-unicode.test.ts` inspects actual decoded output strings; JSON
  serialization alone is deliberately not the acceptance check.

Retained compiled fixture evidence:
[`audit-evidence/2026-12-06-repair-dispatch.json`](audit-evidence/2026-12-06-repair-dispatch.json).
Runner: `scripts/audit-regressions.mjs`; its source is compiled before invocation.
These are authored local fixtures through the actual registered MCP handlers,
not live upstream successes and not a replacement for the existing stdio smoke.

Retained live public metadata evidence:
[`audit-evidence/2026-12-06-repair-live-metadata.json`](audit-evidence/2026-12-06-repair-live-metadata.json).
An isolated managed Camoufox profile read user 398315 as **DrWhat**, with the
actual member post count, and file 60244 as **Pavlov**, with only its real
Author/Date/Forum URL/SHA256 fields and a nonempty description. The homepage was
rejected as a profile before network access. No binary was downloaded, no sign-in
performed and no account mutated. The test-owned browser was closed. Repeat with
`npx tsx scripts/audit-live-metadata.ts` after explicitly configuring an installed
browser/runtime; it never installs a runtime or attaches a personal profile.

## Preserved source constraints

A recognized public HTML page does not prove member sign-in. Native/member search
and saved native results still require the normal admitted browser session.
No helper success for UnknownCheats is claimed by these metadata checks. Site
challenges/rate limits and unsupported/private content remain explicit errors.
Separate extraction continuation reads can observe source changes; check source
URLs, original dates and fetchedAt. A fetched page can be complete while its
returned content is explicitly shortened. None of these checks certifies 99%
future correctness or every OS/browser/concurrency schedule.
