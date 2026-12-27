#!/usr/bin/env node
// Installs the agent workflow device collector: a content-addressed runtime copy from an exact commit,
// the device config, an HMAC key, and a LaunchAgent that retries hourly until the day is done.
//   node scripts/profile-activity/install-collector.mjs --config <device-config.json> --runtime-root <dir> --source-commit <sha> [--hour 8] [--minute 0] [--no-schedule]
import { randomBytes, createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stableJson } from './contract.mjs';
import { sourcePackage } from './install-local.mjs';
import { installLaunchAgent, jobPath, launchAgentPlist } from './launch-agent.mjs';
import { verifyRuntimeManifest } from './publish.mjs';
import { parseDeviceConfig, readHmacKey } from './workflow-collect.mjs';

export const COLLECTOR_LABEL = 'com.graffitoryu.agent-workflow-collector';

export function collectorPlist({ nodeBinary, runtimeDir, configFile, ...schedule }) {
  return launchAgentPlist({ ...schedule, label: COLLECTOR_LABEL, args: [nodeBinary, path.join(runtimeDir, 'workflow-device.mjs'), 'run', '--config', configFile, '--daily'] });
}

async function exists(file) {
  try { await lstat(file); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function flag(args, name, fallback = null) {
  const index = args.indexOf(name);
  return index < 0 ? fallback : args[index + 1];
}

function integer(value, min, max, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`invalid ${name}`);
  return number;
}

async function main() {
  const args = process.argv.slice(2);
  const configArg = flag(args, '--config');
  const runtimeRoot = flag(args, '--runtime-root');
  const commit = flag(args, '--source-commit');
  if (!configArg || !runtimeRoot || !path.isAbsolute(runtimeRoot) || !commit) throw new Error('usage');
  const hour = integer(flag(args, '--hour', '8'), 0, 23, 'hour');
  const minute = integer(flag(args, '--minute', '0'), 0, 59, 'minute');
  const configText = await readFile(configArg, 'utf8');
  const config = parseDeviceConfig(JSON.parse(configText));

  const { files, manifest, sourceCommit } = await sourcePackage(commit);
  const runtimeDigest = createHash('sha256').update(stableJson(manifest)).digest('hex');
  const runtimeDir = path.join(runtimeRoot, runtimeDigest);
  if (!(await exists(runtimeDir))) {
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 });
    for (const name of Object.keys(manifest)) await writeFile(path.join(runtimeDir, name), files[name], { flag: 'wx', mode: 0o600 });
    await writeFile(path.join(runtimeDir, 'manifest.json'), stableJson(manifest), { flag: 'wx', mode: 0o600 });
  }
  await verifyRuntimeManifest(runtimeDir, manifest);

  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  const configFile = path.join(config.stateDir, 'device-config.json');
  await writeFile(configFile, configText, { mode: 0o600 });
  let keyCreated = false;
  if (!(await exists(config.hmacKeyFile))) {
    await writeFile(config.hmacKeyFile, `${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
    keyCreated = true;
  }
  await readHmacKey(config.hmacKeyFile);
  await writeFile(path.join(config.stateDir, 'collector-receipt.json'), stableJson({ schemaVersion: 1, sourceCommit, runtimeDir, runtimeDigest, nodeBinary: process.execPath }), { mode: 0o600 });

  let schedule = 'not-installed';
  if (!args.includes('--no-schedule')) {
    await installLaunchAgent(COLLECTOR_LABEL, collectorPlist({ nodeBinary: process.execPath, runtimeDir, configFile, logFile: path.join(config.stateDir, 'collector.log'), hour, minute, pathEnv: await jobPath(['git']) }));
    schedule = `daily ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} local, then hourly until done`;
  }
  process.stdout.write(stableJson({ status: 'collector-installed', deviceSlot: config.deviceSlot, runtimeDigest, keyCreated, schedule }));
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify({ status: 'error', message: String(error?.message ?? error).slice(0, 200) })}\n`);
    process.exitCode = 1;
  });
}
