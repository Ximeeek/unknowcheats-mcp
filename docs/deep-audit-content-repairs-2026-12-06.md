# Deep audit: catalog identity and bounded output repairs

This records the D06, D08, D09 and UnknownCheats portion of D12 repairs
from `MCP-UNKNOWNCHEATS-REDDIT-DEEP-AUDIT-2026-12-06.md`.

`forum_catalog` validates the requested board against the resolved URL,
canonical URL and current forum selector before parsing. Contradictory slugs
or numeric IDs return `SOURCE_MISMATCH`. A numeric board redirect to a
rewritten URL requires independent matching selector/canonical evidence.
Successful zero-child catalogs require an actual thread listing or an explicit
recognized empty-thread template. A generic HTTP 200 notice returns
`PARSE_ERROR`; a real leaf board can still have an empty child directory.

`browse_subforum`, native `search_forum`, and saved `continue_search` now
separate page coverage from output coverage. `coverage.complete` retains its
page-completeness meaning. `returnedCount`, `omittedCount`, `remainingCount`,
`outputOffset` and `outputTruncated` describe the returned window.
`omittedCount` includes both earlier and later windows; `remainingCount`
counts only records following this window. Deduplication uses exact thread
or post identity before applying the result cap.

To recover omitted output, pass `coverage.continuation.arguments` to the tool
named in `coverage.continuation.tool`. A listing continues through
`browse_subforum`; native search output continues through `continue_search`
using the original saved-search URL, never another form submission. Each
continuation rereads the same bounded page scope. Its `snapshotId` binds the
ordered, deduplicated records, source-page URLs and page/error state. Changed
content returns `SNAPSHOT_CHANGED` before skipping records; restart at
`outputOffset=0`. Fetch timestamps remain separate and do not invalidate an
otherwise unchanged result set. `coverage.nextUrl` continues source pages
and serves a different purpose from output-window continuation.

`attachment_info` returns at most 10,000 UTF-16 code units of description
text per window, preserving complete Unicode scalar boundaries.
`descriptionCoverage` records the original/returned lengths, offset,
truncation, optional `nextOffset`, exact source URL and recovery arguments.
Pass `descriptionCoverage.nextOffset` as `descriptionOffset` to recover the
next window. These are separate source reads; compare timestamps and original
lengths. An aggregate response-budget cut updates the returned length and
recovery offset and sets `responseBudgetTruncated`, preserving field-level
disclosure alongside the outer response truncation marker.

All rewritten numeric path identities, including member profiles, now require
positive safe integers. Validation uses the decoded path, then canonicalizes
that same validated path before identity comparisons. Zero, unsafe and
overflowing IDs fail before fetching and cannot collide through numeric
rounding. Encoded digits receive the same validation.

Regression coverage lives in `tests/deep-audit-content.test.ts`: contradictory
catalog identities, numeric aliases, real leaf emptiness, zero/below/at/above
result caps, maximum-100 recovery, duplicate and multi-page results, native
saved-search recovery without resubmission, changing snapshots, 10,000/10,001
description boundaries, astral/combining text, aggregate budgets and invalid
rewritten IDs.
