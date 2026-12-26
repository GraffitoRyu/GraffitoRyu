import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { digest, laneResolver, traceClaudeSession, traceCodexSession } from '../../scripts/profile-activity/workflow-trace.mjs';

const ROOTS = new Set(['/w/app', '/w/lib', '/w/app-trees/ABC-7-card']);
const laneFor = laneResolver({ isRoot: (dir) => ROOTS.has(dir), exists: () => true });
const at = (minute) => `2026-12-05T01:${String(minute).padStart(2, '0')}:00.000Z`;
const jsonl = (entries) => entries.map((entry) => JSON.stringify(entry));

const say = (minute, text) => ({ type: 'user', sessionId: 's', cwd: '/w/app', timestamp: at(minute), message: { content: text } });
const use = (minute, id, name, input, cwd = '/w/app') => ({ type: 'assistant', sessionId: 's', cwd, timestamp: at(minute), message: { content: [{ type: 'tool_use', id, name, input }] } });
const result = (minute, id, text, isError = false) => ({ type: 'user', sessionId: 's', cwd: '/w/app', timestamp: at(minute), toolUseResult: {}, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] } });
const reply = (minute, text) => ({ type: 'assistant', sessionId: 's', cwd: '/w/app', timestamp: at(minute), message: { content: [{ type: 'text', text }] } });
const claude = (entries) => traceClaudeSession(jsonl(entries), { laneFor });
const kinds = (trace, k) => trace.events.filter((event) => event.k === k);
const LANDED = (name) => JSON.stringify({ issues: [{ key: 'ABC-7', fields: { status: { self: 'x', name, id: '1', statusCategory: { id: 3, key: 'done', name: 'Done' } } } }] });

test('laneResolver finds the nearest repository or worktree root and nothing outside one', () => {
  assert.equal(laneFor('/w/app/src/a.ts'), '/w/app');
  assert.equal(laneFor('/w/app-trees/ABC-7-card/src/a.ts'), '/w/app-trees/ABC-7-card');
  assert.equal(laneFor('/w/notes/a.ts'), null);
  assert.equal(laneFor('/gone/.orca-worktrees/app/ABC-9-x/src/a.ts'), '/gone/.orca-worktrees/app/ABC-9-x', 'a removed worktree is known by its folder');
  assert.equal(laneFor('/gone/app/.claude/worktrees/fix/src/a.ts'), '/gone/app/.claude/worktrees/fix');
});

test('laneResolver keeps a removed checkout inside a repository apart from that repository', () => {
  const onDisk = new Set(['/w/app', '/w/app/src']);
  const resolve = laneResolver({ isRoot: (dir) => ROOTS.has(dir), exists: (dir) => onDisk.has(dir) });
  assert.equal(resolve('/w/app/copy/src/a.ts'), '/w/app/copy');
  assert.equal(resolve('/w/app/copy'), '/w/app/copy');
  assert.equal(resolve('/w/app/src/gone/a.ts'), '/w/app', 'a removed folder deeper inside is part of the repository');
  assert.equal(resolve('/w/app/gone.config.ts'), '/w/app', 'a removed file is part of the repository');
  assert.equal(resolve('/w/app/.next/x.js'), '/w/app');
  assert.equal(resolve('/w/app/dist/x.js'), '/w/app');
});

test('claude: files under installed packages are not product edits', () => {
  const trace = claude([use(1, 'a', 'Write', { file_path: '/w/app/node_modules/.cache/probe.json' }), use(2, 'b', 'Bash', { command: 'curl -s http://localhost:3000 > node_modules/.cache/view.json' })]);
  assert.deepEqual(kinds(trace, 'edit'), []);
});

