// Merged agent PRs, as one count. The publisher lists the user's own merged PRs and counts those whose body carries the
// credit line an agent writes when it opens a PR. Devices collect nothing about PRs, and no repository name, PR number or
// body text is stored or published.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const PAGE = 100;
const SEARCH_LIMIT = 1000; // GitHub search returns no more than this
const AGENT_CREDIT = /Generated with \[?(?:Claude Code|Codex)|Co-Authored-By: (?:Claude|Codex)/i;

// Default client through the authenticated gh CLI. Tests inject their own.
export async function githubSearch(query, page) {
  const { stdout } = await run('gh', ['api', '-X', 'GET', 'search/issues', '-f', `q=${query}`, '-F', `per_page=${PAGE}`, '-F', `page=${page}`], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function countMergedPulls(window, client = githubSearch) {
  const query = `is:pr is:merged author:@me merged:${window.from}T00:00:00+09:00..${window.to}T23:59:59+09:00`;
  const seen = new Map();
  for (let page = 1; ; page += 1) {
    const { total_count: total, incomplete_results: incomplete, items } = await client(query, page);
    if (incomplete || !Array.isArray(items) || !Number.isSafeInteger(total) || total > SEARCH_LIMIT) throw new Error('merged PR list incomplete');
    for (const item of items) seen.set(`${item.repository_url}#${item.number}`, AGENT_CREDIT.test(item.body ?? ''));
    if (seen.size >= total) break;
    if (items.length === 0) throw new Error('merged PR list incomplete');
  }
  return [...seen.values()].filter(Boolean).length;
}
