#!/usr/bin/env node
// Publisher side: private data repository → validated public agent workflow metrics (JSON on stdout).
//   node workflow-build.mjs run --data-dir <dir> --devices d-xxxxxxxx,d-yyyyyyyy [--as-of YYYY-MM-DD] [--no-pulls]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays, latestCompleteKstDate, parseDate, stableJson } from './contract.mjs';
import { DEVICE_SLOT } from './workflow-contract.mjs';
import { mergeSummaries, readDeviceSummaries } from './workflow-merge.mjs';
import { buildPublicMetrics } from './workflow-public.mjs';
import { countMergedPulls, githubSearch } from './workflow-pulls.mjs';

// pulls: count merged agent PRs on GitHub, or leave that count out.
export async function buildWorkflowMetrics({ dataDir, asOfDate, expectedDevices, pulls = true, client = githubSearch, usageOverrides = {} }) {
  const window = { from: addDays(asOfDate, -29), to: asOfDate };
  const summaries = await readDeviceSummaries(dataDir, window);
  const { merged, closed, coverage, latestMissing, overlaps } = mergeSummaries(summaries, { window, expectedDevices });
  // A failed lookup fails the build: the section keeps its last values and the next run tries again.
  const mergedPrs = pulls ? await countMergedPulls(window, client) : null;
  const metrics = buildPublicMetrics({ merged, closed, window, coverage, mergedPrs, usageOverrides });
  return { metrics, diagnostics: { devices: new Set(summaries.map((summary) => summary.deviceSlot)).size, summaries: summaries.length, latestMissing, overlaps } };
}

function argumentsFor(argv) {
  const [command, ...rest] = argv;
  const value = (flag) => {
    const index = rest.indexOf(flag);
    return index < 0 ? null : rest[index + 1];
  };
  const dataDir = value('--data-dir');
  const devices = (value('--devices') ?? '').split(',').filter(Boolean);
  if (command !== 'run' || !dataDir || !path.isAbsolute(dataDir) || devices.some((slot) => !DEVICE_SLOT.test(slot))) throw new Error('usage');
  const asOf = value('--as-of');
  return { dataDir, pulls: !rest.includes('--no-pulls'), expectedDevices: devices, asOfDate: asOf ? parseDate(asOf) : latestCompleteKstDate() };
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
