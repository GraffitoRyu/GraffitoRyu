import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { atomicWrite, prepareWriteTarget } from './storage.mjs';
import { assertOnlyBlocksChanged } from './workflow-readme.mjs';

const run = promisify(execFile);
export const CODEX_PATHS = ['assets/codex-activity.svg', 'assets/codex-activity-ko.svg', 'metrics/codex-activity.json'];
export const WORKFLOW_PATHS = [
  'metrics/agent-workflow.json',
  'assets/agent-workflow-summary.svg', 'assets/agent-workflow-stages.svg', 'assets/agent-workflow-daily.svg',
  'assets/agent-workflow-summary-narrow.svg', 'assets/agent-workflow-stages-narrow.svg', 'assets/agent-workflow-daily-narrow.svg',
];
// README.md is written only through a block transform, and only text between agent-workflow markers may change.
export const README_PATH = 'README.md';
export const GENERATED_PATHS = [...CODEX_PATHS, ...WORKFLOW_PATHS, README_PATH];

async function git(repo, args) {
  const { stdout } = await run('git', ['-C', repo, ...args], { encoding: 'utf8' });
  return stdout.trim();
}

export async function capturePublisherHooks(repo) {
  const configured = await git(repo, ['rev-parse', '--git-path', 'hooks']);
  const root = path.isAbsolute(configured) ? configured : path.resolve(repo, configured);
  let rootInfo;
  try {
    rootInfo = await lstat(root);
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) throw new Error('invalid Git hooks directory');
  const manifest = {};
  async function visit(directory, prefix = '') {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const file = path.join(directory, entry.name);
      const info = await lstat(file);
      if (info.isSymbolicLink()) throw new Error('Git hook symlink refused');
      if (info.isDirectory()) await visit(file, relative);
      else if (info.isFile()) manifest[relative] = { digest: createHash('sha256').update(await readFile(file)).digest('hex'), mode: info.mode & 0o777 };
      else throw new Error('invalid Git hook entry');
    }
  }
  await visit(root);
  return manifest;
}

export async function verifyPublisherHooks(repo, expected) {
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) throw new Error('Git hooks manifest required');
  const actual = await capturePublisherHooks(repo);
  const names = Object.keys(actual).sort();
  const expectedNames = Object.keys(expected).sort();
  if (names.length !== expectedNames.length || names.some((name, index) => name !== expectedNames[index])) throw new Error('Git hooks changed');
  for (const name of names) {
    if (actual[name].digest !== expected[name]?.digest || actual[name].mode !== expected[name]?.mode) throw new Error('Git hooks changed');
  }
}

export async function withPublisherLock(lockRoot, action) {
  const lock = path.join(lockRoot, 'publisher.lock');
  await mkdir(lockRoot, { recursive: true, mode: 0o700 });
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') return { status: 'skipped-lock' };
    throw error;
  }
  try {
    await writeFile(path.join(lock, 'owner'), `${process.pid}\n`, { mode: 0o600 });
    return await action();
  } finally {
    await rm(lock, { recursive: true });
  }
}

export function assertAllowedPaths(paths) {
  const unique = [...new Set(paths)].sort();
  if (unique.some((item) => !GENERATED_PATHS.includes(item))) throw new Error('publish path outside allowlist');
}

export async function verifyRuntimeManifest(runtimeDir, manifest) {
  if (!manifest || Object.keys(manifest).length === 0) throw new Error('runtime manifest required');
  const root = await realpath(runtimeDir);
  for (const [relative, expected] of Object.entries(manifest)) {
    if (path.isAbsolute(relative) || relative.split(path.sep).includes('..') || !/^[0-9a-f]{64}$/.test(expected)) throw new Error('invalid runtime manifest');
    const candidate = path.join(root, relative);
    const info = await lstat(candidate);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('invalid runtime file');
    const file = await realpath(candidate);
    if (!file.startsWith(`${root}${path.sep}`)) throw new Error('runtime path escaped');
    const actual = createHash('sha256').update(await readFile(file)).digest('hex');
    if (actual !== expected) throw new Error('runtime digest mismatch');
  }
}

export async function validatePublisherTarget(config) {
  if (!config.publisher) throw new Error('publisher config required');
  const repo = await realpath(config.publisher.repoDir);
  if (await git(repo, ['rev-parse', '--show-toplevel']) !== repo) throw new Error('invalid publisher repository');
  const remote = await git(repo, ['remote', 'get-url', '--push', 'origin']);
  if (remote !== config.publisher.remote) throw new Error('publisher remote mismatch');
  const hooksPath = await git(repo, ['config', '--get', 'core.hooksPath']).catch(() => '');
  if ((config.publisher.hooksPath ?? '') !== hooksPath) throw new Error('Git hooks changed');
  await verifyPublisherHooks(repo, config.publisher.hooksManifest);
  return repo;
}

