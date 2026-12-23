import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { addDays, parseDate, parsePublicActivity } from './contract.mjs';

const SUMMARY_KEYS = ['lifetimeTokens', 'peakDailyTokens', 'longestRunningTurnSec', 'currentStreakDays', 'longestStreakDays'];

function count(value, name) {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid ${name}`);
  return value;
}

function reportedDays(result) {
  if (!result || typeof result !== 'object' || !result.summary || !Array.isArray(result.dailyUsageBuckets)) throw new Error('account token usage unavailable');
  const days = new Map();
  for (const day of result.dailyUsageBuckets) {
    const date = parseDate(day?.startDate, 'usage day');
    if (days.has(date)) throw new Error('account token usage repeated a day');
    days.set(date, day.tokens);
  }
  return days;
}

// The App Server omits days without usage. A missing day counts as zero only when a later day is already
// reported; a missing newest day may just be late, so it stays missing and fails the 30-day check.
export function sanitizeAccountUsageResponse(result, window) {
  const reported = reportedDays(result);
  const dates = [...reported.keys()].sort();
  if (dates.length > 0 && dates[0] > window.from) throw new Error('account token usage truncated');
  const newest = dates.at(-1);
  const summary = Object.fromEntries(SUMMARY_KEYS.map((key) => [key, count(result.summary[key], key)]));
  const days = [];
  for (let date = window.from; date <= window.to && date <= newest; date = addDays(date, 1)) {
    days.push({ date, tokens: reported.has(date) ? count(reported.get(date), 'daily tokens') : 0 });
  }
  return parsePublicActivity({ schemaVersion: 6, metricScope: 'codex-account-token-activity', timezone: 'Asia/Seoul', window, asOfDate: window.to, summary, days });
}

// Without `exact`, the window ends at the newest reported day when `asOfDate` has not been reported yet.
function activityFor(result, asOfDate, exact) {
  const newest = [...reportedDays(result).keys()].sort().at(-1);
  const to = !exact && newest && newest < asOfDate ? newest : asOfDate;
  return sanitizeAccountUsageResponse(result, { from: addDays(to, -29), to });
}

export function readAccountTokenUsage({ codexBinary, asOfDate, exact = false, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(codexBinary, ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = readline.createInterface({ input: child.stdout });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('account token usage timed out')), timeoutMs);
    child.once('error', () => finish(new Error('account token usage failed')));
    child.once('exit', (code) => { if (!settled) finish(new Error(`account token usage exited ${code}`)); });
    lines.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id !== 7) return;
      if (message.error) return finish(new Error('account token usage rejected'));
      try { finish(null, activityFor(message.result, asOfDate, exact)); }
      catch (error) { finish(error); }
    });
    child.stdin.write(`${JSON.stringify({ method: 'initialize', id: 0, params: { clientInfo: { name: 'profile_activity', title: 'Profile Activity', version: '1.0.0' } } })}\n${JSON.stringify({ method: 'initialized', params: {} })}\n${JSON.stringify({ method: 'account/usage/read', id: 7 })}\n`);
  });
}
