import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runDaily } from '../../scripts/profile-activity/daily-run.mjs';
import { isRetryable } from '../../scripts/profile-activity/execution.mjs';
import { launchAgentPlist } from '../../scripts/profile-activity/launch-agent.mjs';

const at = (day, hour) => new Date(`2026-12-${day}T${String(hour).padStart(2, '0')}:00:00+09:00`);

async function job() {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'daily-run-'));
  const alerts = [];
  let calls = 0;
  return {
    alerts,
    calls: () => calls,
    run: (now, result, options = {}) => runDaily({ stateDir, now, notify: async (days) => { alerts.push(days); }, attempt: async () => { calls += 1; if (result instanceof Error) throw result; return result; }, ...options }),
  };
}
const GOOD = { good: true, settled: true };

test('a failed run is tried again the same day, and a finished day is not run twice', async () => {
  const j = await job();
  await assert.rejects(j.run(at(25, 8), new Error('offline')), /offline/);
  assert.deepEqual(await j.run(at(25, 9), GOOD), GOOD);
  assert.equal(await j.run(at(25, 10), GOOD), null);
  assert.equal(j.calls(), 2);
  assert.deepEqual(await j.run(at(26, 8), GOOD), GOOD, 'the next day runs again');
});

test('a run that finished without good data keeps trying unless it says the day is settled', async () => {
  const j = await job();
  await j.run(at(25, 9), { good: false, settled: false });
  await j.run(at(25, 10), { good: false, settled: true });
  assert.equal(await j.run(at(25, 11), GOOD), null);
  assert.equal(j.calls(), 2);
});

test('a failure that must not be repeated stops for the day and runs again the next day', async () => {
  const j = await job();
  await assert.rejects(j.run(at(25, 9), new Error('hooks'), { retryable: () => false }));
  assert.equal(await j.run(at(25, 10), GOOD), null);
  assert.deepEqual(await j.run(at(26, 9), GOOD), GOOD);
});

test('two failed days in a row raise one alert a day, one bad day none', async () => {
  const j = await job();
  const offline = new Error('offline');
  await j.run(at(24, 9), GOOD);
  await assert.rejects(j.run(at(25, 22), offline));
  await assert.rejects(j.run(at(26, 9), offline));
  assert.deepEqual(j.alerts, [], 'the second day may still succeed');
  await assert.rejects(j.run(at(26, 18), offline));
  await assert.rejects(j.run(at(26, 19), offline));
  assert.deepEqual(j.alerts, [2]);
  await assert.rejects(j.run(at(27, 9), offline));
  assert.deepEqual(j.alerts, [2, 3]);
  await j.run(at(27, 10), GOOD);
  await assert.rejects(j.run(at(28, 20), offline));
  assert.deepEqual(j.alerts, [2, 3], 'a good day starts the count again');
});

test('a failing alert never hides the original failure', async () => {
  const j = await job();
  await j.run(at(20, 9), GOOD);
  await assert.rejects(j.run(at(26, 20), new Error('offline'), { notify: async () => { throw new Error('no display'); } }), /offline/);
});

test('only failures before anything was published are repeated on their own', () => {
  for (const message of ['account token usage rejected', 'account token usage timed out', 'account token usage failed', 'publish candidate failed']) assert.equal(isRetryable(new Error(message)), true, message);
  for (const message of ['publish failed after candidate commit', 'Git hooks changed', 'publisher remote mismatch', 'publish path outside allowlist', 'something new']) assert.equal(isRetryable(new Error(message)), false, message);
});

test('the LaunchAgent starts every hour until the end of the day', () => {
  const plist = launchAgentPlist({ label: 'com.example.job', args: ['/node', '/rt/a&b/x.mjs', 'run', '--daily'], logFile: '/state/x.log', hour: 20, minute: 15, pathEnv: '/usr/bin' });
  assert.deepEqual([...plist.matchAll(/<key>Hour<\/key><integer>(\d+)<\/integer><key>Minute<\/key><integer>(\d+)<\/integer>/g)].map((match) => [Number(match[1]), Number(match[2])]), [[20, 15], [21, 15], [22, 15], [23, 15]]);
  assert.match(plist, /<string>\/rt\/a&amp;b\/x\.mjs<\/string>/);
  assert.match(plist, /<string>--daily<\/string>/);
});
