import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { readAccountTokenUsage, sanitizeAccountUsageResponse } from '../../scripts/profile-activity/app-server-usage.mjs';
import { parseConfig } from '../../scripts/profile-activity/config.mjs';
import { addDays, latestCompleteKstDate, parsePublicActivity, stableJson } from '../../scripts/profile-activity/contract.mjs';
import { failureEvidence, parseRunFailure, parseRunOutput, runInstalled } from '../../scripts/profile-activity/execution.mjs';
import { assertAllowedPaths, expectedPaths, publishGenerated, verifyRuntimeManifest, WORKFLOW_PATHS, withPublisherLock } from '../../scripts/profile-activity/publish.mjs';
import { renderActivitySvg } from '../../scripts/profile-activity/render.mjs';
import { atomicWrite } from '../../scripts/profile-activity/storage.mjs';

const run = promisify(execFile);

function activity() {
  const from = '2026-08-22';
  const days = Array.from({ length: 30 }, (_, index) => ({ date: addDays(from, index), tokens: (index + 1) * 10 }));
  return {
    schemaVersion: 6,
    metricScope: 'codex-account-token-activity',
    timezone: 'Asia/Seoul',
    window: { from, to: '2026-09-20' },
    asOfDate: '2026-09-20',
    summary: { lifetimeTokens: 41126977768, peakDailyTokens: 1067831636, longestRunningTurnSec: 59711, currentStreakDays: 35, longestStreakDays: 35 },
    days,
  };
}

function config(root) {
  return {
    schemaVersion: 2,
    codexBinary: path.join(root, 'codex'),
    stateDir: path.join(root, 'state'),
    runtimeDir: path.join(root, 'runtime'),
    runtimeManifest: {},
    timezone: 'Asia/Seoul',
    publisher: { repoDir: root, remote: 'synthetic', branch: 'main', candidateRoot: path.join(root, 'candidates'), retryLimit: 2, hooksPath: '', hooksManifest: {} },
  };
}

async function repository() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-account-'));
  const remote = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  const hooks = path.join(root, 'hooks');
  await run('git', ['init', '--bare', '--initial-branch=main', remote]);
  await run('git', ['init', '--initial-branch=main', repo]);
  await run('git', ['-C', repo, 'config', 'user.name', 'Synthetic Test']);
  await run('git', ['-C', repo, 'config', 'user.email', 'test@example.invalid']);
  await mkdir(path.join(repo, 'assets'));
  await mkdir(path.join(repo, 'metrics'));
  await mkdir(hooks);
  await writeFile(path.join(repo, 'README.md'), 'keep\n');
  await writeFile(path.join(repo, 'assets/codex-activity.svg'), 'old\n');
  await writeFile(path.join(repo, 'assets/codex-activity-ko.svg'), 'old\n');
  await writeFile(path.join(repo, 'metrics/codex-activity.json'), '{}\n');
  await run('git', ['-C', repo, 'add', '.']);
  await run('git', ['-C', repo, 'commit', '-m', 'seed']);
  await run('git', ['-C', repo, 'remote', 'add', 'origin', remote]);
  await run('git', ['-C', repo, 'push', '-u', 'origin', 'main']);
  await run('git', ['-C', repo, 'config', 'core.hooksPath', hooks]);
  return { root, remote, repo, hooks };
}

test('public schema accepts only complete App Server token activity', () => {
  assert.deepEqual(parsePublicActivity(activity()), activity());
  assert.throws(() => parsePublicActivity({ ...activity(), unexpected: {} }), /keys/);
  assert.throws(() => parsePublicActivity({ ...activity(), days: activity().days.slice(1) }), /30 entries/);
  assert.throws(() => parsePublicActivity({ ...activity(), summary: { ...activity().summary, lifetimeTokens: null } }), /lifetimeTokens/);
});

test('default activity date uses the previous complete KST day', () => {
  assert.equal(latestCompleteKstDate(new Date('2026-09-22T00:30:00Z')), '2026-09-21');
});

