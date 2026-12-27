import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { zstdCompressSync } from 'node:zlib';
import { collectDevice, collectionWindow, parseDeviceConfig, readHmacKey, settledDate } from '../../scripts/profile-activity/workflow-collect.mjs';
import { parseDeviceSummary } from '../../scripts/profile-activity/workflow-contract.mjs';
import { assertDevicePaths, uploadSummaries } from '../../scripts/profile-activity/workflow-upload.mjs';

const run = promisify(execFile);
// Commits in throwaway repositories need an identity; set it for this test process only.
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' });
const KEY = 'a'.repeat(64);
const SLOT = 'd-0123abcd';

function config(root, overrides = {}) {
  return parseDeviceConfig({
    schemaVersion: 1,
    deviceSlot: SLOT,
    stateDir: path.join(root, 'state'),
    hmacKeyFile: path.join(root, 'key'),
    roots: { 'claude-code': [path.join(root, 'claude')], codex: [path.join(root, 'codex')] },
    backfillDays: 3,
    recomputeDays: 2,
    maxUnknownRatio: 0.05,
    dataRepo: { dir: path.join(root, 'data'), remote: path.join(root, 'remote.git'), branch: 'main' },
    ...overrides,
  });
}

const claudeLines = (timestamp, prUrl) => [
  { type: 'user', sessionId: 's1', timestamp, message: { role: 'user', content: 'change it' } },
  { type: 'assistant', sessionId: 's1', timestamp, message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }, { type: 'tool_use', id: 't2', name: 'Edit', input: { old_string: 'a', new_string: 'b' } }, { type: 'tool_use', id: 't3', name: 'Bash', input: { command: 'pnpm test' } }], usage: { input_tokens: 10, cache_read_input_tokens: 90, output_tokens: 3 } } },
  { type: 'pr-link', sessionId: 's1', prUrl },
].map((entry) => JSON.stringify(entry)).join('\n');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'workflow-device-'));
  await mkdir(path.join(root, 'claude', 'p'), { recursive: true });
  await mkdir(path.join(root, 'codex'), { recursive: true });
  await writeFile(path.join(root, 'claude', 'p', 's1.jsonl'), claudeLines('2026-12-04T03:00:00Z', 'https://github.com/GraffitoRyu/x/pull/3'));
  await writeFile(path.join(root, 'claude', 'p', 's2.jsonl'), claudeLines('2026-12-04T04:00:00Z', 'https://github.com/SomeCompany/app/pull/9').replaceAll('"s1"', '"s2"'));
  await writeFile(path.join(root, 'key'), `${KEY}\n`, { mode: 0o600 });
  return root;
}

test('parseDeviceConfig rejects unknown keys and bad slots', async () => {
  const root = await fixture();
  assert.throws(() => config(root, { deviceSlot: 'macbook' }), /deviceSlot/);
  assert.throws(() => config(root, { extra: true }), /keys/);
  assert.equal('prOwners' in config(root, { prOwners: ['x'] }), false, 'configs written before v12 still parse');
});

test('readHmacKey requires a private 64-hex key file', async () => {
  const root = await fixture();
  assert.equal(await readHmacKey(path.join(root, 'key')), KEY);
  await chmod(path.join(root, 'key'), 0o644);
  await assert.rejects(readHmacKey(path.join(root, 'key')), /private/);
});

test('collectionWindow backfills first, then recomputes trailing days and missed days', () => {
  assert.deepEqual(collectionWindow({ asOfDate: '2026-12-05', state: null, backfillDays: 30, recomputeDays: 3 }), { from: '2026-11-06', to: '2026-12-05' });
  assert.deepEqual(collectionWindow({ asOfDate: '2026-12-05', state: { lastUploadedDate: '2026-12-04' }, backfillDays: 30, recomputeDays: 3 }), { from: '2026-12-03', to: '2026-12-05' });
  assert.deepEqual(collectionWindow({ asOfDate: '2026-12-05', state: { lastUploadedDate: '2026-11-28' }, backfillDays: 30, recomputeDays: 3 }), { from: '2026-11-29', to: '2026-12-05' });
  assert.deepEqual(collectionWindow({ asOfDate: '2026-12-05', state: { lastUploadedDate: '2026-01-01' }, backfillDays: 30, recomputeDays: 3 }), { from: '2026-11-06', to: '2026-12-05' });
});