// generated: exact file contents (the Codex files, plus either all or none of the workflow files).
// transforms: { 'README.md': (current) => next } for the workflow marker blocks; nothing outside them may change.
export function expectedPaths(generated, transforms = {}) {
  const names = Object.keys(generated ?? {}).sort();
  const withWorkflow = [...CODEX_PATHS, ...WORKFLOW_PATHS].sort();
  if (names.join(',') !== [...CODEX_PATHS].sort().join(',') && names.join(',') !== withWorkflow.join(',')) throw new Error('invalid generated paths');
  const transformNames = Object.keys(transforms ?? {});
  if (transformNames.some((name) => name !== README_PATH) || (transformNames.length > 0 && names.length === CODEX_PATHS.length)) throw new Error('invalid generated paths');
  if (names.length !== CODEX_PATHS.length && transformNames.length === 0) throw new Error('invalid generated paths');
  return [...names, ...transformNames];
}

async function writeGenerated(candidate, generated, transforms) {
  const paths = expectedPaths(generated, transforms);
  for (const relative of paths) await prepareWriteTarget(path.join(candidate, relative), candidate);
  for (const [relative, text] of Object.entries(generated)) await atomicWrite(path.join(candidate, relative), text, candidate);
  for (const [relative, transform] of Object.entries(transforms)) {
    const target = path.join(candidate, relative);
    const before = await readFile(target, 'utf8');
    const after = transform(before);
    assertOnlyBlocksChanged(before, after);
    if (after !== before) await atomicWrite(target, after, candidate);
  }
  return paths;
}

export async function publishGeneratedUnlocked(config, generated, { dryRun = false, transforms = {} } = {}) {
  const repo = await validatePublisherTarget(config);
  if (dryRun) return { status: 'dry-run', paths: expectedPaths(generated, transforms) };
  const attempts = Math.min(3, (config.publisher.retryLimit ?? 2) + 1);
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const candidate = path.join(config.publisher.candidateRoot, `candidate-${randomUUID()}`);
    let added = false;
    let committed = false;
    try {
      await verifyPublisherHooks(repo, config.publisher.hooksManifest);
      await git(repo, ['fetch', 'origin', config.publisher.branch]);
      await verifyPublisherHooks(repo, config.publisher.hooksManifest);
      await git(repo, ['worktree', 'add', '--detach', candidate, `origin/${config.publisher.branch}`]);
      added = true;
      const paths = await writeGenerated(candidate, generated, transforms);
      await git(candidate, ['add', '--', ...paths]);
      const staged = (await git(candidate, ['diff', '--cached', '--name-only'])).split('\n').filter(Boolean);
      assertAllowedPaths(staged);
      if (staged.length === 0) {
        await git(repo, ['worktree', 'remove', candidate]);
        added = false;
        return { status: 'no-op' };
      }
      await verifyPublisherHooks(repo, config.publisher.hooksManifest);
      await git(candidate, ['commit', '-m', 'chore(profile): refresh activity metrics']);
      committed = true;
      const commit = await git(candidate, ['rev-parse', 'HEAD']);
      assertAllowedPaths((await git(candidate, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'])).split('\n').filter(Boolean));
      await verifyPublisherHooks(repo, config.publisher.hooksManifest);
      await git(candidate, ['push', 'origin', `HEAD:refs/heads/${config.publisher.branch}`]);
      await verifyPublisherHooks(repo, config.publisher.hooksManifest);
      await git(candidate, ['fetch', 'origin', config.publisher.branch]);
      await git(candidate, ['merge-base', '--is-ancestor', commit, `origin/${config.publisher.branch}`]);
      await git(repo, ['worktree', 'remove', candidate]);
      added = false;
      return { status: 'published', commit };
    } catch (error) {
      lastError = new Error(committed ? 'publish failed after candidate commit' : 'publish candidate failed');
    } finally {
      if (added) await git(repo, ['worktree', 'remove', '--force', candidate]).catch(() => {});
    }
  }
  throw lastError;
}

export async function publishGenerated(config, generated, options = {}) {
  if (options.dryRun) return publishGeneratedUnlocked(config, generated, options);
  return withPublisherLock(config.stateDir, () => publishGeneratedUnlocked(config, generated, options));
}
