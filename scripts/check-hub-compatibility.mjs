#!/usr/bin/env node
// Standalone Hub contract validation. No production server behavior is changed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const flags = new Set(process.argv.slice(2));
for (const flag of flags) assert(['--built', '--smoke'].includes(flag), `Unknown flag: ${flag}`);
const built = flags.has('--built') || flags.has('--smoke');
const readJson = name => JSON.parse(readFileSync(path.join(root, name), 'utf8'));
const manifest = readJson('xim3k-hub.json');
const pkg = readJson('package.json');
const ids = new Map([
  ['underc0de', 'underc0de-mcp'],
  ['elhacker', 'elhacker-mcp'],
  ['bugbounty-forum', 'bugbounty-forum-mcp'],
  ['unknowncheats', 'unknowcheats-mcp'],
  ['reddit', 'reddit-hacking-mcp'],
]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0 && !/[\x00-\x1f\x7f]/u.test(value);
function keys(value, required, optional = []) {
  assert(object(value), 'Expected a JSON object');
  for (const key of required) assert(Object.hasOwn(value, key), `Missing field: ${key}`);
  for (const key of Object.keys(value)) assert([...required, ...optional].includes(key), `Unknown field: ${key}`);
}
function relativeFile(value) {
  assert(text(value), 'Entrypoint must be nonempty text');
  assert(!value.includes('\\') && !value.includes(':') && !path.posix.isAbsolute(value), 'Entrypoint must be a relative slash-separated path');
  assert(value.split('/').every(part => part && part !== '.' && part !== '..'), 'Entrypoint contains unsafe path segments');
  const target = path.resolve(root, value);
  assert(target.startsWith(path.resolve(root) + path.sep), 'Entrypoint escapes package root');
  if (existsSync(target)) {
    assert(realpathSync(target).startsWith(realpathSync(root) + path.sep), 'Entrypoint resolves outside package root');
  }
  return target;
}

keys(manifest, ['schemaVersion', 'id', 'name', 'category', 'runtime', 'install', 'launch', 'health']);
assert.equal(manifest.schemaVersion, 1, 'Unsupported Hub manifest schema');
assert(ids.has(manifest.id), 'Unknown Hub catalog id');
assert(text(manifest.name), 'Manifest name is required');
assert.equal(manifest.category, 'hacking-mcp');
const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
assert(typeof repository === 'string' && repository.replace(/^git\+/u, '').replace(/\.git$/u, '') === `https://github.com/Ximeeek/${ids.get(manifest.id)}`, 'Manifest id does not match the allowlisted source repository');

keys(manifest.runtime, ['kind', 'minimumMajor']);
assert.equal(manifest.runtime.kind, 'node');
assert(Number.isSafeInteger(manifest.runtime.minimumMajor) && manifest.runtime.minimumMajor >= 22, 'Node minimumMajor must be an integer >=22');
assert.equal(pkg.engines?.node, `>=${manifest.runtime.minimumMajor}`, 'Keep package.json engines.node and Hub minimumMajor aligned');

keys(manifest.install, ['packageManager', 'buildScript', 'frozenLockfile'], ['packageManagerVersion']);
assert(['npm', 'pnpm'].includes(manifest.install.packageManager), 'Only npm and pnpm are supported in schema 1');
assert.equal(manifest.install.frozenLockfile, true, 'Hub installations require a frozen lockfile');
assert.equal(manifest.install.buildScript, 'build', 'Schema 1 uses the build script');
assert(text(pkg.scripts?.[manifest.install.buildScript]), 'The advertised package build script must exist');
const lockfile = manifest.install.packageManager === 'npm' ? 'package-lock.json' : 'pnpm-lock.yaml';
assert(existsSync(path.join(root, lockfile)), `Commit the required ${lockfile}`);
if (manifest.install.packageManager === 'pnpm') {
  assert(/^\d+\.\d+\.\d+$/u.test(manifest.install.packageManagerVersion ?? ''), 'Pin pnpm to an exact version');
  assert(typeof pkg.packageManager === 'string' && pkg.packageManager.split('+')[0] === `pnpm@${manifest.install.packageManagerVersion}`, 'Hub pnpm version must match package.json packageManager');
} else {
  assert(!Object.hasOwn(manifest.install, 'packageManagerVersion'), 'npm uses the version bundled with the selected Node runtime');
  const lock = readJson(lockfile);
  assert.equal(lock.name, pkg.name, 'Lockfile name differs from package.json');
  assert.equal(lock.version, pkg.version, 'Lockfile version differs from package.json');
  assert(lock.lockfileVersion >= 2, 'Hub needs a modern npm lockfile');
}

keys(manifest.launch, ['entrypoint', 'args'], ['env']);
const entrypoint = relativeFile(manifest.launch.entrypoint);
assert(Array.isArray(manifest.launch.args) && manifest.launch.args.length <= 16 && manifest.launch.args.every(arg => typeof arg === 'string' && !/[\x00-\x1f\x7f]/u.test(arg)), 'Launch args must be a bounded array of literal strings');
assert(manifest.launch.entrypoint.endsWith('.js'), 'Schema 1 launches a built JavaScript entrypoint');
const bins = typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
assert(bins.some(bin => bin.replace(/^\.\//u, '') === manifest.launch.entrypoint), 'Launch entrypoint must match a declared package bin');
if (Object.hasOwn(manifest.launch, 'env')) {
  assert(object(manifest.launch.env), 'Launch env must be an object');
  for (const [key, value] of Object.entries(manifest.launch.env)) {
    assert(/^[A-Z][A-Z0-9_]*$/u.test(key) && typeof value === 'string' && !value.includes('\0'), 'Launch env requires literal uppercase keys and string values');
    assert(!/(?:PASSWORD|SECRET|TOKEN|API_KEY)/u.test(key), 'Never commit credentials to the Hub manifest');
  }
}
if (manifest.id === 'reddit') assert.equal(manifest.launch.env?.TRANSPORT_TYPE, 'stdio', 'Reddit must select stdio transport');
keys(manifest.health, ['minimumTools']);
assert(Number.isSafeInteger(manifest.health.minimumTools) && manifest.health.minimumTools >= 1 && manifest.health.minimumTools <= 1024, 'health.minimumTools must be 1..1024');
if (built) assert(existsSync(entrypoint), `Build output missing: ${manifest.launch.entrypoint}`);
console.log(`Hub contract valid: ${manifest.id}, schema ${manifest.schemaVersion}, ${manifest.install.packageManager}, ${manifest.launch.entrypoint}`);

if (flags.has('--smoke')) {
  assert(Number(process.versions.node.split('.')[0]) >= manifest.runtime.minimumMajor, 'Current Node is below manifest minimumMajor');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const scratch = await mkdtemp(path.join(tmpdir(), 'xim3k-hub-contract-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([, value]) => typeof value === 'string'));
  // The health probe must never reuse personal profiles, solver sessions or credentials.
  for (const key of Object.keys(env)) {
    if (/^(?:UC_|UNDERC0DE_|REDDIT_|BBF_|ELHACKER_|TRANSPORT_TYPE$|OAUTH_|PORT$|HOST$)/u.test(key)) delete env[key];
  }
  const data = path.join(scratch, 'data');
  await mkdir(data, { recursive: true });
  Object.assign(env, manifest.launch.env ?? {}, {
    UC_DATA_DIR: path.join(data, 'unknowncheats'),
    UNDERC0DE_DATA_DIR: path.join(data, 'underc0de'),
    REDDIT_LOCAL_ARCHIVE_DB: path.join(data, 'reddit-archive.sqlite'),
    REDDIT_ENABLE_WRITES: 'false',
    TRANSPORT_TYPE: 'stdio',
  });
  const transport = new StdioClientTransport({ command: process.execPath, args: [entrypoint, ...manifest.launch.args], cwd: scratch, env, stderr: 'pipe' });
  const client = new Client({ name: 'xim3k-hub-contract', version: '1.0.0' });
  let diagnostics = '';
  transport.stderr?.on('data', chunk => { diagnostics = (diagnostics + chunk.toString()).slice(-8192); });
  try {
    await client.connect(transport, { timeout: 20_000 });
    const result = await client.listTools(undefined, { timeout: 20_000 });
    assert(Array.isArray(result.tools) && result.tools.length >= manifest.health.minimumTools, 'MCP tools/list returned fewer tools than required');
    assert(new Set(result.tools.map(tool => tool.name)).size === result.tools.length, 'MCP tools/list contains duplicate names');
    console.log(`MCP health valid: initialize + tools/list, ${result.tools.length} tools, no tool execution`);
  } catch (error) {
    if (diagnostics) process.stderr.write(diagnostics + '\n');
    throw error;
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await rm(scratch, { recursive: true, force: true });
  }
}