test('collectDevice produces validated summaries for every date, keeps repository names out and reuses the parse cache', async () => {
  const root = await fixture();
  const cfg = config(root);
  const window = { from: '2026-12-03', to: '2026-12-05' };
  const first = await collectDevice(cfg, KEY, window);
  assert.deepEqual(Object.keys(first.summaries), ['2026-12-03', '2026-12-04', '2026-12-05']);
  assert.deepEqual(first.summaries['2026-12-03'].sources, {});
  const day = first.summaries['2026-12-04'].sources['claude-code'];
  assert.deepEqual(day.turns, { total: 2, change: 2, contextFirst: 2, planned: 0, skillGuided: 0 });
  assert.equal(JSON.stringify(first.summaries).includes('GraffitoRyu'), false);
  assert.equal(day.sessions.length, 2);
  assert.equal(first.stats.reparsed, 2);
  const second = await collectDevice(cfg, KEY, window);
  assert.equal(second.stats.reparsed, 0);
  assert.deepEqual(second.summaries, first.summaries);
});

test('collectDevice skips files last written before the window', async () => {
  const root = await fixture();
  const old = new Date('2026-11-01T00:00:00Z');
  await utimes(path.join(root, 'claude', 'p', 's1.jsonl'), old, old);
  const result = await collectDevice(config(root), KEY, { from: '2026-12-03', to: '2026-12-05' });
  assert.equal(result.stats.files, 1);
});

test('collectDevice reads zstd-compressed rollouts once, preferring a plain copy', async () => {
  const root = await fixture();
  const s2 = path.join(root, 'claude', 'p', 's2.jsonl');
  await writeFile(`${s2}.zst`, zstdCompressSync(await readFile(s2)));
  await writeFile(path.join(root, 'claude', 'p', 's3.jsonl.zst'), zstdCompressSync(Buffer.from(claudeLines('2026-12-05T03:00:00Z', 'https://github.com/GraffitoRyu/x/pull/4').replaceAll('"s1"', '"s3"'))));
  const { summaries, stats } = await collectDevice(config(root), KEY, { from: '2026-12-04', to: '2026-12-05' });
  assert.equal(stats.files, 3, 's2.jsonl.zst is skipped because s2.jsonl exists');
  assert.equal(summaries['2026-12-04'].sources['claude-code'].turns.total, 2);
  assert.equal(summaries['2026-12-05'].sources['claude-code'].turns.total, 1);
});

test('collectDevice keeps a record whole when its text holds a Unicode line separator', async () => {
  const root = await fixture();
  const record = JSON.stringify({ timestamp: '2026-12-05T03:00:00Z', type: 'event_msg', payload: { type: 'agent_message', message: 'one\u2028two\u2029three' } });
  assert.match(record, /\u2028/, 'JSON leaves the separator unescaped');
  await writeFile(path.join(root, 'codex', 'x.jsonl'), `${record}\r\n${record}\n`);
  await writeFile(path.join(root, 'codex', 'y.jsonl.zst'), zstdCompressSync(Buffer.from(record)));
  const { stats } = await collectDevice(config(root), KEY, { from: '2026-12-04', to: '2026-12-05' });
  assert.equal(stats.files, 4);
});

test('collectDevice fails closed on log format drift', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'codex', 'x.jsonl'), Array.from({ length: 10 }, () => JSON.stringify({ type: 'future_record' })).join('\n'));
  await assert.rejects(collectDevice(config(root), KEY, { from: '2026-12-03', to: '2026-12-05' }), /format drift/);
});

test('collectDevice accepts call-started and artifact ledger records without counting them', async () => {
  const root = await fixture();
  const window = { from: '2026-12-04', to: '2026-12-04' };
  const before = (await collectDevice(config(root), KEY, window)).summaries['2026-12-04'].sources['claude-code'];
  const file = path.join(root, 'claude', 'p', 's1.jsonl');
  const extra = [
    ...Array.from({ length: 5 }, () => ({ type: 'call-started', sessionId: 's1', timestamp: '2026-12-04T03:00:00Z', toolUseId: 't2', name: 'Edit', input: { old_string: 'a', new_string: 'b' } })),
    { type: 'artifact-autoreact-ledger', v: 1, sessionId: 's1', artifacts: {} },
  ].map((entry) => JSON.stringify(entry)).join('\n');
  await writeFile(file, `${await readFile(file, 'utf8')}\n${extra}`);
  const after = (await collectDevice(config(root), KEY, window)).summaries['2026-12-04'].sources['claude-code'];
  assert.equal(after.parse.unknownRecords, 0);
  assert.deepEqual({ ...after, parse: null }, { ...before, parse: null });
});