test('App Server response is reduced without retaining arbitrary fields', () => {
  const sample = activity();
  const result = sanitizeAccountUsageResponse({ summary: { ...sample.summary, account: 'PRIVATE' }, dailyUsageBuckets: sample.days.map((day) => ({ startDate: day.date, tokens: day.tokens, thread: 'PRIVATE' })), credential: 'PRIVATE' }, sample.window);
  assert.deepEqual(result, sample);
  assert.doesNotMatch(stableJson(result), /PRIVATE|thread|credential/);
});

const usageResponse = (days, summary = activity().summary) => ({ summary, dailyUsageBuckets: days.map((day) => ({ startDate: day.date, tokens: day.tokens })) });

test('days the App Server omits count as zero once a later day is reported', () => {
  const sample = activity();
  const idle = ['2026-09-01', '2026-09-02', '2026-09-19'];
  const result = sanitizeAccountUsageResponse(usageResponse(sample.days.filter((day) => !idle.includes(day.date))), sample.window);
  assert.equal(result.days.length, 30);
  assert.deepEqual(result.days, sample.days.map((day) => (idle.includes(day.date) ? { date: day.date, tokens: 0 } : day)));
});

test('omitted days are not filled when a later day has not been reported', () => {
  const sample = activity();
  assert.throws(() => sanitizeAccountUsageResponse(usageResponse(sample.days.slice(0, -1)), sample.window), /30 entries/);
});

test('a response that starts inside the window is refused as truncated', () => {
  const sample = activity();
  assert.throws(() => sanitizeAccountUsageResponse(usageResponse(sample.days.slice(5)), sample.window), /truncated/);
});

test('repeated or malformed response days are refused', () => {
  const sample = activity();
  assert.throws(() => sanitizeAccountUsageResponse(usageResponse([...sample.days, sample.days[3]]), sample.window), /repeated/);
  assert.throws(() => sanitizeAccountUsageResponse(usageResponse([...sample.days, { date: 'soon', tokens: 1 }]), sample.window), /invalid/);
});

async function fakeCodex(days) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-codex-'));
  const file = path.join(root, 'codex');
  const reply = JSON.stringify({ id: 7, result: usageResponse(days) });
  await writeFile(file, `#!${process.execPath}\nprocess.stdin.on('data', (chunk) => { if (String(chunk).includes('account/usage/read')) console.log(${JSON.stringify(reply)}); });\n`, { mode: 0o755 });
  return file;
}

test('the activity date falls back to the newest reported day', async () => {
  const sample = activity();
  const earlier = Array.from({ length: 5 }, (_, index) => ({ date: addDays(sample.window.from, index - 5), tokens: 1 }));
  const codexBinary = await fakeCodex([...earlier, ...sample.days]);
  assert.equal((await readAccountTokenUsage({ codexBinary, asOfDate: '2026-09-20' })).asOfDate, '2026-09-20');
  assert.equal((await readAccountTokenUsage({ codexBinary, asOfDate: '2026-09-23' })).asOfDate, '2026-09-20');
  assert.equal((await readAccountTokenUsage({ codexBinary, asOfDate: '2026-09-18' })).asOfDate, '2026-09-18');
  await assert.rejects(readAccountTokenUsage({ codexBinary, asOfDate: '2026-09-23', exact: true }), /30 entries/);
});

test('English and Korean SVGs share verified values, layout, and theme opacity', () => {
  const english = renderActivitySvg(activity());
  const korean = renderActivitySvg(activity(), 'ko');
  for (const value of ['41.13B', '1.07B', '16h 35m', '35d', 'Daily account tokens']) assert.match(english, new RegExp(value.replace('.', '\\.')));
  for (const value of ['411.27억', '10.68억', '16시간 35분', '일별 계정 토큰']) assert.match(korean, new RegExp(value.replace('.', '\\.')));
  for (const svg of [english, korean]) {
    assert.match(svg, /width="900" height="410"/);
    assert.match(svg, /fill-opacity:\.02/);
    assert.match(svg, /fill-opacity:\.36/);
    assert.doesNotMatch(svg, /Unavailable|Not observed|Plugin|Skill|Analytics/);
  }
});

