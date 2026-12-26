#!/usr/bin/env node
// Publisher side: private data repository → validated public agent workflow metrics (JSON on stdout).
//   node workflow-build.mjs run --data-dir <dir> --state-dir <dir> --devices d-xxxxxxxx,d-yyyyyyyy [--as-of YYYY-MM-DD] [--no-outcomes]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays, latestCompleteKstDate, parseDate, stableJson } from './contract.mjs';
import { DEVICE_SLOT } from './workflow-contract.mjs';
import { mergeSummaries, readDeviceSummaries } from './workflow-merge.mjs';
import { githubClient, resolveOutcomes, summarizeOutcomes } from './workflow-outcomes.mjs';
import { buildPublicMetrics } from './workflow-public.mjs';

export async function buildWorkflowMetrics({ dataDir, stateDir, asOfDate, expectedDevices, outcomes = true, client = githubClient, now = Date.now(), usageOverrides = {} }) {
  const window = { from: addDays(asOfDate, -29), to: asOfDate };
  const summaries = await readDeviceSummaries(dataDir, window);
  const { merged, closed, coverage, overlaps } = mergeSummaries(summaries, { window, expectedDevices });
  const refs = Object.values(merged).flatMap((bySource) => Object.values(bySource).flatMap((data) => data.prs));
  let resolved = { outcomes: {}, failed: 0 };
  if (outcomes && refs.length > 0) {
    resolved = await resolveOutcomes(refs, { cacheFile: path.join(stateDir, 'pr-outcomes.json'), cacheScope: stateDir, client, now });
  }
  // A PR whose outcome could not be read makes the outcome section incomplete; mark coverage partial rather than guess.
  const finalCoverage = resolved.failed > 0 ? 'partial' : coverage;
  const metrics = buildPublicMetrics({ merged, closed, window, coverage: finalCoverage, outcomes: summarizeOutcomes(resolved.outcomes), usageOverrides });
  return { metrics, diagnostics: { devices: new Set(summaries.map((summary) => summary.deviceSlot)).size, summaries: summaries.length, overlaps, prRefs: refs.length, outcomeFailures: resolved.failed } };
}

function argumentsFor(argv) {
  const [command, ...rest] = argv;
  const value = (flag) => {
    const index = rest.indexOf(flag);
    return index < 0 ? null : rest[index + 1];
  };
  const dataDir = value('--data-dir');
  const stateDir = value('--state-dir');
  const devices = (value('--devices') ?? '').split(',').filter(Boolean);
  if (command !== 'run' || !dataDir || !stateDir || !path.isAbsolute(dataDir) || !path.isAbsolute(stateDir) || devices.some((slot) => !DEVICE_SLOT.test(slot))) throw new Error('usage');
  const asOf = value('--as-of');
  return { dataDir, stateDir, expectedDevices: devices, asOfDate: asOf ? parseDate(asOf) : latestCompleteKstDate(), outcomes: !rest.includes('--no-outcomes') };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  buildWorkflowMetrics(argumentsFor(process.argv.slice(2)))
    .then(({ metrics, diagnostics }) => {
      process.stdout.write(stableJson(metrics));
      process.stderr.write(`${JSON.stringify({ status: 'built', ...diagnostics })}\n`);
    })
    .catch((error) => {
      process.stderr.write(`${JSON.stringify({ status: 'error', message: String(error?.message ?? error).slice(0, 200) })}\n`);
      process.exitCode = 1;
    });
}