test('claude: product edits, not documents, records or scratch files', () => {
  const trace = claude([
    use(1, 'a', 'Edit', { file_path: '/w/app/src/a.ts' }),
    use(2, 'b', 'Write', { file_path: '/w/app/docs/plan.md' }),
    use(3, 'c', 'Write', { file_path: '/w/app/notes/log.raw' }),
    use(4, 'd', 'Write', { file_path: '/tmp/x/a.ts' }),
    use(5, 'e', 'Bash', { command: 'sed -i "" s/a/b/ src/b.ts' }),
    use(6, 'f', 'Bash', { command: 'echo done > notes.txt' }),
    use(7, 'g', 'Bash', { command: 'cd /tmp/x && echo 1 > a.ts' }),
  ]);
  assert.deepEqual(kinds(trace, 'edit').map((event) => event.at), [Date.parse(at(1)), Date.parse(at(5))]);
  assert.equal(kinds(trace, 'edit')[0].lane, digest('/w/app'));
});

test('claude: a check gets its result from the tool result, in the repository it ran in', () => {
  const trace = claude([
    use(1, 'a', 'Bash', { command: 'npx vitest run | tail -3' }), result(2, 'a', 'Tests  4 failed | 986 passed (990)'),
    use(3, 'b', 'Bash', { command: 'cd /w/lib && npx tsc --noEmit' }), result(4, 'b', ''),
    use(5, 'c', 'Bash', { command: 'pnpm build' }), result(6, 'c', 'Exit code 1\nFailed to compile.', true),
    use(7, 'd', 'Bash', { command: 'pnpm test' }),
  ]);
  assert.deepEqual(kinds(trace, 'check').map(({ lane, kind, result: value, total, failed }) => [lane, kind, value, total ?? null, failed ?? null]), [
    [digest('/w/app'), 'test', 'fail', 990, 4],
    [digest('/w/lib'), 'typeLint', 'pass', null, null],
    [digest('/w/app'), 'build', 'fail', null, null],
    [digest('/w/app'), 'test', 'later', null, null],
  ]);
});

test('claude: a background check takes the result printed when it is read back', () => {
  const trace = claude([
    use(1, 'a', 'Bash', { command: 'npx vitest run', run_in_background: true }), result(1, 'a', 'Command running in background with ID: bx12. Output is being written to: /t/tasks/bx12.output'),
    use(3, 'b', 'Read', { file_path: '/t/tasks/bx12.output' }), result(3, 'b', 'Tests  12 passed (12)'),
  ]);
  const [check] = kinds(trace, 'check');
  assert.deepEqual([check.result, check.total, check.at], ['pass', 12, Date.parse(at(1))]);
});

test('claude: a script that only carries text about a build is not a check', () => {
  const command = `python3 -c 'import sys\nprint(1)' '{"it"'"'"'s": "pnpm build 통과"}'`;
  assert.deepEqual(kinds(claude([use(1, 'a', 'Bash', { command }), result(2, 'a', '1')]), 'check'), []);
});

test('claude: a commit hook that printed its own pass is a lint check', () => {
  const trace = claude([use(1, 'a', 'Bash', { command: 'git push' }), result(2, 'a', '> check:pre-push\n[pre-push] 전체 검사 통과')]);
  assert.deepEqual(kinds(trace, 'check').map(({ kind, result: value }) => [kind, value]), [['typeLint', 'pass']]);
});

test('claude: closing an issue is read from the status it landed on', () => {
  const trace = claude([
    use(1, 'a', 'mcp__x__transitionJiraIssue', { issueIdOrKey: 'ABC-7', transition: { id: '4' } }), result(1, 'a', LANDED('완료')),
    use(2, 'b', 'mcp__x__transitionJiraIssue', { issueIdOrKey: 'ABC-8', targetStatus: 'x' }), result(2, 'b', LANDED('진행중')),
    use(3, 'c', 'mcp__x__executeWrite', { name: 'transitionJiraIssue', inputs: { issueIdOrKey: 'ABC-9' } }), result(3, 'c', LANDED('배포완료')),
    use(4, 'd', 'mcp__x__transitionJiraIssue', { issueIdOrKey: 'ABC-10' }), result(4, 'd', 'nope', true),
    use(5, 'e', 'mcp__x__transitionJiraIssue', { issueIdOrKey: 'ABC-11' }), result(5, 'e', LANDED('코드 리뷰')),
  ]);
  assert.deepEqual(kinds(trace, 'close').map((event) => event.issue), [digest('ABC-7'), digest('ABC-9')]);
});