test('config contains only App Server runtime and publisher fields', () => {
  const root = path.join(os.tmpdir(), 'profile-config');
  assert.deepEqual(parseConfig(config(root)), config(root));
  assert.throws(() => parseConfig({ ...config(root), unexpected: null }), /keys/);
});

test('publication output accepts only the Codex files, the workflow files and README blocks', () => {
  const codex = ['metrics/codex-activity.json', 'assets/codex-activity.svg', 'assets/codex-activity-ko.svg'];
  assert.doesNotThrow(() => assertAllowedPaths(codex));
  assert.doesNotThrow(() => assertAllowedPaths([...codex, ...WORKFLOW_PATHS, 'README.md']));
  assert.throws(() => assertAllowedPaths(['metrics/unexpected.json']), /allowlist/);
  assert.throws(() => assertAllowedPaths(['docs/profile-activity.md']), /allowlist/);
  const only = (names) => Object.fromEntries(names.map((name) => [name, 'x']));
  assert.deepEqual(expectedPaths(only(codex)), [...codex].sort());
  assert.throws(() => expectedPaths(only([...codex, WORKFLOW_PATHS[0]]), { 'README.md': (t) => t }), /generated paths/, 'workflow files come all together');
  assert.throws(() => expectedPaths(only([...codex, ...WORKFLOW_PATHS])), /generated paths/, 'workflow files need the README transform');
  assert.throws(() => expectedPaths(only(codex), { 'README.md': (t) => t }), /generated paths/);
  assert.throws(() => expectedPaths(only(codex), { 'docs/x.md': (t) => t }), /generated paths/);
});

test('publisher lock permits one concurrent writer', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-lock-'));
  let release;
  const first = withPublisherLock(root, () => new Promise((resolve) => { release = resolve; }));
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await withPublisherLock(root, async () => ({ status: 'unexpected' })), { status: 'skipped-lock' });
  release({ status: 'done' });
  assert.deepEqual(await first, { status: 'done' });
});

test('atomic writes refuse a symlink target', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-write-'));
  const outside = path.join(root, 'outside');
  await writeFile(outside, 'keep');
  await symlink(outside, path.join(root, 'target'));
  await assert.rejects(atomicWrite(path.join(root, 'target'), 'changed', root), /regular file/);
  assert.equal(await readFile(outside, 'utf8'), 'keep');
});

test('runtime manifest rejects changed source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-runtime-'));
  await writeFile(path.join(root, 'runtime.mjs'), 'export default 1;\n');
  const digest = createHash('sha256').update('export default 1;\n').digest('hex');
  await verifyRuntimeManifest(root, { 'runtime.mjs': digest });
  await writeFile(path.join(root, 'runtime.mjs'), 'export default 2;\n');
  await assert.rejects(verifyRuntimeManifest(root, { 'runtime.mjs': digest }), /digest/);
});

test('committed runtime installs and removes through its verified receipt', async () => {
  const repo = path.resolve(import.meta.dirname, '../..');
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-install-'));
  const stateDir = path.join(root, 'state');
  const configFile = path.join(root, 'config.json');
  const sourceCommit = (await run('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' })).stdout.trim();
  const remote = (await run('git', ['-C', repo, 'remote', 'get-url', '--push', 'origin'], { encoding: 'utf8' })).stdout.trim();
  const hooksPath = (await run('git', ['-C', repo, 'config', '--get', 'core.hooksPath'], { encoding: 'utf8' }).catch(() => ({ stdout: '' }))).stdout.trim();
  await writeFile(configFile, stableJson({ schemaVersion: 2, codexBinary: process.execPath, stateDir, runtimeDir: path.join(root, 'runtimes'), runtimeManifest: {}, timezone: 'Asia/Seoul', publisher: { repoDir: repo, remote, branch: 'main', candidateRoot: path.join(root, 'candidates'), retryLimit: 0, hooksPath, hooksManifest: {} } }));
  const installer = path.join(repo, 'scripts/profile-activity/install-local.mjs');
  assert.match((await run(process.execPath, [installer, '--apply', '--config', configFile, '--source-commit', sourceCommit], { encoding: 'utf8' })).stdout, /runtime-installed/);
  const installedConfig = path.join(stateDir, 'installed-config.json');
  assert.match((await run(process.execPath, [installer, '--remove', '--config', installedConfig], { encoding: 'utf8' })).stdout, /runtime-removed/);
});

