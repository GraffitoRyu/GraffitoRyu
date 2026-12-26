import test from 'node:test';
import { RULES_VERSION } from '../../scripts/profile-activity/workflow-classify.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addDays, stableJson } from '../../scripts/profile-activity/contract.mjs';
import { buildWorkflowMetrics } from '../../scripts/profile-activity/workflow-build.mjs';
import { mergeSummaries, readDeviceSummaries } from '../../scripts/profile-activity/workflow-merge.mjs';
import { fetchOutcome, resolveOutcomes, summarizeOutcomes } from '../../scripts/profile-activity/workflow-outcomes.mjs';
import { MIN_SAMPLE, parsePublicWorkflow, rate } from '../../scripts/profile-activity/workflow-public.mjs';

const A = 'd-aaaaaaaa';
const B = 'd-bbbbbbbb';
const hash = (n) => n.toString(16).padStart(24, '0');

function source({ sessions = [hash(1)], total = 10, change = 5, contextFirst = 5, asks = 1, prs = [], usage = { input: 100, cacheRead: 90, output: 10 } } = {}) {
  return {
    sessions,
    turns: { total, change, contextFirst, planned: 1, skillGuided: 1 },
    handoffs: { made: 2, checked: 1 },
    verify: { test: 3, typeLint: 2, build: 0, runtime: 1, review: 1 },
    decide: { asks, interventions: 1 },
    lines: { added: 10, removed: 2 },
    usage: { ...usage, source: 'local-log' },
    prs,
    parse: { totalRecords: 100, unknownRecords: 0 },
  };
}

const summary = (slot, date, sources = {}, closed = []) => ({ schemaVersion: 2, deviceSlot: slot, date, rulesVersion: RULES_VERSION, sources, closed });
const task = (n, outcome = 'passed', built = false) => ({ id: hash(n), outcome, built });

async function dataRepo(entries) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'workflow-data-'));
  for (const entry of entries) {
    await mkdir(path.join(dir, 'devices', entry.deviceSlot), { recursive: true });
    await writeFile(path.join(dir, 'devices', entry.deviceSlot, `${entry.date}.json`), stableJson(entry));
  }
  return dir;
}

const window = { from: '2026-11-06', to: '2026-12-05' };

test('readDeviceSummaries validates files and rejects unexpected entries', async () => {
  const dir = await dataRepo([summary(A, '2026-12-05', { codex: source() }), summary(A, '2026-10-01')]);
  const list = await readDeviceSummaries(dir, window);
  assert.equal(list.length, 1);
  await writeFile(path.join(dir, 'devices', A, 'notes.txt'), 'x');
  await assert.rejects(readDeviceSummaries(dir, window), /unexpected file/);
});

test('mergeSummaries sums distinct devices and keeps the max when sessions overlap', () => {
  const date = '2026-12-05';
  const distinct = mergeSummaries([summary(A, date, { codex: source({ sessions: [hash(1)] }) }), summary(B, date, { codex: source({ sessions: [hash(2)] }) })], { window });
  assert.equal(distinct.merged[date].codex.turns.total, 20);
  assert.equal(distinct.merged[date].codex.sessions, 2);
  assert.equal(distinct.overlaps, 0);
  const overlapping = mergeSummaries([summary(A, date, { codex: source({ sessions: [hash(1)], total: 10 }) }), summary(B, date, { codex: source({ sessions: [hash(1)], total: 12 }) })], { window });
  assert.equal(overlapping.merged[date].codex.turns.total, 12);
  assert.equal(overlapping.overlaps, 1);
});

test('mergeSummaries marks coverage partial when an expected device misses any day of the window', () => {
  const short = { from: '2026-12-03', to: '2026-12-05' };
  const all = ['2026-12-03', '2026-12-04', '2026-12-05'].flatMap((date) => [summary(A, date), summary(B, date)]);
  assert.equal(mergeSummaries(all, { window: short, expectedDevices: [A, B] }).coverage, 'complete');
  assert.equal(mergeSummaries(all.slice(1), { window: short, expectedDevices: [A, B] }).coverage, 'partial', 'a withheld day is not counted as zero');
});

