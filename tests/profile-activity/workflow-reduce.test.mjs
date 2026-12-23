import test from 'node:test';
import assert from 'node:assert/strict';
import { attachSubagents, kstDate, reduceSessions, turnFacts } from '../../scripts/profile-activity/workflow-reduce.mjs';

const KEY = 'k'.repeat(32);
const turn = (kinds, extra = {}) => ({
  startedAt: '2026-12-05T01:00:00Z',
  events: kinds.map((kind) => ({ kind })),
  lines: { added: 0, removed: 0 },
  usage: { input: 0, cacheRead: 0, output: 0 },
  prs: [],
  ...extra,
});

test('kstDate converts to Asia/Seoul calendar dates', () => {
  assert.equal(kstDate('2026-12-05T14:59:59Z'), '2026-12-05');
  assert.equal(kstDate('2026-12-05T15:00:00Z'), '2026-12-06');
  assert.equal(kstDate(1796344287), '2026-12-04');
  assert.equal(kstDate('nope'), null);
});

test('turnFacts: verified only when a check follows the last edit', () => {
  assert.equal(turnFacts(turn(['read', 'edit', 'verify:test'])).verifiedBeforeDone, true);
  assert.equal(turnFacts(turn(['read', 'edit', 'verify:test', 'edit'])).verifiedBeforeDone, false);
  assert.equal(turnFacts(turn(['verify:test'])).verifiedBeforeDone, false);
  assert.equal(turnFacts(turn(['edit', 'read'])).contextFirst, false);
  assert.equal(turnFacts(turn(['read', 'edit'])).contextFirst, true);
});

test('turnFacts: browser counts only after a local preview', () => {
  assert.equal(turnFacts(turn(['edit', 'browser'])).verifiedBeforeDone, false);
  assert.equal(turnFacts(turn(['localPreview', 'edit', 'browser'])).verifiedBeforeDone, true);
  assert.equal(turnFacts(turn(['edit', 'localPreview'])).verify.runtime, 1);
});

test('reduceSessions aggregates per date and source, hashing session ids', () => {
  const sessions = [
    { source: 'codex', sessionId: 'a', turns: [turn(['read', 'edit', 'verify:test', 'ask'], { prs: ['o/r#1'], usage: { input: 10, cacheRead: 4, output: 1 } }), turn(['plan', 'delegate', 'intervention'])], looseUsage: [{ at: '2026-12-05T02:00:00Z', input: 5, cacheRead: 0, output: 1 }] },
    { source: 'claude-code', sessionId: 'b', turns: [turn(['edit'], { startedAt: '2026-12-06T01:00:00Z', lines: { added: 3, removed: 1 } })] },
  ];
  const out = reduceSessions(sessions, { hmacKey: KEY });
  const codex = out['2026-12-05'].codex;
  // v10: the plan turn makes no change, so it is not counted as planned.
  assert.deepEqual(codex.turns, { total: 2, change: 1, contextFirst: 1, planned: 0, skillGuided: 0, delegated: 1, verifiedBeforeDone: 1 });
  assert.deepEqual(codex.decide, { asks: 1, interventions: 1 });
  assert.deepEqual(codex.usage, { input: 15, cacheRead: 4, output: 2, source: 'local-log' });
  assert.deepEqual(codex.prs, ['o/r#1']);
  assert.equal(codex.sessions.length, 1);
  assert.match(codex.sessions[0], /^[0-9a-f]{24}$/);
  assert.notEqual(codex.sessions[0], 'a');
  assert.deepEqual(out['2026-12-06']['claude-code'].lines, { added: 3, removed: 1 });
});

test('reduceSessions respects the window and requires a key', () => {
  const sessions = [{ source: 'codex', sessionId: 'a', turns: [turn(['edit'])] }];
  assert.deepEqual(reduceSessions(sessions, { hmacKey: KEY, from: '2026-12-06' }), {});
  assert.throws(() => reduceSessions(sessions, { hmacKey: 'short' }), /hmacKey/);
});

test('attachSubagents merges subagent work into the parent turn by time and drops agent-side asks', () => {
  const parent = { source: 'codex', sessionId: 'p', subagent: null, turns: [
    turn([], { startedAt: '2026-12-05T01:00:00Z', events: [{ kind: 'read', at: '2026-12-05T01:00:01Z' }, { kind: 'edit', at: '2026-12-05T01:00:02Z' }] }),
    turn([], { startedAt: '2026-12-05T02:00:00Z', events: [] }),
  ] };
  const child = { source: 'codex', sessionId: 'c', subagent: { parentId: 'p' }, turns: [], orphan: turn([], {
    startedAt: '2026-12-05T01:00:03Z',
    events: [{ kind: 'verify:test', at: '2026-12-05T01:00:04Z' }, { kind: 'ask', at: '2026-12-05T01:00:05Z' }],
    lines: { added: 2, removed: 0 },
  }) };
  const orphanless = { source: 'codex', sessionId: 'g', subagent: { parentId: null }, turns: [], orphan: turn(['verify:test']) };
  assert.deepEqual(attachSubagents([parent, child, orphanless]), { attached: 1, unattached: 1 });
  assert.deepEqual(parent.turns[0].events.map((event) => event.kind), ['read', 'edit', 'verify:test']);
  assert.equal(turnFacts(parent.turns[0]).verifiedBeforeDone, true);
  assert.deepEqual(parent.turns[0].lines, { added: 2, removed: 0 });
  assert.deepEqual(parent.turns[1].events, []);
});