test('installed execution accepts only terminal run statuses', () => {
  assert.deepEqual(parseRunOutput('{"at":"2026-12-23T00:00:05.000Z","status":"no-op"}'), { at: '2026-12-23T00:00:05.000Z', status: 'no-op' });
  assert.deepEqual(parseRunOutput('{"at":"2026-12-23T00:00:05.000Z","status":"published","commit":"0123456789012345678901234567890123456789"}'), { at: '2026-12-23T00:00:05.000Z', status: 'published', commit: '0123456789012345678901234567890123456789' });
  assert.throws(() => parseRunOutput('{"status":"awaiting-source"}'), /status/);
  assert.equal(failureEvidence({ stage: 'run', error: new Error('account token usage unavailable') }).errorClass, 'validation');
});

test('failure evidence carries a time and a fixed reason code, never free text', () => {
  const reason = (message) => failureEvidence({ stage: 'run', error: new Error(message) }).reason;
  assert.equal(reason('days must contain 30 entries'), 'usage-days-incomplete');
  assert.equal(reason('invalid summary.currentStreakDays'), 'usage-summary-currentStreakDays');
  assert.equal(reason('account token usage timed out'), 'usage-timeout');
  assert.equal(reason('account token usage rejected'), 'usage-rejected');
  assert.equal(reason('Git hooks changed'), 'git-hooks-changed');
  assert.equal(reason('open /Users/someone/secret'), 'unclassified');
  const evidence = failureEvidence({ stage: 'run', error: new Error('open /Users/someone/secret'), exitCode: 1 });
  assert.doesNotMatch(JSON.stringify(evidence), /someone/);
  assert.match(evidence.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.deepEqual(parseRunFailure(JSON.stringify(evidence)), evidence);
  assert.throws(() => parseRunFailure(JSON.stringify({ ...evidence, reason: '/Users/someone' })), /run failure/);
});

test('installed execution preserves sanitized child failure evidence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'profile-execution-'));
  const stateDir = path.join(root, 'state');
  const runtimeDir = path.join(root, 'runtime');
  const receiptFile = path.join(stateDir, 'installation-receipt.json');
  const evidence = { at: '2026-12-23T00:00:05.000Z', status: 'error', stage: 'run', reason: 'usage-days-incomplete', exitCode: 1, signal: null, errorClass: 'validation', stderrClass: 'validation-rejected', stateChanged: false };
  await mkdir(stateDir);
  await mkdir(runtimeDir);
  await writeFile(path.join(runtimeDir, 'cli.mjs'), `process.stderr.write(${JSON.stringify(`${JSON.stringify(evidence)}\n`)}); process.exitCode = 1;\n`);
  await writeFile(receiptFile, stableJson({ schemaVersion: 2, nodeBinary: process.execPath, runtimeDir, stateDir }));
  assert.throws(() => runInstalled(receiptFile), (error) => {
    assert.deepEqual(error.evidence, evidence);
    return true;
  });
});

