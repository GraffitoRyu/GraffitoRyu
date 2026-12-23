import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeSession } from '../../scripts/profile-activity/workflow-claude-code.mjs';

const S = 'session-1';
const user = (text, extra = {}) => JSON.stringify({ type: 'user', sessionId: S, timestamp: '2026-12-05T01:00:00Z', message: { role: 'user', content: text }, ...extra });
const toolUse = (id, name, input, messageId = `m-${id}`, usage) => JSON.stringify({ type: 'assistant', sessionId: S, timestamp: '2026-12-05T01:00:01Z', message: { id: messageId, role: 'assistant', content: [{ type: 'tool_use', id, name, input }], ...(usage ? { usage } : {}) } });
const toolResult = (id, content, extra = {}) => JSON.stringify({ type: 'user', sessionId: S, timestamp: '2026-12-05T01:00:02Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, toolUseResult: {}, ...extra });

test('splits turns on human prompts and ignores tool results, meta and interrupts as turn starts', () => {
  const lines = [
    user('fix the bug'),
    toolUse('t1', 'Read', { file_path: '/x' }),
    toolResult('t1', 'ok'),
    user('<system-reminder>x</system-reminder>', { isMeta: true }),
    user([{ type: 'text', text: '[Request interrupted by user]' }]),
    user('now add tests'),
    toolUse('t2', 'Bash', { command: 'pnpm test' }),
  ];
  const result = parseClaudeSession(lines);
  assert.equal(result.sessionId, S);
  assert.equal(result.turns.length, 2);
  assert.deepEqual(result.turns[0].events.map((event) => event.kind), ['read', 'intervention']);
  assert.deepEqual(result.turns[1].events.map((event) => event.kind), ['verify:test']);
  assert.equal(result.turns[0].startedAt, '2026-12-05T01:00:00Z');
});

test('counts edit lines, dedupes usage by message id and captures PR refs', () => {
  const usage = { input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 7 };
  const lines = [
    user('ship it'),
    toolUse('e1', 'Edit', { old_string: 'a\nb', new_string: 'a\nb\nc' }, 'm1', usage),
    toolUse('e2', 'Write', { content: 'x\ny\n' }, 'm1', usage),
    toolUse('p1', 'Bash', { command: 'gh pr create --fill' }, 'm2'),
    toolResult('p1', 'https://github.com/owner/repo/pull/42'),
    JSON.stringify({ type: 'pr-link', sessionId: S, prUrl: 'https://github.com/owner/repo/pull/42' }),
  ];
  const [turn] = parseClaudeSession(lines).turns;
  assert.deepEqual(turn.lines, { added: 5, removed: 2 });
  assert.deepEqual(turn.usage, { input: 115, cacheRead: 100, output: 7 });
  assert.deepEqual(turn.prs, ['owner/repo#42']);
  assert.deepEqual(turn.events.map((event) => event.kind), ['edit', 'edit', 'pr']);
});

test('records denials as interventions and sidechain tool use inside the parent turn', () => {
  const lines = [
    user('do it'),
    JSON.stringify({ type: 'assistant', sessionId: S, isSidechain: true, message: { id: 'sc', content: [{ type: 'tool_use', id: 's1', name: 'Grep', input: {} }] } }),
    toolUse('d1', 'Bash', { command: 'rm -rf build' }),
    toolResult('d1', "The user doesn't want to proceed with this tool use."),
  ];
  const [turn] = parseClaudeSession(lines).turns;
  assert.deepEqual(turn.events.map((event) => event.kind), ['read', 'intervention']);
});

test('counts unknown and malformed records without failing', () => {
  const result = parseClaudeSession(['not json', JSON.stringify({ type: 'brand-new-type' }), user('hi'), '']);
  assert.deepEqual(result.parse, { totalRecords: 3, unknownRecords: 2 });
  assert.equal(result.turns.length, 1);
});

test('only human denials count as interventions', () => {
  const lines = [
    user('go'),
    toolUse('a1', 'Bash', { command: 'git push' }),
    toolResult('a1', 'blocked', { toolDenialKind: 'automode-blocked' }),
    toolUse('a2', 'Bash', { command: 'rm x' }),
    toolResult('a2', 'blocked', { toolDenialKind: 'permission-rule' }),
    toolUse('a3', 'Bash', { command: 'rm y' }),
    toolResult('a3', 'no', { toolDenialKind: 'user-rejected' }),
  ];
  const [turn] = parseClaudeSession(lines).turns;
  assert.equal(turn.events.filter((event) => event.kind === 'intervention').length, 1);
});

test('a sidechain-only transcript becomes a subagent orphan of its session', () => {
  const lines = [
    JSON.stringify({ type: 'assistant', sessionId: S, isSidechain: true, timestamp: '2026-12-05T01:00:05Z', message: { id: 'x', content: [{ type: 'tool_use', id: 'q', name: 'Bash', input: { command: 'pnpm test' } }], usage: { input_tokens: 1, output_tokens: 1 } } }),
  ];
  const result = parseClaudeSession(lines);
  assert.deepEqual(result.subagent, { parentId: S });
  assert.deepEqual(result.orphan.events.map((event) => event.kind), ['verify:test']);
  assert.equal(result.looseUsage.length, 1);
});

test('Claude plan signals: plan request prompt, numbered proposal text, plan document write', () => {
  const text = (body) => JSON.stringify({ type: 'assistant', sessionId: S, timestamp: '2026-12-05T01:00:01Z', message: { id: 'mt', role: 'assistant', content: [{ type: 'text', text: body }] } });
  const lines = [
    user('계획 세우고 진행해'),
    user('ok'),
    text('작업 계획\n1. 읽기\n2. 고치기\n3. 테스트'),
    user('go'),
    toolUse('w1', 'Write', { file_path: '/repo/docs/plans/a.md', content: 'x' }),
  ];
  const kinds = parseClaudeSession(lines).turns.map((t) => t.events.map((e) => e.kind));
  assert.deepEqual(kinds, [['plan'], ['planProposal'], ['plan']]);
});

test('skills from the Skill tool, SKILL.md reads and slash commands; review skills and agents add review checks', () => {
  const lines = [
    user('<command-name>/convergence-review</command-name>'),
    toolUse('s1', 'Skill', { skill: 'claude-harness-task' }),
    toolUse('s2', 'Read', { file_path: '/Users/x/.claude/skills/claude-harness-design/SKILL.md' }),
    toolUse('s3', 'Agent', { subagent_type: 'claude-harness-reviewer', prompt: 'x' }),
    toolUse('s4', 'Skill', { skill: 'convergence-review' }),
  ];
  const [turn] = parseClaudeSession(lines).turns;
  // v10: claude-harness-task has a planning step, so loading it is also a plan signal.
  assert.deepEqual(turn.events.map((event) => event.kind), ['skill', 'verify:review', 'skill', 'plan', 'skill', 'read', 'verify:review', 'delegate', 'skill']);
});

test('api-request-route records are known', () => {
  const result = parseClaudeSession([user('hi'), JSON.stringify({ type: 'api-request-route', provider: 'x', credential: 'y', sessionId: S })]);
  assert.equal(result.parse.unknownRecords, 0);
});

test('v7: a general agent described as a review counts as a review check', () => {
  const [turn] = parseClaudeSession([user('go'), toolUse('a1', 'Agent', { subagent_type: 'general-purpose', description: '리뷰: diff 검토', prompt: 'x' }), toolUse('a2', 'Agent', { subagent_type: 'general-purpose', description: 'Search files', prompt: 'x' })]).turns;
  assert.deepEqual(turn.events.map((event) => event.kind), ['verify:review', 'delegate', 'delegate']);
});

test('v10: reading a Jira issue is a plan signal', () => {
  const [turn] = parseClaudeSession([user('go'), toolUse('j1', 'mcp__abc__getJiraIssue', { issueIdOrKey: 'X-1' }), toolUse('j2', 'mcp__abc__searchJiraIssuesUsingJql', { jql: 'x' })]).turns;
  assert.deepEqual(turn.events.map((event) => event.kind), ['plan']);
});

test('v11: a commit is recorded after its hook check, and only when it succeeded', () => {
  const kinds = (command, result, extra) => parseClaudeSession([user('go'), toolUse('c1', 'Bash', { command }), extra ?? toolResult('c1', result)]).turns[0].events.map((event) => event.kind);
  assert.deepEqual(kinds('git commit -m x', '[husky] ok'), ['verify:typeLint', 'commit']);
  assert.deepEqual(kinds('git commit --no-verify -m x', 'done'), ['commit']);
  const failed = JSON.stringify({ type: 'user', sessionId: S, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c1', is_error: true, content: '[husky] lint failed' }] }, toolUseResult: 'x' });
  assert.deepEqual(kinds('git commit -m x', '', failed), ['verify:typeLint']);
});