test('mergeSummaries counts an issue once, by its latest close; the worse result wins on the same day', () => {
  const { closed } = mergeSummaries([
    summary(A, '2026-12-03', {}, [task(1, 'failed'), task(2)]),
    summary(A, '2026-12-05', {}, [task(1, 'passed', true)]),
    summary(B, '2026-12-03', {}, [task(2, 'knownFailures'), task(3, 'noProductChange')]),
  ], { window });
  assert.deepEqual(closed, { passed: 1, knownFailures: 1, failed: 0, unchecked: 0, noProductChange: 1, built: 1 });
});

test('mergeSummaries prefers a judged task over one whose work was on another device', () => {
  const { closed } = mergeSummaries([summary(A, '2026-12-05', {}, [task(1, 'noProductChange')]), summary(B, '2026-12-05', {}, [task(1, 'passed')])], { window });
  assert.deepEqual([closed.passed, closed.noProductChange], [1, 0]);
});

function fakeClient(pulls, commits = []) {
  return {
    async pull(owner, repo, number) {
      const pr = pulls[`${owner}/${repo}#${number}`];
      if (!pr) throw new Error('not found');
      return pr;
    },
    async commits() {
      return commits;
    },
  };
}

test('fetchOutcome detects merge state, lead time inputs and reverts', async () => {
  const now = Date.parse('2026-12-06T00:00:00Z');
  const client = fakeClient({
    'o/r#1': { state: 'closed', merged_at: '2026-11-10T10:00:00Z', created_at: '2026-11-10T04:00:00Z', title: 'Add x', base: { ref: 'main' } },
    'o/r#2': { state: 'closed', merged_at: '2026-12-04T10:00:00Z', created_at: '2026-12-04T09:00:00Z', title: 'Add y', base: { ref: 'main' } },
    'o/r#3': { state: 'closed', merged_at: null, created_at: '2026-12-01T00:00:00Z', title: 'Nope' },
    'o/r#4': { state: 'open', merged_at: null, created_at: '2026-12-05T00:00:00Z', title: 'WIP' },
  }, [{ commit: { message: 'Revert "Add x"\n\nThis reverts commit abc.' } }]);
  const first = await fetchOutcome('o/r#1', client, now);
  assert.deepEqual(first, { state: 'merged', createdAt: '2026-11-10T04:00:00Z', mergedAt: '2026-11-10T10:00:00Z', reverted: true, final: true });
  const recent = await fetchOutcome('o/r#2', fakeClient({ 'o/r#2': { state: 'closed', merged_at: '2026-12-04T10:00:00Z', created_at: '2026-12-04T09:00:00Z', title: 'Add y', base: { ref: 'main' } } }), now);
  assert.equal(recent.final, false);
  assert.equal((await fetchOutcome('o/r#3', client, now)).state, 'closed');
  assert.equal((await fetchOutcome('o/r#4', client, now)).final, false);
});

test('resolveOutcomes caches finished PRs and skips unreadable ones', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'workflow-outcomes-'));
  const cacheFile = path.join(dir, 'pr-outcomes.json');
  const client = fakeClient({ 'o/r#3': { state: 'closed', merged_at: null, created_at: '2026-12-01T00:00:00Z', title: 'x' } });
  const first = await resolveOutcomes(['o/r#3', 'o/r#99'], { cacheFile, cacheScope: dir, client });
  assert.equal(first.failed, 1);
  assert.deepEqual(Object.keys(first.outcomes), ['o/r#3']);
  const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
  assert.equal(JSON.stringify(cached).includes('"x"'), false, 'PR titles are not cached');
  const second = await resolveOutcomes(['o/r#3'], { cacheFile, cacheScope: dir, client: fakeClient({}) });
  assert.equal(second.failed, 0);
});

test('summarizeOutcomes computes counts and median lead time', () => {
  const outcomes = {
    a: { state: 'merged', createdAt: '2026-12-01T00:00:00Z', mergedAt: '2026-12-01T02:00:00Z', reverted: false },
    b: { state: 'merged', createdAt: '2026-12-01T00:00:00Z', mergedAt: '2026-12-01T06:00:00Z', reverted: true },
    c: { state: 'closed', createdAt: '2026-12-01T00:00:00Z', mergedAt: null, reverted: false },
  };
  assert.deepEqual(summarizeOutcomes(outcomes), { total: 3, merged: 2, closed: 1, open: 0, reverted: 1, medianLeadTimeHours: 4 });
});

test('rate hides values below the minimum sample', () => {
  assert.deepEqual(rate(5, MIN_SAMPLE - 1), { rate: null, n: MIN_SAMPLE - 1 });
  assert.deepEqual(rate(10, 40), { rate: 0.25, n: 40 });
});