test('publisher updates only generated files from the newest remote branch', async () => {
  const fixture = await repository();
  const value = activity();
  const generated = { 'metrics/codex-activity.json': stableJson(value), 'assets/codex-activity.svg': renderActivitySvg(value), 'assets/codex-activity-ko.svg': renderActivitySvg(value, 'ko') };
  const result = await publishGenerated({ stateDir: path.join(fixture.root, 'state'), publisher: { repoDir: fixture.repo, remote: fixture.remote, branch: 'main', candidateRoot: path.join(fixture.root, 'candidates'), retryLimit: 0, hooksPath: fixture.hooks, hooksManifest: {} } }, generated);
  assert.equal(result.status, 'published');
  assert.equal((await run('git', ['--git-dir', fixture.remote, 'show', 'main:README.md'], { encoding: 'utf8' })).stdout, 'keep\n');
  assert.deepEqual(JSON.parse((await run('git', ['--git-dir', fixture.remote, 'show', 'main:metrics/codex-activity.json'], { encoding: 'utf8' })).stdout), value);
});

test('tracked public artifacts match the renderer and contain no legacy fields', async () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const value = parsePublicActivity(JSON.parse(await readFile(path.join(root, 'metrics/codex-activity.json'), 'utf8')));
  assert.equal(await readFile(path.join(root, 'assets/codex-activity.svg'), 'utf8'), renderActivitySvg(value));
  assert.equal(await readFile(path.join(root, 'assets/codex-activity-ko.svg'), 'utf8'), renderActivitySvg(value, 'ko'));
  assert.doesNotMatch(stableJson(value), /PRIVATE_CANARY/);
});

test('publisher changes README only inside agent workflow blocks', async () => {
  const fixture = await repository();
  const readme = '# Me\n\nhand written\n\n<!-- agent-workflow:notes:start -->\nold\n<!-- agent-workflow:notes:end -->\n';
  await writeFile(path.join(fixture.repo, 'README.md'), readme);
  await run('git', ['-C', fixture.repo, 'commit', '-qam', 'markers']);
  await run('git', ['-C', fixture.repo, 'push', '-q', 'origin', 'main']);
  const value = activity();
  const generated = { 'metrics/codex-activity.json': stableJson(value), 'assets/codex-activity.svg': renderActivitySvg(value), 'assets/codex-activity-ko.svg': renderActivitySvg(value, 'ko') };
  for (const name of WORKFLOW_PATHS) generated[name] = `${name}\n`;
  const config = { stateDir: path.join(fixture.root, 'state'), publisher: { repoDir: fixture.repo, remote: fixture.remote, branch: 'main', candidateRoot: path.join(fixture.root, 'candidates'), retryLimit: 0, hooksPath: fixture.hooks, hooksManifest: {} } };
  const result = await publishGenerated(config, generated, { transforms: { 'README.md': (text) => text.replace('\nold\n', '\nnew\n') } });
  assert.equal(result.status, 'published');
  const show = async (file) => (await run('git', ['--git-dir', fixture.remote, 'show', `main:${file}`], { encoding: 'utf8' })).stdout;
  assert.equal(await show('README.md'), readme.replace('\nold\n', '\nnew\n'));
  assert.equal(await show('metrics/agent-workflow.json'), 'metrics/agent-workflow.json\n');
  await assert.rejects(publishGenerated(config, generated, { transforms: { 'README.md': (text) => text.replace('hand written', 'changed') } }), /publish candidate failed/);
  assert.equal(await show('README.md'), readme.replace('\nold\n', '\nnew\n'), 'an edit outside the blocks never reaches the remote');
});

test('config accepts an optional workflow section and validates it', () => {
  const root = path.join(os.tmpdir(), 'profile-config');
  const workflow = { dataRepo: { dir: path.join(root, 'data'), remote: 'https://github.com/x/y.git', branch: 'main' }, expectedDevices: ['d-0123abcd'], outcomes: false };
  assert.deepEqual(parseConfig({ ...config(root), workflow }).workflow, workflow);
  assert.throws(() => parseConfig({ ...config(root), workflow: { ...workflow, expectedDevices: ['macbook'] } }), /expectedDevices/);
  assert.throws(() => parseConfig({ ...config(root), workflow: { ...workflow, dataRepo: { ...workflow.dataRepo, dir: 'relative' } } }), /dataRepo/);
});
