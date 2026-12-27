#!/usr/bin/env node
// Device entry point: collect local agent logs and upload numbers-only daily summaries to the private data repo.
//   node workflow-device.mjs run --config <device-config.json> [--dry-run] [--as-of YYYY-MM-DD] [--daily]
// --daily is the scheduled form: it tries again every hour until the day is done (daily-run.mjs).
import { readFile } from 'node:fs/promises';
import { latestCompleteKstDate, parseDate, stableJson } from './contract.mjs';
import { runDaily } from './daily-run.mjs';
import { collectDevice, collectionWindow, parseDeviceConfig, readCollectorState, readHmacKey, settledDate, writeCollectorState } from './workflow-collect.mjs';
import { uploadSummaries } from './workflow-upload.mjs';

function argumentsFor(argv) {
  const [command, ...rest] = argv;
  const configIndex = rest.indexOf('--config');
  if (command !== 'run' || configIndex < 0 || !rest[configIndex + 1]) throw new Error('usage');
  const dateIndex = rest.indexOf('--as-of');
  return { configFile: rest[configIndex + 1], dryRun: rest.includes('--dry-run'), daily: rest.includes('--daily'), asOfDate: dateIndex < 0 ? null : parseDate(rest[dateIndex + 1]) };
}

async function collect(args, config) {
  const hmacKey = await readHmacKey(config.hmacKeyFile);
  const asOfDate = args.asOfDate ?? latestCompleteKstDate();
  const state = await readCollectorState(config.stateDir);
  const window = collectionWindow({ asOfDate, state, backfillDays: config.backfillDays, recomputeDays: config.recomputeDays });
  const { summaries, stats } = await collectDevice(config, hmacKey, window);
  const upload = await uploadSummaries(config.dataRepo, config.deviceSlot, summaries, { dryRun: args.dryRun });
  if (!args.dryRun) await writeCollectorState(config.stateDir, settledDate(asOfDate, stats.withheld));
  // A withheld day is a failed run for that day: the numbers of the other days are uploaded, and the exit code says so.
  // Reading the same log again would withhold it again, so the day is settled but not good.
  return { good: stats.withheld.length === 0, settled: true, output: { at: new Date().toISOString(), status: upload.status, window, changed: upload.changed.length, ...stats } };
}

async function main() {
  const args = argumentsFor(process.argv.slice(2));
  const config = parseDeviceConfig(JSON.parse(await readFile(args.configFile, 'utf8')));
  const result = args.daily ? await runDaily({ stateDir: config.stateDir, attempt: () => collect(args, config) }) : await collect(args, config);
  if (result === null) return;
  if (!result.good) process.exitCode = 1;
  process.stdout.write(stableJson(result.output));
}

main().catch((error) => {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), status: 'error', message: String(error?.message ?? error).slice(0, 200) })}\n`);
  process.exitCode = 1;
});
