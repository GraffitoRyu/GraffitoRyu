import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexSession } from '../../scripts/profile-activity/workflow-codex.mjs';

const line = (type, payload, timestamp = '2026-12-05T02:00:00Z') => JSON.stringify({ type, timestamp, payload });
const meta = (source = 'vscode') => line('session_meta', { id: 'codex-1', source });
const started = (turnId) => line('event_msg', { type: 'task_started', turn_id: turnId, started_at: 1 });
const item = (turnId, value) => line('event_msg', { type: 'item_completed', turn_id: turnId, item: value });
const command = (cmd, exitCode = 0, extra = {}) => ({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', cmd], exit_code: exitCode, parsed_cmd: [{ type: 'unknown', cmd }], ...extra });

test('builds turns from task_started and attaches items by turn id', () => {
  const lines = [
    meta(),
    started('t1'),
    item('t1', { ...command('sed -n 1,20p src/a.ts'), parsed_cmd: [{ type: 'read', cmd: 'x' }] }),
    item('t1', { type: 'FileChange', changes: { 'src/a.ts': { type: 'update', unified_diff: '@@\n-a\n+b\n+c\n' }, 'src/b.ts': { type: 'add', content: 'x\ny\n' } } }),
    item('t1', command('pnpm test', 1)),
    item('t1', command('pnpm test', 0)),
    started('t2'),
    line('event_msg', { type: 'turn_aborted', turn_id: 't2', reason: 'interrupted' }),
  ];
  const result = parseCodexSession(lines);
  assert.equal(result.sessionId, 'codex-1');
  assert.equal(result.turns.length, 2);
  const [first, second] = result.turns;
  assert.deepEqual(first.events.map(({ kind, ok }) => (ok === undefined ? { kind } : { kind, ok })), [{ kind: 'read' }, { kind: 'edit' }, { kind: 'verify:test', ok: false }, { kind: 'verify:test', ok: true }]);
  assert.deepEqual(first.lines, { added: 4, removed: 1 });
  assert.deepEqual(second.events.map((event) => event.kind), ['intervention']);
});

test('maps collaboration calls, goals and PR creation', () => {
  const lines = [
    meta(),
    started('t1'),
    line('response_item', { type: 'function_call', name: 'spawn_agent', arguments: '{}' }),
    line('response_item', { type: 'custom_tool_call', name: 'exec', input: 'await tools.create_goal({objective:"x"})' }),
    item('t1', command('gh pr create --fill', 0, { aggregated_output: 'https://github.com/o/r/pull/7\n' })),
  ];
  const [turn] = parseCodexSession(lines).turns;
  assert.deepEqual(turn.events.map((event) => event.kind), ['delegate', 'plan', 'pr']);
  assert.deepEqual(turn.prs, ['o/r#7']);
});

test('dedupes token usage by response id and keeps subagent usage as loose usage', () => {
  const usage = (responseId, turnId) => line('token_usage_record', { response_id: responseId, turn_id: turnId, usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 5 } });
  const main = parseCodexSession([meta(), started('t1'), usage('r1', 't1'), usage('r1', 't1'), usage('r2', 't1')]);
  assert.deepEqual(main.turns[0].usage, { input: 200, cacheRead: 120, output: 10 });

  const sub = parseCodexSession([meta({ subagent: { other: 'guardian' } }), started('t1'), item('t1', command('pnpm test')), usage('r9', 't1')]);
  assert.deepEqual(sub.subagent, { parentId: null });
  assert.equal(sub.turns.length, 0);
  assert.deepEqual(sub.orphan.events.map((event) => event.kind), ['verify:test']);
  assert.deepEqual(sub.looseUsage, [{ at: '2026-12-05T02:00:00Z', input: 100, cacheRead: 60, output: 5 }]);
});

test('counts unknown records', () => {
  const result = parseCodexSession(['{bad', line('mystery', {}), meta()]);
  assert.deepEqual(result.parse, { totalRecords: 3, unknownRecords: 2 });
});

test('subagent sessions spawned by a thread record their parent id', () => {
  const sub = parseCodexSession([meta({ subagent: { thread_spawn: { parent_thread_id: 'codex-parent' } } }), started('s1'), item('s1', { type: 'FileChange', changes: { a: { type: 'add', content: 'x\n' } } })]);
  assert.deepEqual(sub.subagent, { parentId: 'codex-parent' });
  assert.deepEqual(sub.orphan.lines, { added: 1, removed: 0 });
});

test('Codex plan signals: app checklist, goal, plan request, numbered proposal, plan document', () => {
  const lines = [
    meta(),
    started('t1'),
    item('t1', { type: 'UserMessage', content: [{ type: 'text', text: '계획부터 세워줘' }] }),
    started('t2'),
    item('t2', { type: 'McpToolCall', server: 'codex_app', tool: 'update_running_summary', arguments: { labels: ['a', 'b'] } }),
    started('t3'),
    item('t3', { type: 'AgentMessage', content: [{ type: 'Text', text: '진행 순서\n1. 읽기\n2. 수정\n3. 검증' }] }),
    started('t4'),
    item('t4', { type: 'FileChange', changes: { 'docs/plans/x.md': { type: 'add', content: 'a' } } }),
    started('t5'),
    line('event_msg', { type: 'thread_goal_updated', turn_id: 't5' }),
    started('t6'),
    item('t6', { type: 'AgentMessage', content: [{ type: 'Text', text: '완료했습니다.' }] }),
  ];
  const { turns } = parseCodexSession(lines);
  const kinds = turns.map((t) => t.events.map((e) => e.kind));
  assert.deepEqual(kinds, [['plan'], ['plan'], ['planProposal'], ['plan'], ['plan'], []]);
  assert.equal(JSON.stringify(turns).includes('계획부터'), false, 'no prompt text leaves the adapter');
});

test('a SKILL.md read counts once per turn per skill; review skills and review subagents add review checks', () => {
  const read = "sed -n '1,120p' /Users/x/.codex/skills/.system/review/SKILL.md";
  const lines = [
    meta(),
    started('t1'),
    line('response_item', { type: 'custom_tool_call', turn_id: 't1', name: 'exec', input: `await tools.exec_command({cmd: "${read}"})` }),
    item('t1', command(read)),
    item('t1', command('cat /Users/x/.codex/skills/git-workflow/SKILL.md')),
    line('response_item', { type: 'function_call', turn_id: 't1', name: 'spawn_agent', arguments: JSON.stringify({ task_name: 'final_review', message: 'x' }) }),
  ];
  const [turn] = parseCodexSession(lines).turns;
  const kinds = turn.events.map((event) => event.kind).filter((kind) => kind === 'skill' || kind === 'verify:review');
  assert.deepEqual(kinds, ['skill', 'verify:review', 'skill', 'verify:review']);
});

test('Desktop async questions count once per call_id when delivered', () => {
  const call = (id) => line('response_item', { type: 'function_call', name: 'request_user_input_async', arguments: '{}', call_id: id });
  const lines = [
    meta(),
    started('t1'),
    call('q1'),
    call('q1'),
    item('t1', { type: 'AgentMessage', id: 'q1', content: [], phase: 'final_answer', delivery: 'async', questions: [{ title: 'x', options: ['a'] }] }),
    line('response_item', { type: 'function_call_output', call_id: 'q1', output: '{"accepted":true}' }),
    call('q2'),
    line('response_item', { type: 'function_call_output', call_id: 'q2', output: '{"accepted":true}' }),
    call('q3'),
    item('t1', { type: 'AgentMessage', id: 'm', content: [], delivery: 'async', questions: [] }),
  ];
  const [turn] = parseCodexSession(lines).turns;
  assert.equal(turn.events.filter((event) => event.kind === 'ask').length, 2, 'q1 once, q2 by accepted result, q3 never delivered');
});

test('v5: Codex browser automation, thread hand-offs and web search', () => {
  const lines = [
    meta(),
    started('t1'),
    line('response_item', { type: 'function_call', namespace: 'mcp__cua_repl', name: 'js', arguments: '{"code":"await tab.goto(\\"http://localhost:5173\\")"}', call_id: 'c1' }),
    line('response_item', { type: 'function_call', namespace: 'mcp__cua_repl', name: 'js', arguments: '{"code":"await tab.goto(\\"https://example.com\\")"}', call_id: 'c2' }),
    item('t1', { type: 'McpToolCall', server: 'codex_app', tool: 'send_message_to_thread' }),
    item('t1', { type: 'Extension', kind: 'web.search' }),
  ];
  const [turn] = parseCodexSession(lines).turns;
  assert.deepEqual(turn.events.map((event) => event.kind), ['localPreview', 'browser', 'delegate', 'read']);
});

test('v11: document-only file changes are not edits; a successful commit is recorded last', () => {
  const kinds = (...items) => parseCodexSession([meta(), started('t1'), ...items.map((value) => item('t1', value))]).turns[0].events.map((event) => event.kind);
  const change = (...files) => ({ type: 'FileChange', changes: Object.fromEntries(files.map((file) => [file, { type: 'add', content: 'a' }])) });
  assert.deepEqual(kinds(change('docs/문의.md')), []);
  assert.deepEqual(kinds(change('docs/문의.md', 'src/a.ts')), ['edit']);
  assert.deepEqual(kinds(command('git commit -m x', 0, { aggregated_output: '[husky] ok' })), ['verify:typeLint', 'commit']);
  assert.deepEqual(kinds(command('git commit -m x', 1)), []);
});
