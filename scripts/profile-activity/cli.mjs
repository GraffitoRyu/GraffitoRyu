#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let addDays;
let failureEvidence;
let latestCompleteKstDate;
let parseDate;
let publishGenerated;
let readAccountTokenUsage;
let readConfig;
let renderActivitySvg;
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
  ({ addDays, latestCompleteKstDate, parseDate, stableJson } = await import('./contract.mjs'));
  ({ failureEvidence } = await import('./execution.mjs'));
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
  return { configFile: rest[configIndex + 1], dryRun: rest.includes('--dry-run'), asOfDate: dateIndex < 0 ? null : parseDate(rest[dateIndex + 1]) };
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
    stateDir: config.stateDir,
    asOfDate,
    expectedDevices: config.workflow.expectedDevices,
    outcomes: config.workflow.outcomes,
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

async function main() {
  await verifyBeforeImport(process.argv.slice(2));
  await loadRuntime();
  const args = argumentsFor(process.argv.slice(2));
  const config = await readConfig(args.configFile);
  // The account usage API can lag by a day. Without an explicit --as-of, fall back once to the day before
  // so the daily run still publishes a complete 30-day window.
  const read = (date) => readAccountTokenUsage({ codexBinary: config.codexBinary, window: { from: addDays(date, -29), to: date } });
  let asOfDate = args.asOfDate ?? latestCompleteKstDate();
  let activity;
  try {
    activity = await read(asOfDate);
  } catch (error) {
    if (args.asOfDate || !/30 entries/.test(error?.message ?? '')) throw error;
    asOfDate = addDays(asOfDate, -1);
    activity = await read(asOfDate);
  }
  const generated = {
    'metrics/codex-activity.json': stableJson(activity),
    'assets/codex-activity.svg': renderActivitySvg(activity),
    'assets/codex-activity-ko.svg': renderActivitySvg(activity, 'ko'),
  };
  let transforms = {};
  if (config.workflow) {
    try {
      const workflow = await workflowOutputs(config, activity, asOfDate);
      Object.assign(generated, workflow.generated);
      transforms = workflow.transforms;
      await recordWorkflowStatus(config, { status: 'built', ...workflow.diagnostics });
    } catch (error) {
      await recordWorkflowStatus(config, { status: 'skipped', reason: String(error?.message ?? error).slice(0, 120) });
    }
  }
  process.stdout.write(stableJson(await publishGenerated(config, generated, { dryRun: args.dryRun, transforms })));
}

main().catch((error) => {
  const evidence = failureEvidence
    ? failureEvidence({ stage: 'run', error, stateChanged: 'unknown', exitCode: 1 })
    : { status: 'error', stage: 'startup', exitCode: 1, signal: null, errorClass: 'integrity', stderrClass: 'integrity-rejected', stateChanged: false };
  process.stderr.write(`${JSON.stringify(evidence)}\n`);
  process.exitCode = 1;
});