test('claude: prompts, explained failures, handoffs and issue references are kept as marks only', () => {
  const trace = claude([
    say(0, 'ABC-7 진행해줘'),
    use(1, 'a', 'Agent', { prompt: 'secret text' }),
    use(2, 'b', 'Bash', { command: '"$ORCA_CLI_COMMAND" orchestration worker-start --task x' }), result(2, 'b', '{"dispatchId":"ctx_0a1b"}'),
    use(3, 'c', 'Bash', { command: 'for t in 1 2; do orca orchestration worker-start --task $t; done' }), result(3, 'c', '{"dispatchId":"ctx_1"}\n{"dispatchId":"ctx_2"}'),
    use(4, 'd', 'Bash', { command: 'orca orchestration worker-start --help' }), result(4, 'd', 'usage'),
    use(5, 'e', 'SendMessage', { to: 'x' }),
    reply(6, '4건 실패는 기존 실패입니다.'),
  ]);
  assert.equal(kinds(trace, 'handoff').reduce((sum, event) => sum + event.count, 0), 4, 'a follow-up message is not a new handoff');
  assert.equal(kinds(trace, 'prompt').length, 1);
  assert.equal(kinds(trace, 'explained').length, 1);
  assert.deepEqual(trace.refs, [digest('ABC-7')]);
  const text = JSON.stringify(trace);
  for (const secret of ['secret', '/w/app', 'ABC-7', '기존']) assert.equal(text.includes(secret), false, secret);
});

test('a lane carries the digests of the issue keys in its folder name', () => {
  const trace = claude([use(1, 'a', 'Edit', { file_path: '/w/app-trees/ABC-7-card/src/a.ts' })]);
  assert.deepEqual(trace.lanes, { [digest('/w/app-trees/ABC-7-card')]: [digest('ABC-7')] });
});

const item = (minute, value) => ({ type: 'event_msg', timestamp: at(minute), payload: { type: 'item_completed', item: value } });
const codex = (entries, meta = {}) => traceCodexSession(jsonl([{ type: 'session_meta', timestamp: at(0), payload: { id: 'c1', cwd: '/w/app', ...meta } }, ...entries]), { laneFor });

test('codex: edits, checks, closing and handoffs map to the same marks', () => {
  const trace = codex([
    item(1, { type: 'UserMessage', content: [{ type: 'text', text: 'ABC-7' }] }),
    item(2, { type: 'FileChange', changes: { '/w/app/src/a.ts': { type: 'update' }, '/w/app/a.md': {} } }),
    item(3, { type: 'FileChange', changes: { '/w/app/a.md': {} } }),
    item(4, { type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'pnpm run check:pre-push'], cwd: 'file:///w/app', aggregated_output: '전체 검사 통과', exit_code: 0 }),
    item(5, { type: 'AgentMessage', content: [{ type: 'Text', text: '1건 실패는 이번 변경과 무관합니다.' }] }),
    item(6, { type: 'McpToolCall', tool: 'transitionJiraIssue', arguments: { issueIdOrKey: 'ABC-7' }, result: { content: [{ text: LANDED('완료') }] } }),
    { type: 'response_item', timestamp: at(7), payload: { type: 'function_call', name: 'spawn_agent', arguments: '{}' } },
    item(8, { type: 'McpToolCall', server: 'codex_app', tool: 'create_thread', arguments: {} }),
    item(9, { type: 'McpToolCall', server: 'codex_app', tool: 'send_message_to_thread', arguments: {} }),
  ]);
  assert.equal(trace.session, 'c1');
  assert.deepEqual(trace.events.map((event) => event.k), ['prompt', 'edit', 'check', 'explained', 'close', 'handoff', 'handoff']);
  assert.deepEqual([trace.events[2].kind, trace.events[2].result], ['typeLint', 'pass']);
});

test('codex: a subagent thread names its parent and has no prompts of its own', () => {
  const trace = codex([item(1, { type: 'UserMessage', content: [{ type: 'text', text: 'do it' }] }), item(2, { type: 'FileChange', changes: { '/w/app/src/a.ts': {} } })], { source: { subagent: { thread_spawn: { parent_thread_id: 'p1' } } } });
  assert.equal(trace.parent, 'p1');
  assert.deepEqual(trace.events.map((event) => event.k), ['edit']);
});

