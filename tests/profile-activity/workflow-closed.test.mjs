import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeClosedTasks } from '../../scripts/profile-activity/workflow-closed.mjs';

const KEY = 'k'.repeat(32);
const MIN = 60_000;
const T0 = Date.parse('2026-12-05T01:00:00Z');
const DAY = '2026-12-05';
const edit = (minute, lane = 'app') => ({ k: 'edit', at: T0 + minute * MIN, lane });
const check = (minute, kind, result, extra = {}) => ({ k: 'check', at: T0 + minute * MIN, lane: 'app', kind, result, ...extra });
const close = (minute, issue = 'i1') => ({ k: 'close', at: T0 + minute * MIN, issue });
const mark = (k, minute, extra = {}) => ({ k, at: T0 + minute * MIN, ...extra });
const trace = (events, extra = {}) => ({ source: 'claude-code', session: 's', parent: null, lanes: { app: [] }, refs: [], events, ...extra });
const judge = (traces, window = { from: '2026-12-01', to: '2026-12-10' }) => judgeClosedTasks(Array.isArray(traces) ? traces : [traces], { hmacKey: KEY, ...window });
const outcome = (events, extra) => judge(trace(events, extra)).days[DAY].tasks[0].outcome;

test('a task passed when the checks after its last edit passed', () => {
  assert.equal(outcome([edit(1), check(2, 'test', 'pass'), close(3)]), 'passed');
  assert.equal(outcome([check(0, 'test', 'fail'), edit(1), check(2, 'test', 'pass'), close(3)]), 'passed', 'fixed before closing');
  assert.equal(outcome([edit(1), check(2, 'typeLint', 'fail'), check(3, 'typeLint', 'pass'), close(4)]), 'passed', 'the latest run of a kind decides');
});

test('a task closed on an unexplained failure failed', () => {
  assert.equal(outcome([edit(1), check(2, 'typeLint', 'pass'), check(3, 'test', 'fail'), close(4)]), 'failed');
  assert.equal(outcome([edit(1), check(2, 'test', 'pass'), check(3, 'build', 'fail'), close(4)]), 'failed');
});

test('a remaining failure that was explained as not from this change is a known failure', () => {
  assert.equal(outcome([edit(1), check(2, 'test', 'fail'), mark('explained', 3), close(4)]), 'knownFailures');
  assert.equal(outcome([edit(1), check(2, 'test', 'fail'), close(4), mark('explained', 5), mark('prompt', 6)]), 'knownFailures', 'the closing report counts');
  assert.equal(outcome([edit(1), check(2, 'test', 'fail'), close(4), mark('prompt', 5), mark('explained', 6)]), 'failed', 'a later answer does not');
});

test('a narrow pass does not hide failures left in the widest test run', () => {
  const wide = check(2, 'test', 'fail', { total: 990, failed: 4 });
  const narrow = check(4, 'test', 'pass', { total: 12, failed: 0 });
  assert.equal(outcome([edit(1), wide, edit(3), narrow, mark('explained', 5), close(6)]), 'knownFailures');
  assert.equal(outcome([edit(1), wide, edit(3), check(4, 'test', 'pass', { total: 991, failed: 0 }), mark('explained', 5), close(6)]), 'passed');
});

test('no check after the last edit is unchecked, and a check before it does not count', () => {
  assert.equal(outcome([check(1, 'test', 'pass'), edit(2), close(3)]), 'unchecked');
  assert.equal(outcome([edit(1), close(2), check(3, 'test', 'pass')]), 'unchecked', 'checked only after closing');
});

test('a result that cannot be read is reported, never turned into a value', () => {
  const read = judge(trace([edit(1), check(2, 'test', 'later'), close(3)]));
  assert.equal(read.days[DAY], undefined);
  assert.deepEqual(read.unread, { [DAY]: 1 });
  assert.deepEqual(judge(trace([edit(1), check(2, 'test', 'unread'), check(3, 'test', 'pass'), close(4)])).unread, {});
});

test('a task without a product edit is counted apart', () => {
  assert.equal(outcome([mark('prompt', 1), close(3)]), 'noProductChange');
});

