#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function exactKeys(value, expected, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid ${name}`);
  if (Object.keys(value).sort().join(',') !== [...expected].sort().join(',')) throw new Error(`invalid ${name} keys`);
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// Error messages are mapped to these fixed codes; the message itself is never logged.
const REASONS = [
  [/^days must contain 30 entries$/, 'usage-days-incomplete'],
  [/^days must be contiguous$/, 'usage-days-not-contiguous'],
  [/^peak daily tokens mismatch$/, 'usage-peak-mismatch'],
  [/^account token usage unavailable$/, 'usage-unavailable'],
  [/^account token usage truncated$/, 'usage-truncated'],
  [/^account token usage repeated a day$/, 'usage-day-repeated'],
  [/^account token usage timed out$/, 'usage-timeout'],
  [/^account token usage rejected$/, 'usage-rejected'],
  [/^account token usage failed$/, 'usage-spawn-failed'],
  [/^account token usage exited /, 'usage-process-exited'],
  [/^invalid (?:usage day|daily tokens|day\.tokens)$/, 'usage-day-invalid'],
  ...['lifetimeTokens', 'peakDailyTokens', 'longestRunningTurnSec', 'currentStreakDays', 'longestStreakDays'].map((key) => [new RegExp(`^invalid (?:summary\\.)?${key}$`), `usage-summary-${key}`]),
  [/^Git hooks changed$/, 'git-hooks-changed'],
  [/^publisher remote mismatch$/, 'publisher-remote-mismatch'],
  [/^publish path outside allowlist$/, 'publish-path-refused'],
  [/^publish candidate failed$/, 'publish-candidate-failed'],
  [/^publish failed after candidate commit$/, 'publish-after-commit-failed'],
];
const REASON_CODES = new Set([...REASONS.map(([, code]) => code), 'unclassified']);

function reasonCode(message) {
  return REASONS.find(([pattern]) => pattern.test(message ?? ''))?.[1] ?? 'unclassified';
}

// Failures before anything could be published. The rest (after a candidate commit, a changed hook or remote, anything
// unknown) wait for the next day or a person.
const RETRYABLE = new Set(['usage-rejected', 'usage-timeout', 'usage-spawn-failed', 'usage-process-exited', 'usage-unavailable', 'publish-candidate-failed']);
export function isRetryable(error) {
  return RETRYABLE.has(reasonCode(error?.message));
}

export function parseRunOutput(text) {
  const value = JSON.parse(text);
  if (value?.status === 'published') {
    exactKeys(value, ['at', 'status', 'commit'], 'run result');
    if (!TIMESTAMP.test(value.at)) throw new Error('invalid run time');
    if (!/^[0-9a-f]{40}$/.test(value.commit)) throw new Error('invalid publication commit');
    return value;
  }
  if (!['no-op', 'skipped-lock'].includes(value?.status)) throw new Error('invalid run status');
  exactKeys(value, ['at', 'status'], 'run result');
  if (!TIMESTAMP.test(value.at)) throw new Error('invalid run time');
  return value;
}

export function parseRunFailure(text) {
  const value = JSON.parse(text);
  exactKeys(value, ['at', 'status', 'stage', 'reason', 'exitCode', 'signal', 'errorClass', 'stderrClass', 'stateChanged'], 'run failure');
  if (value.status !== 'error' || value.stage !== 'run') throw new Error('invalid run failure');
  if (!TIMESTAMP.test(value.at) || !REASON_CODES.has(value.reason)) throw new Error('invalid run failure');
  if (value.exitCode !== null && !Number.isSafeInteger(value.exitCode)) throw new Error('invalid run failure');
  if (value.signal !== null && typeof value.signal !== 'string') throw new Error('invalid run failure');
  if (!['permission', 'validation', 'integrity', 'execution'].includes(value.errorClass)) throw new Error('invalid run failure');
  if (!['permission-denied', 'validation-rejected', 'integrity-rejected', 'execution-failed'].includes(value.stderrClass)) throw new Error('invalid run failure');
  if (![true, false, 'unknown'].includes(value.stateChanged)) throw new Error('invalid run failure');
  return value;
}

export function failureEvidence({ stage, error, stateChanged = 'unknown', exitCode = error?.status ?? null, signal = error?.signal ?? null }) {
  const permission = ['EACCES', 'EPERM'].includes(error?.code);
  const validation = !permission && /invalid|usage|mismatch|conflict|schema|required|refused|unavailable/i.test(error?.message ?? '');
  const integrity = !permission && !validation && /runtime|manifest|receipt|repository|remote|hook|allowlist/i.test(error?.message ?? '');
  const errorClass = permission ? 'permission' : validation ? 'validation' : integrity ? 'integrity' : 'execution';
  const stderrClass = permission ? 'permission-denied' : validation ? 'validation-rejected' : integrity ? 'integrity-rejected' : 'execution-failed';
  return { at: new Date().toISOString(), status: 'error', stage, reason: reasonCode(error?.message), exitCode: Number.isSafeInteger(exitCode) ? exitCode : null, signal: typeof signal === 'string' ? signal : null, errorClass, stderrClass, stateChanged };
}

function installedPaths(receiptFile) {
  const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
  if (receipt.schemaVersion !== 2 || typeof receipt.nodeBinary !== 'string' || !path.isAbsolute(receipt.nodeBinary) || typeof receipt.runtimeDir !== 'string' || !path.isAbsolute(receipt.runtimeDir) || typeof receipt.stateDir !== 'string' || !path.isAbsolute(receipt.stateDir)) throw new Error('invalid receipt');
  if (realpathSync(receiptFile) !== path.join(realpathSync(receipt.stateDir), 'installation-receipt.json')) throw new Error('invalid receipt path');
  return { nodeBinary: receipt.nodeBinary, cli: path.join(receipt.runtimeDir, 'cli.mjs'), config: path.join(receipt.stateDir, 'installed-config.json') };
}

export function runInstalled(receiptFile) {
  const paths = installedPaths(receiptFile);
  try {
    return parseRunOutput(execFileSync(paths.nodeBinary, [paths.cli, 'run', '--config', paths.config], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 2 * 1024 * 1024 }));
  } catch (error) {
    const failure = new Error('profile activity run failed');
    try { failure.evidence = parseRunFailure(error.stderr); }
    catch { failure.evidence = failureEvidence({ stage: 'run', error, stateChanged: 'unknown' }); }
    throw failure;
  }
}

function main() {
  const [command, flag, receiptFile, ...extra] = process.argv.slice(2);
  if (command !== 'run' || flag !== '--receipt' || !receiptFile || extra.length) throw new Error('usage');
  process.stdout.write(`${JSON.stringify(runInstalled(receiptFile))}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try { main(); }
  catch (error) {
    process.stderr.write(`${JSON.stringify(error.evidence ?? failureEvidence({ stage: 'run', error, stateChanged: 'unknown', exitCode: 1 }))}\n`);
    process.exitCode = 1;
  }
}
