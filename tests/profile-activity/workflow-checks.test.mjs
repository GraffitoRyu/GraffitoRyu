import test from 'node:test';
import assert from 'node:assert/strict';
import { checkKinds, isExplainedFailure, readCheck, testCounts } from '../../scripts/profile-activity/workflow-checks.mjs';

test('checkKinds lists test, typeLint and build runs; the full check script also builds', () => {
  assert.deepEqual(checkKinds('npx vitest run'), ['test']);
  assert.deepEqual(checkKinds('npx tsc --noEmit && npx vitest run'), ['test', 'typeLint']);
  assert.deepEqual(checkKinds('pnpm run check'), ['typeLint', 'build']);
  assert.deepEqual(checkKinds('pnpm run check:pre-push'), ['typeLint'], 'the pre-push script does not build');
  assert.deepEqual(checkKinds('pnpm build'), ['build']);
  assert.deepEqual(checkKinds('git diff --check'), [], 'a whitespace check does not verify a task');
  assert.deepEqual(checkKinds('git diff --check && npx tsc --noEmit'), ['typeLint']);
  assert.deepEqual(checkKinds('cat vitest.config.ts'), []);
  assert.deepEqual(checkKinds('curl http://localhost:3000'), [], 'opening a page has no pass or fail to read');
});

test('readCheck trusts the exit code when nothing hides it', () => {
  assert.equal(readCheck('typeLint', 'npx tsc --noEmit', '', 0), 'pass');
  assert.equal(readCheck('typeLint', 'npx tsc --noEmit', '', 2), 'fail');
  assert.equal(readCheck('test', 'npx vitest run', 'Tests  920 passed (920)', 0), 'pass');
  assert.equal(readCheck('test', 'npx vitest run', '', 1), 'fail');
});

test('readCheck reads the output when a pipe hides the exit code', () => {
  assert.equal(readCheck('test', 'npx vitest run | tail -3', 'Tests  4 failed | 986 passed (990)', 0), 'fail');
  assert.equal(readCheck('test', 'node --test | tail', 'ℹ pass 5\nℹ fail 2', 0), 'fail');
  assert.equal(readCheck('test', 'node --test | tail', 'ℹ pass 5\nℹ fail 0', 0), 'pass');
  assert.equal(readCheck('typeLint', 'npx tsc --noEmit | tail -3', 'src/a.ts(1,2): error TS2322: x', 0), 'fail');
  assert.equal(readCheck('typeLint', 'npx eslint a.ts | tail', '2 problems (0 errors, 2 warnings)', 0), 'pass');
  assert.equal(readCheck('typeLint', 'npx tsc --noEmit | head', '', 0), 'pass', 'type and lint checks print nothing when they pass');
  assert.equal(readCheck('test', '\u001b[1mnpx vitest run\u001b[0m | tail', '\u001b[31mTests  1 failed\u001b[39m | 3 passed (4)', 0), 'fail', 'colour codes are ignored');
});

test('readCheck never calls a hidden test or build result a pass without a result line', () => {
  assert.equal(readCheck('test', 'npx vitest run | grep nothing', '', 0), 'unread');
  assert.equal(readCheck('build', 'pnpm build | tail -1', '', 0), 'unread');
  assert.equal(readCheck('build', 'pnpm build | tail -3', '✓ Compiled successfully', 0), 'pass');
  assert.equal(readCheck('build', 'pnpm build | tail -3', 'Failed to compile.', 0), 'fail');
});

test('readCheck reads each kind of a joined command by its own result line', () => {
  const both = 'npx eslint a.ts | tail -3; npx vitest run | tail -3';
  const lintFailed = '✖ 1 problem (1 error, 0 warnings)\n Test Files  28 passed (28)\n      Tests  966 passed (966)';
  assert.equal(readCheck('typeLint', both, lintFailed, 0), 'fail');
  assert.equal(readCheck('test', both, lintFailed, 0), 'pass');
  const testFailed = 'Tests  2 failed | 10 passed (12)';
  assert.equal(readCheck('test', 'npx tsc --noEmit && npx vitest run', testFailed, 1), 'fail');
  assert.equal(readCheck('typeLint', 'npx tsc --noEmit && npx vitest run', testFailed, 1), 'pass', 'the test ran, so the type check before && passed');
  assert.equal(readCheck('typeLint', 'npx vitest run && npx tsc --noEmit', testFailed, 1), 'unread', 'the type check never ran');
});

test('readCheck reports a result that has not arrived yet', () => {
  assert.equal(readCheck('test', 'npx vitest run', 'Command running in background with ID: x', 0), 'later');
  assert.equal(readCheck('test', 'npx vitest run', '', null), 'later');
});

test('readCheck does not take text that only names a check for a check that ran', () => {
  const note = `python3 -c 'import sys\nprint(len(sys.argv))' '{"it"'"'"'s": "pnpm build 통과, npx tsc --noEmit 통과"}'`;
  assert.equal(readCheck('build', note, '2', 0), 'none');
  assert.equal(readCheck('typeLint', note, '2', 0), 'none');
  assert.equal(readCheck('build', note, '', 1), 'none', 'a failing note is not a failing build');
  assert.equal(readCheck('build', note, 'Command running in background with ID: x', 0), 'none');
  const committing = `python3 -c 'import subprocess, sys\nsubprocess.check_call(["git", "commit", "-m", sys.argv[1]])' 'it'"'"'s done: pnpm build 통과'`;
  assert.equal(readCheck('build', committing, '1 file changed, 7 insertions(+)', 0), 'none');
});