test('collectDevice re-parses files cached by an older parser', async () => {
  const root = await fixture();
  const window = { from: '2026-12-04', to: '2026-12-04' };
  await collectDevice(config(root), KEY, window);
  const cacheDir = path.join(root, 'state', 'parse-cache');
  for (const name of await readdir(cacheDir)) {
    const { parserVersion, ...old } = JSON.parse(await readFile(path.join(cacheDir, name), 'utf8'));
    await writeFile(path.join(cacheDir, name), JSON.stringify(old));
  }
  assert.equal((await collectDevice(config(root), KEY, window)).stats.reparsed, 2);
  assert.equal((await collectDevice(config(root), KEY, window)).stats.reparsed, 0);
});

test('parseDeviceSummary rejects free text and inconsistent counts', async () => {
  const root = await fixture();
  const { summaries } = await collectDevice(config(root), KEY, { from: '2026-12-04', to: '2026-12-04' });
  const good = summaries['2026-12-04'];
  const bad = structuredClone(good);
  bad.sources['claude-code'].sessions = ['/Users/someone/project'];
  assert.throws(() => parseDeviceSummary(bad), /sessions/);
  const inconsistent = structuredClone(good);
  inconsistent.sources['claude-code'].turns.contextFirst = 99;
  assert.throws(() => parseDeviceSummary(inconsistent), /exceeds/);
  const extra = structuredClone(good);
  extra.cwd = '/tmp';
  assert.throws(() => parseDeviceSummary(extra), /keys/);
});

test('uploadSummaries writes only device paths, supports dry-run and is idempotent', async () => {
  const root = await fixture();
  const cfg = config(root);
  await run('git', ['init', '--quiet', '--bare', '--initial-branch=main', cfg.dataRepo.remote]);
  const { summaries } = await collectDevice(cfg, KEY, { from: '2026-12-04', to: '2026-12-05' });

  const dry = await uploadSummaries(cfg.dataRepo, SLOT, summaries, { dryRun: true });
  assert.equal(dry.status, 'dry-run');
  assert.deepEqual(dry.changed, [`devices/${SLOT}/2026-12-04.json`, `devices/${SLOT}/2026-12-05.json`]);
  assert.equal((await run('git', ['-C', cfg.dataRepo.remote, 'branch', '--list'])).stdout.trim(), '');

  const uploaded = await uploadSummaries(cfg.dataRepo, SLOT, summaries);
  assert.equal(uploaded.status, 'uploaded');
  const files = (await run('git', ['-C', cfg.dataRepo.remote, 'ls-tree', '-r', '--name-only', 'main'])).stdout.trim().split('\n');
  assert.deepEqual(files, dry.changed);
  const stored = JSON.parse(await readFile(path.join(cfg.dataRepo.dir, dry.changed[0]), 'utf8'));
  assert.equal(JSON.stringify(stored).includes(root), false);

  assert.equal((await uploadSummaries(cfg.dataRepo, SLOT, summaries)).status, 'no-op');
});

test('uploadSummaries rebases over another device and never touches its files', async () => {
  const root = await fixture();
  const cfg = config(root);
  await run('git', ['init', '--quiet', '--bare', '--initial-branch=main', cfg.dataRepo.remote]);
  const { summaries } = await collectDevice(cfg, KEY, { from: '2026-12-04', to: '2026-12-04' });
  await uploadSummaries(cfg.dataRepo, SLOT, summaries);

  const otherSlot = 'd-ffffffff';
  const otherRepo = { ...cfg.dataRepo, dir: path.join(root, 'other-data') };
  const otherSummaries = { '2026-12-04': { ...summaries['2026-12-04'], deviceSlot: otherSlot } };
  await uploadSummaries(otherRepo, otherSlot, otherSummaries);

  const changedSummaries = structuredClone(summaries);
  changedSummaries['2026-12-04'].sources['claude-code'].decide.asks = 5;
  const result = await uploadSummaries(cfg.dataRepo, SLOT, changedSummaries);
  assert.equal(result.status, 'uploaded');
  const files = (await run('git', ['-C', cfg.dataRepo.remote, 'ls-tree', '-r', '--name-only', 'main'])).stdout.trim().split('\n').sort();
  assert.deepEqual(files, [`devices/${SLOT}/2026-12-04.json`, `devices/${otherSlot}/2026-12-04.json`]);
});

