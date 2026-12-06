// Agent PR outcomes from GitHub: state, lead time and reverts within 14 days of merge.
// Finished PRs (merged or closed, revert window passed) are cached and never fetched again.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { atomicWrite } from './storage.mjs';

const run = promisify(execFile);
const REF = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)#(\d+)$/;
const DAY = 24 * 3600 * 1000;
export const REVERT_WINDOW_DAYS = 14;

async function ghApi(endpoint) {
  const { stdout } = await run('gh', ['api', '-H', 'Accept: application/vnd.github+json', endpoint], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

// Default GitHub client through the authenticated gh CLI. Tests inject their own.
export const githubClient = {
  async pull(owner, repo, number) {
    return ghApi(`repos/${owner}/${repo}/pulls/${number}`);
  },
  async commits(owner, repo, branch, since, until) {
    return ghApi(`repos/${owner}/${repo}/commits?sha=${encodeURIComponent(branch)}&since=${since}&until=${until}&per_page=100`);
  },
};

function isReverting(message, title, number) {
  if (typeof message !== 'string') return false;
  const head = message.split('\n')[0];
  return head === `Revert "${title}"` || head.startsWith(`Revert "${title}" (#`) || new RegExp(`^Revert .*#${number}\\b`).test(head);
}

export async function fetchOutcome(ref, client = githubClient, now = Date.now()) {
  const match = REF.exec(ref);
  if (!match) throw new Error('invalid PR ref');
  const [, owner, repo, number] = match;
  const pr = await client.pull(owner, repo, Number(number));
  const outcome = {
    state: pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open',
    createdAt: pr.created_at,
    mergedAt: pr.merged_at ?? null,
    reverted: false,
    final: false,
  };
  if (outcome.state === 'merged') {
    const mergedMillis = Date.parse(pr.merged_at);
    const untilMillis = Math.min(now, mergedMillis + REVERT_WINDOW_DAYS * DAY);
    const commits = await client.commits(owner, repo, pr.base?.ref ?? 'main', pr.merged_at, new Date(untilMillis).toISOString());
    outcome.reverted = commits.some((commit) => isReverting(commit?.commit?.message, pr.title, number));
    outcome.final = outcome.reverted || now >= mergedMillis + REVERT_WINDOW_DAYS * DAY;
  } else if (outcome.state === 'closed') {
    outcome.final = true;
  }
  return outcome;
}

export async function readOutcomeCache(file) {
  try {
    const cache = JSON.parse(await readFile(file, 'utf8'));
    if (cache.schemaVersion !== 1 || !cache.prs || typeof cache.prs !== 'object') throw new Error('invalid outcome cache');
    return cache;
  } catch (error) {
    if (error.code === 'ENOENT') return { schemaVersion: 1, prs: {} };
    throw error;
  }
}

// Returns { outcomes: { [ref]: outcome }, failed: count }. A PR that cannot be read is left out, not guessed.
export async function resolveOutcomes(refs, { cacheFile, cacheScope, client = githubClient, now = Date.now() }) {
  const cache = await readOutcomeCache(cacheFile);
  const outcomes = {};
  let failed = 0;
  for (const ref of [...new Set(refs)].sort()) {
    const cached = cache.prs[ref];
    if (cached?.final) {
      outcomes[ref] = cached;
      continue;
    }
    try {
      outcomes[ref] = await fetchOutcome(ref, client, now);
      cache.prs[ref] = outcomes[ref];
    } catch {
      failed += 1;
    }
  }
  await atomicWrite(cacheFile, cache, cacheScope);
  return { outcomes, failed };
}

export function summarizeOutcomes(outcomes) {
  const values = Object.values(outcomes);
  const merged = values.filter((outcome) => outcome.state === 'merged');
  const closed = values.filter((outcome) => outcome.state === 'closed');
  const leadHours = merged.map((outcome) => (Date.parse(outcome.mergedAt) - Date.parse(outcome.createdAt)) / 3600000).filter(Number.isFinite).sort((a, b) => a - b);
  const median = leadHours.length === 0 ? null : leadHours.length % 2 ? leadHours[(leadHours.length - 1) / 2] : (leadHours[leadHours.length / 2 - 1] + leadHours[leadHours.length / 2]) / 2;
  return {
    total: values.length,
    merged: merged.length,
    closed: closed.length,
    open: values.length - merged.length - closed.length,
    reverted: merged.filter((outcome) => outcome.reverted).length,
    medianLeadTimeHours: median,
  };
}
