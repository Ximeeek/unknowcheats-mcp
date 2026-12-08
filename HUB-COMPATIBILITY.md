# xim3k hub compatibility contract

This document describes schema 1 of the installation contract between **UnknownCheats MCP** and **xim3k hub**. It is additive metadata: no server tool, parser, transport, authentication flow or research behavior is changed by these files.

## Source and identity

- Hub catalog id: `unknowncheats`. Keep it stable after the first release.
- Canonical source: https://github.com/Ximeeek/unknowcheats-mcp.
- Category: `hacking-mcp`. This is a catalog category, not a claim that the server or its tools have been trained.
- Manifest: [xim3k-hub.json](xim3k-hub.json).

The Hub tracks commits on the repository's default `main` branch. Every installation uses an immutable commit snapshot. A commit change is therefore discoverable even when `package.json` retains the same version; still increment the package version for meaningful releases. Tags and release notes remain useful for humans. Keep `main` installable.

## Installation and activation

The Hub reads `xim3k-hub.json` from the selected source revision, validates its schema and catalog identity, installs dependencies using the committed lockfile, runs the declared build script and probes the built server before activation.

For this repository the installation commands are:

```sh
npm ci
npm run build
node scripts/check-hub-compatibility.mjs --smoke
```

The global pnpm command above is for a disposable CI/development environment only. The Hub may provision the manifest-pinned package manager privately; it must not require changing a user's global installation. Dev dependencies are needed during the build. Do not use `--omit=dev` before building, and do not regenerate a lockfile during installation.

The runtime is Node.js 22 or newer. This manifest launches `dist/cli.js` with literal arguments `["serve"]` over stdio. The Hub must not invoke a shell to assemble these launch arguments. Human logs belong on stderr; stdout is exclusively MCP JSON-RPC.

A health probe performs MCP `initialize` and `tools/list`, requiring at least `health.minimumTools` tools. It does not call research tools, sign in, open a browser, fetch a forum page, download attachments or mutate a remote service. Startup and tool discovery must remain possible without credentials or external-service access.

A new revision becomes active only after build and health validation. The previous installed revision remains available for rollback. Failed preparation must leave the active revision unchanged. Existing MCP processes can keep using their current revision until they reconnect; do not delete code from underneath a running process.

## Stable client configuration and persistent state

Clients use the stable Hub executable with `--mcp unknowncheats`, not a revision-specific `node_modules` or source path. This indirection lets a new client process use the active revision after an update without rewriting every client's configuration. The client still needs to reconnect or restart its MCP process to pick up an update.

Set `UC_DATA_DIR` to a dedicated directory in the Hub data area. Chrome/Camoufox profiles, local-index.json, downloads, session checkpoints and the optional Camoufox runtime remain there across code updates. The correct setting is `UC_DATA_DIR`, not `UNKNOWNCHEATS_DATA_DIR`.

User settings, credentials, profiles, indexes, archives and downloaded files are user data. Keep them separate from replaceable revision folders. Uninstalling code must not silently destroy them. A user-provided explicit path takes precedence over the Hub's default; the Hub must preserve the setting through updates and rollback. Never commit credentials, user profiles, solver sessions or machine-specific absolute paths to the manifest or repository.

Forum reads can need Chrome/Chromium, optional Camoufox or a separately configured local HTML solver. Member features can need user sign-in. Installation never proves login or challenge clearance, and the Hub must not close an explicitly attached personal browser.

## How to keep future changes compatible

1. Commit the manifest with the code it describes. Keep the catalog id, source ownership and stdio transport stable.
2. Commit an up-to-date `package-lock.json` together with dependency changes. Keep the lockfile root name/version aligned with `package.json`.
3. Keep `npm run build` noninteractive and make it produce the advertised JavaScript entrypoint. If the entrypoint or launch arguments change, update `launch` in the same commit.
4. Keep the Node minimum in `runtime.minimumMajor` aligned with `package.json engines.node`. A runtime increase needs a Hub version that can provide it before that MCP revision is distributed.
5. Add new optional environment settings with compatible defaults. Never rename or remove a persisted setting without a deliberate migration. A code rollback does not reverse a database/profile migration: retain backward-compatible data formats, or make a tested backup/migration plan before release.
6. Preserve tool-discovery support without network access and keep logs off stdout. Run the validator and smoke check before merging.
7. If a future change needs another runtime, transport, installation mechanism, incompatible manifest field or data migration policy, coordinate Hub support and bump the manifest schema. The current Hub must reject an unsupported schema while retaining the working revision. Do not bypass validation or silently reinterpret schema 1.

No application can guarantee compatibility with every arbitrary future code change. This contract makes supported changes explicit and gates activation on observable checks. A passing handshake proves install/start/discovery compatibility; it does not prove every tool still behaves correctly, that a browser prerequisite is present, or that an upstream website is available. Keep normal project tests and upstream/live tests in addition to Hub checks.

## Local and CI validation

```sh
# Metadata and committed lockfile checks; no installation/network activity.
node scripts/check-hub-compatibility.mjs

# Also require that the advertised build output exists.
node scripts/check-hub-compatibility.mjs --built

# Start a disposable server, initialize, list tools, then close it.
node scripts/check-hub-compatibility.mjs --smoke
```

The smoke validator uses a temporary working/data directory, clears inherited server credentials/configuration, forces stdio and disables Reddit writes. It invokes only protocol discovery, then removes its temporary directory. It does not reuse personal browser profiles or local archives. The new `hub-compatibility.yml` workflow runs these checks on Linux and Windows with Node 22 and 24 after a frozen install/build. Existing CI remains authoritative for tool behavior.

Review a release by installing the new commit in the Hub, confirming a fresh client handshake, checking that saved settings/data remain present and exercising rollback. A failed update should be visible as a failed update, never disguised as successful activation.
