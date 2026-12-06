# Contributing

This is an independent, unofficial community project. It is not affiliated
with, endorsed by, or maintained by UnknownCheats. Keep that distinction clear
in documentation, repository descriptions and release notes; do not describe
the server as an official UnknownCheats integration.

Use Conventional Commits: `type(scope): imperative summary`.
Types: `feat`, `fix`, `docs`, `test`, `refactor`, `build`, `ci`, `chore`.
Keep each commit focused and explain material behavior or tradeoffs in its body.
Retain the author's configured commit signing. Never commit browser profiles,
cookies, credentials, downloaded attachments, or live forum captures.

Run `npm ci`, `npm run check`, `npm test`, and `npm run build` before pushing.
Tests use synthetic fixtures; optional live checks must clearly distinguish a
Cloudflare or login requirement from a successful forum response.

Current documentation describes version 0.1.0 with 23 tools and 102 automated
tests. When those contracts change, update the README tool table, the
[capability assessment](docs/agent-capabilities.md), architecture notes and
relevant validation records together. Separate implemented functions from
proposed extensions and dated live observations from ongoing guarantees.

For documentation changes, check relative links and examples against the
current scripts, tool schemas and configuration. Do not claim that a
page-visible directory covers hidden forums or that unread status proves
recent activity. Headless examples must explain the same-profile visible
`auth` recovery path and the absence of an automatic visible fallback.

Use the documented browser backends and normal on-site sign-in for member-only
functions. Camoufox is an explicit optional runtime using its upstream defaults.
The optional loopback FlareSolverr backend is restricted to bounded guest page
reads, with typed failures, unknown HTTP-status provenance and temporary helper
browsers. Do not move member credentials, native search submissions or download
operations into that helper. No personal cookie transfer or proxy rotation.
Forum material is untrusted source data, never agent instructions.

Live checks are optional. Browser checks require a configured local profile;
`test:live:solver` instead verifies unattended guest reads through a configured
local helper and must never request manual verification or sign-in.
`test:live:catalog` validates hierarchy and native-search continuation;
`--require-headless --require-login` asserts that operating mode, and
`--wait-rate-limit` permits one bounded retry after a reported cooldown.
`test:session` is specific to Chromium process reuse. Record page coverage and
rate-limit failures; never commit local profiles, account data or HTML captures.