test('assertDevicePaths rejects anything outside the device directory', () => {
  assert.throws(() => assertDevicePaths(['README.md'], SLOT), /unexpected/);
  assert.throws(() => assertDevicePaths([`devices/d-ffffffff/2026-12-04.json`], SLOT), /unexpected/);
  assertDevicePaths([`devices/${SLOT}/2026-12-04.json`], SLOT);
});

test('collector LaunchAgent runs the pinned runtime as a daily run', async () => {
  const { collectorPlist, COLLECTOR_LABEL } = await import('../../scripts/profile-activity/install-collector.mjs');
  const plist = collectorPlist({ nodeBinary: '/opt/node/bin/node', runtimeDir: '/rt/abc', configFile: '/state/a&b/device-config.json', logFile: '/state/collector.log', hour: 8, minute: 0, pathEnv: '/usr/bin:/bin' });
  assert.match(plist, new RegExp(`<string>${COLLECTOR_LABEL}</string>`));
  assert.match(plist, /<string>\/rt\/abc\/workflow-device\.mjs<\/string>\s*<string>run<\/string>\s*<string>--config<\/string>\s*<string>\/state\/a&amp;b\/device-config\.json<\/string>\s*<string>--daily<\/string>/);
  assert.match(plist, /<key>Hour<\/key><integer>8<\/integer><key>Minute<\/key><integer>0<\/integer>/);
});

test('the scheduled collector uploads once a day and stays silent when started again', async () => {
  const root = await fixture();
  await run('git', ['init', '--quiet', '--bare', path.join(root, 'remote.git')]);
  await writeFile(path.join(root, 'device-config.json'), JSON.stringify(config(root)));
  const start = () => run(process.execPath, [new URL('../../scripts/profile-activity/workflow-device.mjs', import.meta.url).pathname, 'run', '--config', path.join(root, 'device-config.json'), '--daily']);
  assert.equal(JSON.parse((await start()).stdout).status, 'uploaded');
  assert.deepEqual(await start(), { stdout: '', stderr: '' });
});

test('collector state from older rules forces a full backfill', async () => {
  const { mkdtemp, writeFile: write } = await import('node:fs/promises');
  const os = await import('node:os');
  const { readCollectorState, writeCollectorState } = await import('../../scripts/profile-activity/workflow-collect.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'state-'));
  await write(path.join(dir, 'collector-state.json'), JSON.stringify({ schemaVersion: 1, lastUploadedDate: '2026-12-05' }));
  assert.equal(await readCollectorState(dir), null);
  await writeCollectorState(dir, '2026-12-06');
  assert.equal((await readCollectorState(dir)).lastUploadedDate, '2026-12-06');
});

const HOUR = 3600 * 1000;
// A fixed folder that does not exist: edits under a temporary or scratch folder are not product edits, and tests may run in one.
const APP = '/work/app';
function closedTask({ startedAt = '2026-12-04T03:00:00Z', output = 'Tests  5 passed (5)', background = false } = {}) {
  const time = (hours) => new Date(Date.parse(startedAt) + hours * HOUR).toISOString();
  const cwd = APP;
  const use = (hours, id, name, input) => ({ type: 'assistant', sessionId: 's9', cwd, timestamp: time(hours), message: { id: `m-${id}`, content: [{ type: 'tool_use', id, name, input }] } });
  const back = (hours, id, content) => ({ type: 'user', sessionId: 's9', cwd, timestamp: time(hours), toolUseResult: {}, message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
  return [
    { type: 'user', sessionId: 's9', cwd, timestamp: time(0), message: { role: 'user', content: 'ABC-7 진행' } },
    use(0, 'e1', 'Edit', { file_path: path.join(cwd, 'src/a.ts'), old_string: 'a', new_string: 'b' }),
    use(0.1, 'c1', 'Bash', { command: 'npx vitest run' }), back(0.2, 'c1', background ? 'Command running in background with ID: b1' : output),
    use(0.3, 'j1', 'mcp__x__transitionJiraIssue', { issueIdOrKey: 'ABC-7' }), back(0.3, 'j1', '{"fields":{"status":{"name":"완료","id":"1"}}}'),
  ].map((entry) => JSON.stringify(entry)).join('\n');
}

test('collectDevice adds closed tasks as keyed outcomes and keeps paths and issue keys off disk', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'claude', 'p', 's9.jsonl'), closedTask());
  const laneFor = (file) => (file.startsWith(APP) ? APP : null);
  const { summaries, stats } = await collectDevice(config(root), KEY, { from: '2026-12-03', to: '2026-12-05' }, { laneFor });
  assert.deepEqual(summaries['2026-12-04'].closed.map(({ outcome, built }) => ({ outcome, built })), [{ outcome: 'passed', built: false }]);
  assert.match(summaries['2026-12-04'].closed[0].id, /^[0-9a-f]{24}$/);
  assert.deepEqual(summaries['2026-12-05'].closed, []);
  assert.deepEqual(stats.withheld, []);
  const cacheDir = path.join(root, 'state', 'parse-cache');
  const cached = (await Promise.all((await readdir(cacheDir)).map((name) => readFile(path.join(cacheDir, name), 'utf8')))).join('');
  for (const secret of ['ABC-7', APP]) assert.equal(cached.includes(secret), false, secret);
});

