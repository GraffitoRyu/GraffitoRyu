// Uploads validated device summaries to the private data repository.
// Only devices/<slot>/<date>.json may change; never force-pushes; one rebase retry on a rejected push.
import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { stableJson } from './contract.mjs';
import { atomicWrite } from './storage.mjs';
import { parseDeviceSummary } from './workflow-contract.mjs';

const run = promisify(execFile);

async function git(repo, args) {
  const { stdout } = await run('git', ['-C', repo, ...args], { encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  return stdout.trim();
}

// Network steps retry with a pause: a laptop waking at 08:00 may not have a working network yet.
const NETWORK_RETRY_MS = [30_000, 90_000];
export async function withRetry(action, delays = NETWORK_RETRY_MS) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await action();
    } catch (error) {
      if (attempt >= delays.length) throw error;
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
}

export function summaryPath(slot, date) {
  return `devices/${slot}/${date}.json`;
}

export function assertDevicePaths(paths, slot) {
  const allowed = new RegExp(`^devices/${slot}/\\d{4}-\\d{2}-\\d{2}\\.json$`);
  for (const item of paths) if (!allowed.test(item)) throw new Error('unexpected data repository path');
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function prepareClone({ dir, remote, branch }) {
  if (!(await exists(path.join(dir, '.git')))) {
    await withRetry(() => run('git', ['clone', '--quiet', remote, dir], { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }));
  }
  if ((await git(dir, ['remote', 'get-url', 'origin'])) !== remote) throw new Error('data repository remote mismatch');
  if (await git(dir, ['status', '--porcelain'])) throw new Error('data repository clone is not clean');
  const remoteHasBranch = Boolean(await withRetry(() => git(dir, ['ls-remote', '--heads', 'origin', branch])));
  if (remoteHasBranch) {
    await withRetry(() => git(dir, ['fetch', '--quiet', 'origin', branch]));
    await git(dir, ['checkout', '--quiet', '-B', branch, `origin/${branch}`]);
  } else {
    // Empty repository: start the branch locally; the first push creates it.
    const hasCommit = await git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']).then(() => true, () => false);
    if (!hasCommit) await git(dir, ['checkout', '--quiet', '--orphan', branch]);
  }
  return remoteHasBranch;
}

// summaries: { [date]: device summary }. Returns { status, changed: [paths] } without exposing local paths.
export async function uploadSummaries(dataRepo, slot, summaries, { dryRun = false } = {}) {
  const documents = Object.entries(summaries).map(([date, summary]) => {
    const parsed = parseDeviceSummary(summary);
    if (parsed.date !== date || parsed.deviceSlot !== slot) throw new Error('summary identity mismatch');
    return [summaryPath(slot, date), stableJson(parsed)];
  });
  assertDevicePaths(documents.map(([relative]) => relative), slot);

  await prepareClone(dataRepo);
  const changed = [];
  for (const [relative, text] of documents) {
    const file = path.join(dataRepo.dir, relative);
    const current = await readFile(file, 'utf8').catch(() => null);
    if (current !== text) changed.push(relative);
  }
  if (changed.length === 0) return { status: 'no-op', changed };
  if (dryRun) return { status: 'dry-run', changed };

  for (const [relative, text] of documents) if (changed.includes(relative)) await atomicWrite(path.join(dataRepo.dir, relative), text, dataRepo.dir);
  await git(dataRepo.dir, ['add', '--', `devices/${slot}`]);
  const staged = (await git(dataRepo.dir, ['diff', '--cached', '--name-only'])).split('\n').filter(Boolean);
  assertDevicePaths(staged, slot);
  const dates = documents.map(([relative]) => path.basename(relative, '.json')).sort();
  await git(dataRepo.dir, ['commit', '--quiet', '-m', `chore(data): ${slot} ${dates[0]}..${dates.at(-1)}`]);
  assertDevicePaths((await git(dataRepo.dir, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'])).split('\n').filter(Boolean), slot);
  try {
    await git(dataRepo.dir, ['push', '--quiet', 'origin', `HEAD:refs/heads/${dataRepo.branch}`]);
  } catch {
    // Another device pushed first. Its paths never overlap ours, so a rebase cannot conflict.
    await withRetry(() => git(dataRepo.dir, ['fetch', '--quiet', 'origin', dataRepo.branch]));
    try {
      await git(dataRepo.dir, ['rebase', '--quiet', `origin/${dataRepo.branch}`]);
    } catch (error) {
      await git(dataRepo.dir, ['rebase', '--abort']).catch(() => {});
      throw error;
    }
    await withRetry(() => git(dataRepo.dir, ['push', '--quiet', 'origin', `HEAD:refs/heads/${dataRepo.branch}`]));
  }
  return { status: 'uploaded', changed, commit: await git(dataRepo.dir, ['rev-parse', 'HEAD']) };
}