test('work done by another session counts when its folder or its text names the issue', () => {
  const lead = trace([close(9)], { session: 'lead' });
  const worker = trace([edit(1), check(2, 'test', 'pass')], { session: 'w' });
  assert.equal(judge([lead, { ...worker, lanes: { app: ['i1'] } }]).days[DAY].tasks[0].outcome, 'passed');
  assert.equal(judge([lead, { ...worker, refs: ['i1'] }]).days[DAY].tasks[0].outcome, 'passed');
  assert.equal(judge([lead, worker]).days[DAY].tasks[0].outcome, 'noProductChange');
});

test('a subagent works inside its parent session', () => {
  const child = trace([edit(1), check(2, 'test', 'pass')], { session: 'c', parent: 's' });
  assert.equal(judge([trace([close(3)]), child]).days[DAY].tasks[0].outcome, 'passed');
});

test('every repository the task changed must be checked', () => {
  const lib = (event) => ({ ...event, lane: 'lib' });
  assert.equal(outcome([edit(1), lib(edit(1)), check(2, 'test', 'pass'), lib(check(3, 'test', 'fail')), close(4)]), 'failed');
  assert.equal(outcome([edit(1), lib(edit(1)), check(2, 'test', 'pass'), close(4)]), 'unchecked');
  assert.equal(outcome([edit(1), lib(edit(1)), check(2, 'test', 'pass'), lib(check(3, 'test', 'pass')), close(4)]), 'passed');
});

test('build after the last edit is recorded apart from the outcome', () => {
  const build = (events) => judge(trace(events)).days[DAY].tasks[0].built;
  assert.equal(build([edit(1), check(2, 'test', 'pass'), check(3, 'build', 'pass'), close(4)]), true);
  assert.equal(build([edit(1), check(2, 'test', 'pass'), close(4)]), false);
  assert.equal(build([check(0, 'build', 'pass'), edit(1), check(2, 'test', 'pass'), close(4)]), false);
});

test('one issue closed twice in a day counts once, by its last close', () => {
  const { days } = judge(trace([edit(1), check(2, 'test', 'fail'), close(3), edit(30), check(31, 'test', 'pass'), close(32)]));
  assert.deepEqual(days[DAY].tasks.map((task) => task.outcome), ['passed']);
});

test('issues leave as keyed hashes and the window is respected', () => {
  const { days } = judge(trace([edit(1), check(2, 'test', 'pass'), close(3)]));
  assert.match(days[DAY].tasks[0].id, /^[0-9a-f]{24}$/);
  assert.notEqual(days[DAY].tasks[0].id, 'i1');
  assert.deepEqual(judge(trace([edit(1), close(3)]), { from: '2026-12-06', to: '2026-12-10' }).days, {});
});

test('handoffs count on the day they were made; those inside a passed task count as checked on the day it closed', () => {
  const events = [mark('handoff', 0, { count: 2 }), edit(1), check(2, 'test', 'pass'), close(3), mark('handoff', 40, { count: 1 })];
  assert.deepEqual(judge(trace(events)).days[DAY].handoffs, { 'claude-code': { made: 3, checked: 2 } });
  const failed = [mark('handoff', 0, { count: 2 }), edit(1), check(2, 'test', 'fail'), close(3), close(4, 'i2')];
  assert.deepEqual(judge(trace(failed)).days[DAY].handoffs, { 'claude-code': { made: 2, checked: 0 } });
  const batch = [mark('handoff', 0, { count: 2 }), edit(1), check(2, 'test', 'pass'), close(3), close(4, 'i2')];
  assert.deepEqual(judge(trace(batch)).days[DAY].handoffs, { 'claude-code': { made: 2, checked: 2 } }, 'two issues closed together share one handoff');
});

test('a folder that was only tried out, never committed, does not decide a task that committed elsewhere', () => {
  const probe = { ...edit(2), lane: 'probe' };
  const commit = (minute, lane = 'app') => mark('commit', minute, { lane });
  assert.equal(outcome([edit(1), probe, check(3, 'test', 'pass'), commit(4), close(5)]), 'passed');
  assert.equal(outcome([edit(1), probe, check(3, 'test', 'pass'), close(5)]), 'unchecked', 'nothing was committed, so both count');
  assert.equal(outcome([edit(1), probe, check(3, 'test', 'pass'), commit(4), commit(4, 'probe'), close(5)]), 'unchecked');
});

