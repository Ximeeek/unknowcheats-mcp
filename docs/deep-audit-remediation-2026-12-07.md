# Deep audit repairs — 7 December 2026

All UnknownCheats findings in `MCP-UNKNOWNCHEATS-REDDIT-DEEP-AUDIT-2026-12-06.md`
are repaired. The original report remains dated baseline evidence.

| Finding | Result |
| --- | --- |
| D03 | MCP cancellation reaches the matching HTML-helper operation. Pre-cancelled work does not fetch, queued cancellation removes its entry, and cancelled late responses never populate the cache. Independent callers remain isolated. |
| D04 | One absolute deadline starts at queue admission and covers waiting, pacing, fetch and body reads. The existing helper allowance plus 5,000 ms transport grace defines the total. Shutdown aborts waiting and active local I/O. The 32-operation admission cap remains enforced. |
| D06 | Catalog reads verify requested/resolved/canonical/current-selector identity. A generic HTTP 200 notice fails parsing; a real leaf board can return a verified empty child directory. Numeric canonical redirects require independent identity evidence. |
| D08 | Listing, native-search and saved-search output exposes returned, omitted and remaining counts, an output truncation marker and bounded continuation. The continuation binds the ordered deduplicated results and source-page state by fingerprint. Changed snapshots fail explicitly. Native continuation reuses the saved search. |
| D09 | Attachment descriptions disclose original and returned lengths and recoverable Unicode-safe windows. Aggregate response cuts update the field's actual returned length and next recovery offset. |
| D11 | All per-download acquisition runs inside conditional cleanup. Every acquired CDP session detaches on setup failure, unsuccessful directories are removed, and successful payload files remain intact. |
| D12 | Rewritten numeric IDs, including encoded digits and member routes, require positive safe integers before reads or numeric identity comparisons. |

See [content and continuation details](deep-audit-content-repairs-2026-12-06.md)
for exact `coverage.continuation` and `descriptionOffset` usage.

## Verification

- `npm test`: 146 passing tests, zero failures/skips, including 25 added since
  the audited 121-test revision.
- `npm run check` and `npm run build`: pass.
- Existing compiled registered-handler suite: 10/10.
- Independent compiled-handler acceptance: 22/22, plus four original CDP setup
  failure replays. An independent review also reran 29 targeted tests.
- Actual stdio cancellation verifies the backend signal and cache state.
- Public live MCP verification through an isolated managed Camoufox profile:
  six successful calls, including homepage/leaf catalog, capped listing and
  passive attachment metadata. The initial fresh-profile challenge is retained
  separately from the successful retained-profile run.

Verification used local fault fixtures for load, size and malformed-source cases;
no public load test, member sign-in, personal-profile attachment or binary download
was needed. Rebuilt `dist` loads after restarting the configured MCP process.

FlareSolverr `request.get` has no remote cancellation command. Local helper I/O
aborts immediately; the submitted `maxTimeout` is bounded by the remaining
admission budget. The helper owns eventual temporary-browser cleanup. Forum
verification, permission and rate-limit failures remain explicit source states.
