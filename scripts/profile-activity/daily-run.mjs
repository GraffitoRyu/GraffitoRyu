// One result per day from a job that starts every hour. A laptop is often asleep at the planned time and wakes for a few
// seconds without a network, so a failed run is tried again later the same day; a finished day is not run twice.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { addDays, latestCompleteKstDate, parseDate } from './contract.mjs';
import { atomicWrite } from './storage.mjs';

const run = promisify(execFile);
const STATE_FILE = 'daily-run.json';
const EVENING = 18; // from this hour on, a bad day is unlikely to turn good

async function readState(stateDir) {
  try {
    const { settledOn, goodOn, alertedOn } = JSON.parse(await readFile(path.join(stateDir, STATE_FILE), 'utf8'));
    return { settledOn: settledOn && parseDate(settledOn), goodOn: goodOn && parseDate(goodOn), alertedOn: alertedOn && parseDate(alertedOn) };
  } catch (error) {
    if (error.code === 'ENOENT') return { settledOn: null, goodOn: null, alertedOn: null };
    throw error;
  }
}

export async function notifyMac(days) {
  const text = `프로필 지표가 ${days}일째 정상으로 갱신되지 않았습니다.`;
  await run('/usr/bin/osascript', ['-e', `display notification "${text}" with title "Profile activity"`]);
}

// attempt() returns { good, settled, ... }: good means today's data is complete, settled means another run today cannot
// improve it. Returns null without running when today is already settled, and rethrows the failure of attempt().
export async function runDaily({ stateDir, attempt, retryable = () => true, notify = notifyMac, now = new Date() }) {
  const today = addDays(latestCompleteKstDate(now), 1);
  const state = await readState(stateDir);
  if (state.settledOn === today) return null;
  let result;
  let failure;
  try {
    result = await attempt();
  } catch (error) {
    failure = error;
  }
  const good = !failure && result.good;
  const settled = good || (failure ? !retryable(failure) : result.settled);
  const next = { settledOn: settled ? today : state.settledOn, goodOn: good ? today : state.goodOn ?? addDays(today, -1), alertedOn: state.alertedOn };
  const badDays = Math.round((Date.parse(today) - Date.parse(next.goodOn)) / 86_400_000);
  const dayIsLost = settled || (now.getUTCHours() + 9) % 24 >= EVENING;
  if (!good && next.alertedOn !== today && (badDays > 2 || (badDays === 2 && dayIsLost))) {
    next.alertedOn = today;
    await notify(badDays).catch(() => {});
  }
  await atomicWrite(path.join(stateDir, STATE_FILE), next, stateDir);
  if (failure) throw failure;
  return result;
}