test('a worktree named for another issue that the same session closed belongs to that issue', () => {
  const lanes = { app: [], other: ['i2'] };
  const events = [edit(1), { ...edit(1), lane: 'other' }, check(2, 'test', 'pass'), { ...check(2, 'test', 'fail'), lane: 'other' }, close(4), close(15, 'i2')];
  assert.deepEqual(judge(trace(events, { lanes })).days[DAY].tasks.map((task) => task.outcome).sort(), ['failed', 'passed']);
});

test('failures left in the widest run stay known across a later close of the same session', () => {
  const events = [edit(1), check(2, 'test', 'fail', { total: 990, failed: 4 }), mark('explained', 3), close(4), edit(30), check(31, 'test', 'pass', { total: 90, failed: 0 }), close(40, 'i2')];
  assert.deepEqual(judge(trace(events)).days[DAY].tasks.map((task) => task.outcome), ['knownFailures', 'knownFailures']);
});

test('work made on another device is judged by the checks the closing session ran', () => {
  assert.equal(outcome([check(1, 'test', 'pass'), close(3)]), 'passed');
  assert.equal(outcome([check(1, 'test', 'fail'), close(3)]), 'failed');
  assert.deepEqual(judge(trace([edit(0), check(1, 'test', 'pass'), close(2), mark('prompt', 20), close(30, 'i2')])).days[DAY].tasks.map((task) => task.outcome), ['passed', 'passed'], 'closed later from the same work');
  assert.deepEqual(judge(trace([check(1, 'test', 'pass'), close(2), mark('prompt', 20), close(30, 'i2')])).days[DAY].tasks.map((task) => task.outcome).sort(), ['noProductChange', 'passed'], 'checks before the previous close belong to that task');
});

test('one kind of check that was never read is not covered by another kind that passed', () => {
  const read = judge(trace([edit(1), check(2, 'typeLint', 'pass'), check(3, 'test', 'unread'), close(4)]));
  assert.equal(read.days[DAY], undefined);
  assert.deepEqual(read.unread, { [DAY]: 1 });
  assert.equal(outcome([edit(1), check(2, 'typeLint', 'fail'), check(3, 'build', 'unread'), close(4)]), 'failed', 'a failure needs no other result');
});

test('issues closed together share the worktree named for one of them', () => {
  const wt = (event) => ({ ...event, lane: 'wt' });
  const lanes = { app: [], wt: ['i2'] };
  const events = [edit(1), check(2, 'test', 'pass'), wt(edit(3)), wt(check(4, 'test', 'fail')), mark('explained', 5)];
  const outcomes = (gap) => judge(trace([...events, close(6, 'i2'), close(6 + gap, 'i1')], { lanes })).days[DAY].tasks.map((task) => task.outcome).sort();
  assert.deepEqual(outcomes(1), ['knownFailures', 'knownFailures']);
  assert.deepEqual(outcomes(20), ['knownFailures', 'passed'], 'closed at another time');
});

test('a session that only mentions the issue while working in the worktree of another one did not do it', () => {
  const lead = trace([close(9)], { session: 'lead' });
  const other = trace([edit(1), check(2, 'test', 'pass')], { session: 'w', lanes: { app: ['i2'] }, refs: ['i1', 'i2'] });
  assert.equal(judge([lead, other]).days[DAY].tasks[0].outcome, 'noProductChange');
  assert.equal(judge([lead, { ...other, named: ['i1'] }]).days[DAY].tasks[0].outcome, 'passed', 'its commit or branch names the issue');
});

test('a worktree changed again after its own issue was closed belongs to the next task as well', () => {
  const at = (lane) => (event) => ({ ...event, lane });
  const [first, second] = [at('first'), at('second')];
  const lanes = { first: ['i1'], second: ['i3'] };
  const events = [
    first(edit(1)), first(check(2, 'test', 'pass')), close(3),
    first(edit(30)), first(check(31, 'test', 'fail')), mark('explained', 32), first(mark('commit', 33)),
    second(edit(34)), second(check(35, 'test', 'pass')), close(40, 'i2'), close(41, 'i3'),
  ];
  const { tasks } = judge(trace(events, { lanes })).days[DAY];
  assert.deepEqual(tasks.map((task) => task.outcome).sort(), ['knownFailures', 'passed', 'passed'], 'i2 worked in the first folder');
});
