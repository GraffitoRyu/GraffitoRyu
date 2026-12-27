#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let failureEvidence;
let isRetryable;
let latestCompleteKstDate;
let parseDate;
let publishGenerated;
let readAccountTokenUsage;
let readConfig;
let renderActivitySvg;
let runDaily;
let stableJson;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

async function verifyBeforeImport(argv) {
  const configIndex = argv.indexOf('--config');
  if (configIndex < 0 || !argv[configIndex + 1]) throw new Error('usage');
  const configFile = path.resolve(argv[configIndex + 1]);
  const configText = await readFile(configFile, 'utf8');
  const config = JSON.parse(configText);
  const manifest = config.runtimeManifest;
  const names = manifest && typeof manifest === 'object' && !Array.isArray(manifest) ? Object.keys(manifest).sort() : [];
  if (names.length === 0) {
    if (!argv.includes('--dry-run')) throw new Error('installed runtime manifest required');
    return;
  }
  const runtimeDir = path.dirname(fileURLToPath(import.meta.url));
  const runtimeNames = (await readdir(runtimeDir)).filter((name) => name.endsWith('.mjs')).sort();
  if (names.length !== runtimeNames.length || names.some((name, index) => name !== runtimeNames[index])) throw new Error('incomplete runtime manifest');
  for (const name of names) {
    if (path.basename(name) !== name || !/^[0-9a-f]{64}$/.test(manifest[name])) throw new Error('invalid runtime manifest');
    const file = path.join(runtimeDir, name);
    const info = await lstat(file);
    if (info.isSymbolicLink() || !info.isFile() || sha256(await readFile(file)) !== manifest[name]) throw new Error('runtime digest mismatch');
  }
  const stateDir = path.resolve(config.stateDir);
  if (configFile !== path.join(stateDir, 'installed-config.json') || await realpath(config.runtimeDir) !== runtimeDir) throw new Error('installed runtime path mismatch');
  const receipt = JSON.parse(await readFile(path.join(stateDir, 'installation-receipt.json'), 'utf8'));
  const manifestDigest = sha256(`${JSON.stringify(manifest, null, 2)}\n`);
  if (receipt.schemaVersion !== 2 || receipt.stateDir !== stateDir || receipt.runtimeDir !== config.runtimeDir || receipt.runtimeDigest !== manifestDigest || receipt.installedConfigDigest !== sha256(configText) || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(receipt.sourceCommit)) throw new Error('installation receipt mismatch');
}

async function loadRuntime() {
  ({ latestCompleteKstDate, parseDate, stableJson } = await import('./contract.mjs'));
  ({ failureEvidence, isRetryable } = await import('./execution.mjs'));
  ({ runDaily } = await import('./daily-run.mjs'));
  ({ readAccountTokenUsage } = await import('./app-server-usage.mjs'));
  ({ readConfig } = await import('./config.mjs'));
  ({ publishGenerated } = await import('./publish.mjs'));
  ({ renderActivitySvg } = await import('./render.mjs'));
}

function argumentsFor(argv) {
  const [command, ...rest] = argv;
  const configIndex = rest.indexOf('--config');
  if (command !== 'run' || configIndex < 0 || !rest[configIndex + 1]) throw new Error('usage');
  const dateIndex = rest.indexOf('--as-of');
  return { configFile: rest[configIndex + 1], dryRun: rest.includes('--dry-run'), daily: rest.includes('--daily'), asOfDate: dateIndex < 0 ? null : parseDate(rest[dateIndex + 1]) };
}