test('readCheck still reads checks a script or a nested shell really ran', () => {
  const script = `python3 -c 'import subprocess\nx = "it"'"'"'s"\nsubprocess.run("pnpm build", shell=True)'`;
  assert.equal(readCheck('build', script, '✓ Compiled successfully', 0), 'pass');
  assert.equal(readCheck('build', script, 'Failed to compile.', 0), 'fail');
  assert.equal(readCheck('test', `node -e 'const a = 1;\nassert.equal(a, 1)'`, '', 0), 'pass');
  assert.equal(readCheck('test', `node -e 'const a = 1;\nassert.equal(a, 2)'`, '', 1), 'fail');
  assert.equal(readCheck('typeLint', 'bash -lc "npx tsc --noEmit"', '', 0), 'pass');
  assert.equal(readCheck('typeLint', 'bash -lc "npx tsc --noEmit"', '', 2), 'fail');
});

test('readCheck uses the exit code a command printed for the check', () => {
  assert.equal(readCheck('build', 'pnpm run check > /x/check.log 2>&1; echo "exit=$?"; tail -3 /x/check.log', 'exit=0\nTime: 38s', 0), 'pass');
  assert.equal(readCheck('typeLint', 'pnpm run check > /x/check.log 2>&1; echo "exit=$?"; tail -3 /x/check.log', 'exit=1\nTime: 38s', 0), 'fail');
  assert.equal(readCheck('build', 'pnpm build > b.log 2>&1; echo "EXIT $?"', 'EXIT 0', 0), 'pass');
  assert.equal(readCheck('build', 'pnpm build > b.log 2>&1; echo "EXIT $?"', 'EXIT 2', 0), 'fail');
  assert.equal(readCheck('build', '{ pnpm run check; echo "check=$?"; pnpm run build; echo "build=$?"; } 2>&1 | grep =', 'check=0\nbuild=1', 0), 'fail', 'the last run of the kind decides');
  assert.equal(readCheck('test', 'npx vitest run > t.log; echo $?', '0', 0), 'pass');
});

test('readCheck takes a printed pipeline status only for the command it belongs to', () => {
  assert.equal(readCheck('build', 'pnpm build 2>&1 | tail -1; echo "exit=$?"', 'exit=0', 0), 'unread', '$? is the status of tail');
  assert.equal(readCheck('build', 'pnpm build 2>&1 | tail -1; echo "exit=${pipestatus[1]}"', 'exit=0', 0), 'pass', 'zsh counts from 1');
  assert.equal(readCheck('build', 'pnpm build 2>&1 | tail -1; echo "exit=${PIPESTATUS[0]}"', 'exit=1', 0), 'fail', 'bash counts from 0');
  assert.equal(readCheck('build', 'pnpm build 2>&1 | tail -1; echo "exit=${pipestatus[2]}"', 'exit=0', 0), 'unread');
  assert.equal(readCheck('build', 'pnpm build 2>&1 | tail -1; echo "exit=${pipestatus[1]}"', 'nothing', 0), 'unread', 'the number was filtered out');
});

test('readCheck does not let the last round of a loop hide an earlier failure', () => {
  const loop = 'for p in a b; do pnpm --dir $p run x; pnpm build > $p.log 2>&1; echo "exit=$?"; done';
  assert.equal(readCheck('build', loop, 'exit=1\nexit=0', 0), 'fail');
  assert.equal(readCheck('build', loop, 'exit=0\nexit=0', 0), 'pass');
  const twice = 'npx tsc --noEmit > t.log; echo "exit=$?"; pnpm build > b.log; echo "exit=$?"';
  assert.equal(readCheck('typeLint', twice, 'exit=1\nexit=0', 0), 'fail', 'each run has its own line');
  assert.equal(readCheck('build', twice, 'exit=1\nexit=0', 0), 'pass');
});

test('a passed push or commit hook is not a passed build', () => {
  const both = 'pnpm build > b.log 2>&1; git push 2>&1 | tail -2';
  assert.equal(readCheck('build', both, '[pre-push] 전체 검사 통과', 0), 'unread');
  assert.equal(readCheck('build', 'pnpm run check | tail -2', '전체 검사 통과', 0), 'pass');
});

test('testCounts returns the size and failures of a test run', () => {
  assert.deepEqual(testCounts('Test Files  1 failed | 27 passed (28)\n      Tests  4 failed | 986 passed (990)'), { total: 990, failed: 4 });
  assert.deepEqual(testCounts('Tests  920 passed (920)'), { total: 920, failed: 0 });
  assert.deepEqual(testCounts('ℹ tests 105\nℹ pass 103\nℹ fail 2'), { total: 105, failed: 2 });
  assert.equal(testCounts('no summary'), null);
});

test('isExplainedFailure needs a failure and the reason it is not from this change on one line', () => {
  assert.equal(isExplainedFailure('전체 990건 중 4건 실패는 기존 실패입니다.'), true);
  assert.equal(isExplainedFailure('4 tests failed, and the same 4 already fail on main.'), true);
  assert.equal(isExplainedFailure('4건 실패했습니다.\n기존 화면을 확인했습니다.'), false);
  assert.equal(isExplainedFailure('기존 동작을 유지했습니다.'), false);
});