test('buildWorkflowMetrics produces a valid public document from two devices', async () => {
  const entries = [];
  for (let index = 0; index < 30; index += 1) {
    const date = addDays(window.from, index);
    entries.push(summary(A, date, index % 2 ? { codex: source({ sessions: [hash(index)] }) } : {}));
    entries.push(summary(B, date, { 'claude-code': source({ sessions: [hash(100 + index)], prs: index === 3 ? ['GraffitoRyu/x#3'] : [] }) }, [task(1000 + index, index < 20 ? 'passed' : 'knownFailures', index < 2)]));
  }
  const dataDir = await dataRepo(entries);
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'workflow-state-'));
  const client = fakeClient({ 'GraffitoRyu/x#3': { state: 'closed', merged_at: '2026-11-10T10:00:00Z', created_at: '2026-11-10T04:00:00Z', title: 'x', base: { ref: 'main' } } });
  const { metrics, diagnostics } = await buildWorkflowMetrics({ dataDir, stateDir, asOfDate: window.to, expectedDevices: [A, B], client, now: Date.parse('2026-12-06T00:00:00Z') });
  assert.equal(diagnostics.devices, 2);
  assert.equal(metrics.coverage, 'complete');
  assert.equal(metrics.summary.turns, 450);
  assert.deepEqual(metrics.closedTasks, { passed: 20, knownFailures: 10, failed: 0, unchecked: 0, noProductChange: 0, built: 2 });
  assert.deepEqual(metrics.summary.handoffs, { made: 90, checked: 45 });
  assert.deepEqual(metrics.bySource.codex.handoffs, { made: 30, checked: 15 });
  assert.deepEqual(metrics.summary.decisionPoints, { per10Turns: 1, n: 450, sources: ['claude-code', 'codex'] });
  assert.deepEqual(metrics.bySource.codex.decisionPoints, { per10Turns: 1, n: 150 });
  assert.deepEqual(metrics.summary.agentPrs, { merged: 1, closed: 0, open: 0 });
  assert.deepEqual(metrics.summary.mergeRate, { rate: null, n: 1 });
  assert.equal(metrics.summary.medianLeadTimeHours, null, 'lead time needs at least 3 merged PRs');
  assert.equal(metrics.days.length, 30);
  const text = JSON.stringify(metrics);
  for (const forbidden of ['GraffitoRyu', A, B, hash(1), hash(1000)]) assert.equal(text.includes(forbidden), false, forbidden);
  assert.deepEqual(parsePublicWorkflow(JSON.parse(text)), metrics);
});

test('buildWorkflowMetrics marks coverage partial when a PR outcome cannot be read', async () => {
  const dataDir = await dataRepo([summary(A, window.to, { codex: source({ prs: ['GraffitoRyu/x#9'] }) })]);
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'workflow-state-'));
  const { metrics, diagnostics } = await buildWorkflowMetrics({ dataDir, stateDir, asOfDate: window.to, expectedDevices: [], client: fakeClient({}) });
  assert.equal(diagnostics.outcomeFailures, 1);
  assert.equal(metrics.coverage, 'partial');
});

test('parsePublicWorkflow rejects extra fields and inconsistent rates', async () => {
  const dataDir = await dataRepo([summary(A, window.to, { codex: source({ total: 30, change: 25, contextFirst: 25 }) })]);
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'workflow-state-'));
  const { metrics } = await buildWorkflowMetrics({ dataDir, stateDir, asOfDate: window.to, expectedDevices: [], outcomes: false });
  assert.throws(() => parsePublicWorkflow({ ...metrics, deviceCount: 2 }), /keys/);
  const hidden = structuredClone(metrics);
  hidden.summary.contextFirst = { rate: 0.5, n: 3 };
  assert.throws(() => parsePublicWorkflow(hidden), /null exactly/);
  const usage = structuredClone(metrics);
  usage.bySource.codex.usage.source = 'guess';
  assert.throws(() => parsePublicWorkflow(usage), /usage source/);
  const tasks = structuredClone(metrics);
  tasks.closedTasks.built = 1;
  assert.throws(() => parsePublicWorkflow(tasks), /built/, 'more builds than changed tasks');
  tasks.closedTasks = { ...metrics.closedTasks, unread: 1 };
  assert.throws(() => parsePublicWorkflow(tasks), /keys/);
});