test('an inline script edits the file it writes, not the files it reads', () => {
  const script = (body) => claude([use(1, 'a', 'Bash', { command: `node <<'EOF'\n${body}\nEOF` })]);
  assert.equal(kinds(script("const f='AGENTS.md'; const g=require('./node_modules/x/dist/a.js'); fs.writeFileSync(f, g)"), 'edit').length, 0);
  assert.equal(kinds(script("const f='src/a.ts'; const g=fs.readFileSync('docs/b.md'); fs.writeFileSync(f, g)"), 'edit').length, 1);
  assert.equal(kinds(script("for (const f of ['src/a.ts','src/b.ts']) fs.writeFileSync(f, 'x')"), 'edit').length, 1, 'an unresolved name falls back to the paths in the script');
});

test('paths under the home folder are resolved', () => {
  const home = laneResolver({ isRoot: (dir) => dir === path.join(os.homedir(), 'projects/app'), exists: () => true });
  const trace = traceClaudeSession(jsonl([use(1, 'a', 'Bash', { command: 'cd ~/projects/app && sed -i "" s/a/b/ src/a.ts' }), use(2, 'b', 'Bash', { command: 'cd ~/projects/app && npx tsc --noEmit' })]), { laneFor: home });
  assert.equal(new Set(trace.events.map((event) => event.lane)).size, 1);
  assert.deepEqual(trace.events.map((event) => event.k), ['edit', 'check']);
});

test('issues named by a commit or branch are kept apart from issues only mentioned', () => {
  const trace = claude([say(0, '시작한다'), say(1, 'ABC-7은 이번 작업에서 뺀다'), use(2, 'a', 'Bash', { command: "git commit -m '[ABC-8] Feat: x'" }), result(3, 'a', '')]);
  assert.deepEqual(trace.named, [digest('ABC-8')]);
  assert.deepEqual(trace.refs, [digest('ABC-7'), digest('ABC-8')].sort());
});

test('issues in the title of the assignment are named, those further down are only mentioned', () => {
  const first = '작업 지시를 읽고 시작한다.\n# ABC-8 (ABC-7) 구현\n- ABC-9는 이번 작업에서 뺀다';
  const trace = claude([say(1, first), say(2, 'ABC-10도 나중에 본다')]);
  assert.deepEqual(trace.named, [digest('ABC-7'), digest('ABC-8')].sort());
});

test('what a page printed into a hidden file is not a product edit', () => {
  const edits = (command) => kinds(claude([use(1, 'a', 'Bash', { command })]), 'edit').length;
  assert.equal(edits('orca eval "document.title" > .probe.json'), 0);
  assert.equal(edits('curl -s http://localhost:3000/api > .view.json'), 0);
  assert.equal(edits('O="${ORCA_CLI_COMMAND:-orca}"; $O eval "document.title" > .probe.json'), 0, 'Orca called through a variable');
  assert.equal(edits('O=orca; "$O" eval "document.title" > .probe.json'), 0);
  assert.equal(edits("printf '{}' > .prettierrc.json"), 1, 'a hidden config file is one');
  assert.equal(edits('curl -s http://localhost:3000/api > src/fixture.json'), 1);
});

test('commits are marked with their repository, and a branch name refers to its issue', () => {
  const trace = claude([
    use(1, 'a', 'Bash', { command: 'git switch -c ABC-7-card' }), result(1, 'a', ''),
    use(2, 'b', 'Bash', { command: 'git commit -m "x"' }), result(2, 'b', '[ABC-7-card 1a2b] x'),
    use(3, 'c', 'Bash', { command: 'git commit -m "y"' }), result(3, 'c', 'hook failed', true),
  ]);
  assert.deepEqual(kinds(trace, 'commit').map((event) => event.lane), [digest('/w/app')]);
  assert.deepEqual(trace.refs, [digest('ABC-7')]);
});