test('collectDevice withholds a day whose check result cannot be read, and the next run starts from it', async () => {
  const root = await fixture();
  await writeFile(path.join(root, 'claude', 'p', 's9.jsonl'), closedTask({ background: true }));
  const laneFor = () => APP;
  const { summaries, stats } = await collectDevice(config(root), KEY, { from: '2026-12-03', to: '2026-12-05' }, { laneFor });
  assert.deepEqual(Object.keys(summaries), ['2026-12-03', '2026-12-05']);
  assert.deepEqual(stats.withheld, ['2026-12-04']);
  assert.equal(settledDate('2026-12-05', stats.withheld), '2026-12-03');
  assert.equal(settledDate('2026-12-05', []), '2026-12-05');
});

test('collectDevice looks back before the window for the work behind a task closed inside it', async () => {
  const root = await fixture();
  const file = path.join(root, 'claude', 'p', 's9.jsonl');
  const worker = closedTask({ startedAt: '2026-11-28T03:00:00Z' }).split('\n').slice(0, 4).join('\n');
  await writeFile(file, worker);
  await utimes(file, new Date('2026-11-28T04:00:00Z'), new Date('2026-11-28T04:00:00Z'));
  const closing = closedTask().split('\n').slice(4).join('\n').replaceAll('"s9"', '"s10"');
  await writeFile(path.join(root, 'claude', 'p', 's10.jsonl'), closing);
  const { summaries } = await collectDevice(config(root), KEY, { from: '2026-12-04', to: '2026-12-05' }, { laneFor: () => APP });
  assert.equal(summaries['2026-12-04'].closed[0].outcome, 'passed');
});

test('parseDeviceSummary rejects unknown outcomes, readable issue keys and unsorted tasks', async () => {
  const root = await fixture();
  const { summaries } = await collectDevice(config(root), KEY, { from: '2026-12-04', to: '2026-12-04' });
  const task = (id, outcome = 'passed') => ({ id: id.repeat(24), outcome, built: false });
  const withTasks = (...closed) => ({ ...structuredClone(summaries['2026-12-04']), closed });
  assert.equal(parseDeviceSummary(withTasks(task('a'), task('b'))).closed.length, 2);
  assert.throws(() => parseDeviceSummary(withTasks({ ...task('a'), id: 'ABC-7' })), /closed/);
  assert.throws(() => parseDeviceSummary(withTasks(task('a', 'unread'))), /outcome/);
  assert.throws(() => parseDeviceSummary(withTasks(task('b'), task('a'))), /sorted/);
  assert.throws(() => parseDeviceSummary(withTasks(task('a'), task('a'))), /sorted/);
});
