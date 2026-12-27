import test from 'node:test';
import { RULES_VERSION } from '../../scripts/profile-activity/workflow-classify.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addDays, stableJson } from '../../scripts/profile-activity/contract.mjs';
import { buildWorkflowMetrics } from '../../scripts/profile-activity/workflow-build.mjs';
import { mergeSummaries, readDeviceSummaries } from '../../scripts/profile-activity/workflow-merge.mjs';
import { countMergedPulls } from '../../scripts/profile-activity/workflow-pulls.mjs';
import { MIN_SAMPLE, parsePublicWorkflow, rate } from '../../scripts/profile-activity/workflow-public.mjs';

const A = 'd-aaaaaaaa';
const B = 'd-bbbbbbbb';
const hash = (n) => n.toString(16).padStart(24, '0');

function source({ sessions = [hash(1)], total = 10, change = 5, contextFirst = 5, asks = 1, usage = { input: 100, cacheRead: 90, output: 10 } } = {}) {
  return {
    sessions,
    turns: { total, change, contextFirst, planned: 1, skillGuided: 1 },
    handoffs: { made: 2, checked: 1 },
    verify: { test: 3, typeLint: 2, build: 0, runtime: 1, review: 1 },
    decide: { asks, interventions: 1 },
    lines: { added: 10, removed: 2 },
    usage: { ...usage, source: 'local-log' },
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

// Stands in for the GitHub search of the user's own merged PRs: one array of [ref, body] per page.
const CREDIT = 'Fix\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)';
const search = (pages, extra = {}) => {
  const queries = [];
  const client = async (query, page) => {
    queries.push(query);
    return { total_count: pages.flat().length, incomplete_results: false, items: (pages[page - 1] ?? []).map(([ref, body]) => ({ repository_url: `https://api.github.com/repos/${ref.split('#')[0]}`, number: Number(ref.split('#')[1]), body })), ...extra };
  };
  return { client, queries };
};

test('countMergedPulls counts the own merged PRs an agent opened, across pages', async () => {
  const mine = Array.from({ length: 130 }, (_, index) => [`o/r#${index + 1}`, index % 2 ? CREDIT : null]);
  mine[0][1] = 'Generated with Codex';
  mine[2][1] = 'I asked Claude Code about this, then wrote it myself';
  const { client, queries } = search([mine.slice(0, 100), mine.slice(100)]);
  assert.equal(await countMergedPulls(window, client), 66);
  assert.equal(queries.length, 2);
  assert.match(queries[0], /is:merged author:@me merged:2026-11-06T00:00:00\+09:00\.\.2026-12-05T23:59:59\+09:00/);
});

test('countMergedPulls refuses an incomplete answer instead of counting too few', async () => {
  await assert.rejects(countMergedPulls(window, search([[['o/r#1', CREDIT]]], { incomplete_results: true }).client), /incomplete/);
  await assert.rejects(countMergedPulls(window, search([[['o/r#1', CREDIT]]], { total_count: 5 }).client), /incomplete/);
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
    entries.push(summary(B, date, { 'claude-code': source({ sessions: [hash(100 + index)] }) }, [task(1000 + index, index < 20 ? 'passed' : 'knownFailures', index < 2)]));
  }
  const dataDir = await dataRepo(entries);
  const { client } = search([[['GraffitoRyu/x#3', CREDIT], ['GraffitoRyu/x#4', '']]]);
  const { metrics, diagnostics } = await buildWorkflowMetrics({ dataDir, asOfDate: window.to, expectedDevices: [A, B], client });
  assert.equal(diagnostics.devices, 2);
  assert.equal(metrics.coverage, 'complete');
  assert.equal(metrics.summary.turns, 450);
  assert.deepEqual(metrics.closedTasks, { passed: 20, knownFailures: 10, failed: 0, unchecked: 0, noProductChange: 0, built: 2 });
  assert.deepEqual(metrics.summary.handoffs, { made: 90, checked: 45 });
  assert.deepEqual(metrics.bySource.codex.handoffs, { made: 30, checked: 15 });
  assert.deepEqual(metrics.summary.decisionPoints, { per10Turns: 1, n: 450, sources: ['claude-code', 'codex'] });
  assert.deepEqual(metrics.bySource.codex.decisionPoints, { per10Turns: 1, n: 150 });
  assert.equal(metrics.summary.mergedPrs, 1, 'a PR without an agent credit is not counted');
  assert.equal(diagnostics.latestMissing, 0);
  assert.equal(metrics.days.length, 30);
  const text = JSON.stringify(metrics);
  for (const forbidden of ['GraffitoRyu', A, B, hash(1), hash(1000)]) assert.equal(text.includes(forbidden), false, forbidden);
  assert.deepEqual(parsePublicWorkflow(JSON.parse(text)), metrics);
});

test('buildWorkflowMetrics fails rather than publishing a wrong PR count, and leaves it out when told to', async () => {
  const dataDir = await dataRepo([summary(A, window.to, { codex: source() })]);
  const broken = async () => { throw new Error('offline'); };
  await assert.rejects(buildWorkflowMetrics({ dataDir, asOfDate: window.to, expectedDevices: [], client: broken }), /offline/);
  const { metrics } = await buildWorkflowMetrics({ dataDir, asOfDate: window.to, expectedDevices: [], pulls: false, client: broken });
  assert.equal(metrics.summary.mergedPrs, null);
});

test('buildWorkflowMetrics reports how many expected devices still miss the newest day', async () => {
  const dataDir = await dataRepo([summary(A, window.to), summary(B, addDays(window.to, -1))]);
  const { diagnostics } = await buildWorkflowMetrics({ dataDir, asOfDate: window.to, expectedDevices: [A, B], pulls: false });
  assert.equal(diagnostics.latestMissing, 1);
});

test('parsePublicWorkflow rejects extra fields and inconsistent rates', async () => {
  const dataDir = await dataRepo([summary(A, window.to, { codex: source({ total: 30, change: 25, contextFirst: 25 }) })]);
  const { metrics } = await buildWorkflowMetrics({ dataDir, asOfDate: window.to, expectedDevices: [], pulls: false });
  assert.throws(() => parsePublicWorkflow({ ...metrics, deviceCount: 2 }), /keys/);
  const hidden = structuredClone(metrics);
  hidden.summary.planned = { rate: 0.5, n: 3 };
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