// Agent workflow section: merge device summaries from the private data repository, render the section
// images and README blocks. Any failure leaves the section untouched so the Codex files still publish.
async function workflowOutputs(config, activity, asOfDate) {
  const { prepareClone } = await import('./workflow-upload.mjs');
  const { buildWorkflowMetrics } = await import('./workflow-build.mjs');
  const { renderSectionSvgs } = await import('./workflow-render.mjs');
  const { renderFragments, ASSET_NAMES, NARROW_ASSET_NAMES } = await import('./workflow-markdown.mjs');
  const { replaceBlocks } = await import('./workflow-readme.mjs');
  await prepareClone(config.workflow.dataRepo);
  const { metrics, diagnostics } = await buildWorkflowMetrics({
    dataDir: config.workflow.dataRepo.dir,
    asOfDate,
    expectedDevices: config.workflow.expectedDevices,
    pulls: config.workflow.outcomes,
    usageOverrides: { codex: Object.fromEntries(activity.days.map((day) => [day.date, day.tokens])) },
  });
  if (diagnostics.summaries === 0) throw new Error('workflow data unavailable');
  const generated = { 'metrics/agent-workflow.json': stableJson(metrics) };
  for (const [variant, names] of [['wide', ASSET_NAMES], ['narrow', NARROW_ASSET_NAMES]]) {
    for (const [section, svg] of Object.entries(renderSectionSvgs(metrics, { variant }))) generated[`assets/${names[section]}`] = svg;
  }
  const fragments = renderFragments(metrics);
  return { generated, transforms: { 'README.md': (text) => replaceBlocks(text, fragments).text }, diagnostics };
}

async function recordWorkflowStatus(config, status) {
  const { atomicWrite } = await import('./storage.mjs');
  await atomicWrite(path.join(config.stateDir, 'workflow-status.json'), stableJson({ at: new Date().toISOString(), ...status }), config.stateDir);
}

// good: every expected device has reported yesterday and the section was built. Otherwise a later run can still improve it.
async function publish(args, config) {
  const latest = args.asOfDate ?? latestCompleteKstDate();
  // The account usage API can lag and omits idle days. Without an explicit --as-of, the Codex window ends at the
  // newest reported day so the daily run still publishes a complete 30-day window.
  const activity = await readAccountTokenUsage({ codexBinary: config.codexBinary, asOfDate: latest, exact: args.asOfDate !== null });
  const generated = {
    'metrics/codex-activity.json': stableJson(activity),
    'assets/codex-activity.svg': renderActivitySvg(activity),
    'assets/codex-activity-ko.svg': renderActivitySvg(activity, 'ko'),
  };
  let transforms = {};
  let good = true;
  if (config.workflow) {
    try {
      // The workflow window follows the calendar, not Codex usage: days without Codex must not freeze the section.
      const workflow = await workflowOutputs(config, activity, latest);
      Object.assign(generated, workflow.generated);
      transforms = workflow.transforms;
      good = workflow.diagnostics.latestMissing === 0;
      await recordWorkflowStatus(config, { status: 'built', ...workflow.diagnostics });
    } catch (error) {
      good = false;
      await recordWorkflowStatus(config, { status: 'skipped', reason: String(error?.message ?? error).slice(0, 120) });
    }
  }
  const result = await publishGenerated(config, generated, { dryRun: args.dryRun, transforms });
  return { good: good && ['published', 'no-op'].includes(result.status), settled: false, output: { at: new Date().toISOString(), ...result } };
}

async function main() {
  await verifyBeforeImport(process.argv.slice(2));
  await loadRuntime();
  const args = argumentsFor(process.argv.slice(2));
  const config = await readConfig(args.configFile);
  // --daily is the scheduled form: it tries again every hour until the day is done (daily-run.mjs).
  const result = args.daily ? await runDaily({ stateDir: config.stateDir, attempt: () => publish(args, config), retryable: isRetryable }) : await publish(args, config);
  if (result !== null) process.stdout.write(stableJson(result.output));
}

main().catch((error) => {
  const evidence = failureEvidence
    ? failureEvidence({ stage: 'run', error, stateChanged: 'unknown', exitCode: 1 })
    : { at: new Date().toISOString(), status: 'error', stage: 'startup', reason: 'startup-integrity', exitCode: 1, signal: null, errorClass: 'integrity', stderrClass: 'integrity-rejected', stateChanged: false };
  process.stderr.write(`${JSON.stringify(evidence)}\n`);
  process.exitCode = 1;
});