test('a plan proposed in one turn carries into the next change turn of the same session only', () => {
  const sessions = [
    { source: 'codex', sessionId: 'a', turns: [turn(['read', 'planProposal']), turn(['read', 'edit']), turn(['edit'])], looseUsage: [] },
    { source: 'codex', sessionId: 'b', turns: [turn(['edit'])], looseUsage: [] },
  ];
  const day = reduceSessions(sessions, { hmacKey: KEY })['2026-12-05'].codex;
  assert.equal(day.turns.change, 3);
  assert.equal(day.turns.planned, 2, 'proposal turn and the turn that carries it out; not the later turn or the other session');
});

test('a skill loaded in a session guides that turn and every later turn of the same session only', () => {
  const sessions = [
    { source: 'codex', sessionId: 'a', turns: [turn(['read']), turn(['skill', 'edit']), turn(['edit'])], looseUsage: [] },
    { source: 'codex', sessionId: 'b', turns: [turn(['edit'])], looseUsage: [] },
  ];
  const day = reduceSessions(sessions, { hmacKey: KEY })['2026-12-05'].codex;
  assert.equal(day.turns.total, 4);
  assert.equal(day.turns.skillGuided, 2);
});

test('v6: a check opening the next turn of the same session closes the previous change', () => {
  const key = 'k'.repeat(32);
  const at = (h) => `2026-12-05T0${h}:00:00Z`;
  const run = (kinds) => reduceSessions([{ source: 'codex', sessionId: 's', turns: kinds.map((k, i) => turn(k, { startedAt: at(i + 1) })), looseUsage: [] }], { hmacKey: key })['2026-12-05'].codex.turns;
  assert.equal(run([['edit'], ['verify:test', 'edit']]).verifiedBeforeDone, 1);
  assert.equal(run([['edit'], ['edit', 'verify:test']]).verifiedBeforeDone, 2); // v11: one check before the commit closes both
  assert.equal(run([['edit'], ['read']]).verifiedBeforeDone, 0);
  assert.equal(turnFacts(turn(['verify:test'])).verifiesCarried, true);
  assert.equal(turnFacts(turn(['edit', 'verify:test'])).verifiesCarried, false);
});

test('v7: a local preview opened earlier in the session keeps later browser checks counting', () => {
  const key = 'k'.repeat(32);
  const turns = [turn(['localPreview'], { startedAt: '2026-12-05T01:00:00Z' }), turn(['edit', 'browser'], { startedAt: '2026-12-05T02:00:00Z' })];
  const out = reduceSessions([{ source: 'claude-code', sessionId: 's', turns, looseUsage: [] }], { hmacKey: key })['2026-12-05']['claude-code'].turns;
  assert.equal(out.verifiedBeforeDone, 1);
  assert.equal(turnFacts(turn(['edit', 'browser'])).verifiedBeforeDone, false);
});

test('v10: planned counts change turns only, and a plan carries to the end of the session', () => {
  const sessions = [{ source: 'codex', sessionId: 'a', turns: [
    turn(['plan']),
    turn(['read', 'edit', 'verify:test']),
    turn(['ask']),
    turn(['read', 'edit', 'verify:test']),
  ] }, { source: 'codex', sessionId: 'b', turns: [turn(['read', 'edit', 'verify:test'])] }];
  const t = reduceSessions(sessions, { hmacKey: KEY })['2026-12-05'].codex.turns;
  assert.equal(t.change, 3);
  assert.equal(t.planned, 2);
});

test('v11: a check before the commit closes every open change of the session', () => {
  const run = (kinds) => reduceSessions([{ source: 'codex', sessionId: 's', turns: kinds.map((k) => turn(k)), looseUsage: [] }], { hmacKey: KEY })['2026-12-05'].codex.turns.verifiedBeforeDone;
  assert.equal(run([['edit'], ['read'], ['edit'], ['edit', 'verify:typeLint', 'commit']]), 3);
  assert.equal(run([['edit'], ['read'], ['commit'], ['verify:test']]), 0, 'committed before any check');
  assert.equal(run([['edit', 'commit'], ['read'], ['verify:test']]), 0, 'committed in the same turn');
  assert.equal(run([['edit'], ['read'], ['read']]), 0, 'never checked');
  assert.equal(run([['edit'], ['read'], ['verify:review']]), 0, 'a review does not close an earlier change');
  assert.equal(run([['edit'], ['read'], ['browser']]), 0, 'a browser without a local preview is not a check');
  assert.equal(run([['localPreview'], ['edit'], ['read'], ['browser']]), 1);
});

test('v11: a check in another session does not close a change', () => {
  const session = (sessionId, kinds) => ({ source: 'codex', sessionId, turns: kinds.map((k) => turn(k)), looseUsage: [] });
  assert.equal(reduceSessions([session('a', [['edit']]), session('b', [['verify:test']])], { hmacKey: KEY })['2026-12-05'].codex.turns.verifiedBeforeDone, 0);
});
