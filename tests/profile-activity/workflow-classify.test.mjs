import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyClaudeTool, classifyCodexFunction, classifyCommand, countDiffLines, countLines, extractPrRefs, isLocalUrl, isPlanFile, isPlanProposal, isPlanRequest } from '../../scripts/profile-activity/workflow-classify.mjs';
import { isCommitCommand, isPlanSkill, isIssueRead } from '../../scripts/profile-activity/workflow-classify.mjs';

test('classifyCommand recognizes verification commands', () => {
  const cases = [
    ['pnpm test', ['verify:test']],
    ['npm run test:unit -- --watch=false', ['verify:test']],
    ['npx vitest run src', ['verify:test']],
    ['node --test tests/profile-activity/*.test.mjs', ['verify:test']],
    ['npx playwright test e2e', ['verify:test']],
    ['pnpm typecheck', ['verify:typeLint']],
    ['npx tsc --noEmit', ['verify:typeLint']],
    ['yarn lint', ['verify:typeLint']],
    ['pnpm build', ['verify:build']],
    ['next build', ['verify:build']],
    ['curl -s http://localhost:3000/api/health', ['verify:runtime']],
    ['git diff --check', ['read', 'verify:typeLint']],
    ["python3 - <<'PY'\nfrom pathlib import Path\nassert Path('x').exists()\nPY", ['verify:test']],
    ['node -e "const assert=require(\'assert\'); assert.equal(1,1)"', ['verify:test']],
  ];
  for (const [command, expected] of cases) assert.deepEqual(classifyCommand(command), expected, command);
});

test('classifyCommand does not treat paths or words as verification', () => {
  for (const command of ['cat tests/foo.test.ts', 'ls src/build', 'git log --grep test', 'curl -s https://api.github.com/repos/x/y', 'echo latest', "python3 - <<'PY'\nprint('assertion free')\nPY", 'rg -n assert src', "python3 - <<'PY'\ns=open('t.mjs').read().replace('a','assert.equal(1,1)')\nopen('t.mjs','w').write(s)\nPY"]) {
    assert.equal(classifyCommand(command).some((kind) => kind.startsWith('verify:')), false, command);
  }
});

test('classifyCommand detects reads, edits and PR creation', () => {
  assert.deepEqual(classifyCommand('rg -n foo src | head -20'), ['read']);
  assert.deepEqual(classifyCommand('git diff --stat'), ['read']);
  assert.deepEqual(classifyCommand("sed -i '' 's/a/b/' src/x.ts"), ['edit']);
  assert.deepEqual(classifyCommand('cat > src/new.ts <<EOF\nx\nEOF'), ['read', 'edit']);
  assert.deepEqual(classifyCommand('pnpm test > /tmp/out.txt 2>&1'), ['verify:test']);
  assert.deepEqual(classifyCommand('node x.js >/dev/null'), []);
  assert.deepEqual(classifyCommand('gh pr create --fill'), ['pr']);
  assert.deepEqual(classifyCommand('pnpm lint && pnpm test'), ['verify:test', 'verify:typeLint']);
  assert.deepEqual(classifyCommand(''), []);
  assert.deepEqual(classifyCommand(undefined), []);
});

test('classifyClaudeTool maps tools to event kinds', () => {
  assert.deepEqual(classifyClaudeTool('Read', {}), ['read']);
  assert.deepEqual(classifyClaudeTool('Edit', {}), ['edit']);
  assert.deepEqual(classifyClaudeTool('Bash', { command: 'pnpm test' }), ['verify:test']);
  assert.deepEqual(classifyClaudeTool('ExitPlanMode', {}), ['plan', 'ask']);
  assert.deepEqual(classifyClaudeTool('Agent', {}), ['delegate']);
  assert.deepEqual(classifyClaudeTool('AskUserQuestion', {}), ['ask']);
  assert.deepEqual(classifyClaudeTool('mcp__Claude_Browser__navigate', { url: 'http://localhost:5173/' }), ['localPreview']);
  assert.deepEqual(classifyClaudeTool('mcp__Claude_Browser__navigate', { url: 'https://example.com/' }), ['browser']);
  assert.deepEqual(classifyClaudeTool('mcp__Claude_Browser__preview_start', { name: 'web' }), ['localPreview']);
  assert.deepEqual(classifyClaudeTool('mcp__Claude_Browser__computer', { action: 'screenshot' }), ['browser']);
  assert.deepEqual(classifyClaudeTool('mcp__Claude_Code_iOS_Simulator__control', { action: 'screenshot' }), ['verify:runtime']);
  assert.deepEqual(classifyClaudeTool('mcp__some_server__tool', {}), []);
});

test('classifyCodexFunction maps collaboration tools', () => {
  assert.deepEqual(classifyCodexFunction('spawn_agent'), ['delegate']);
  assert.deepEqual(classifyCodexFunction('request_user_input'), ['ask']);
  assert.deepEqual(classifyCodexFunction('wait'), []);
});

test('helpers', () => {
  assert.equal(isLocalUrl('http://app.localhost:3000/x'), true);
  assert.equal(isLocalUrl('https://localhost.example.com'), false);
  assert.deepEqual(extractPrRefs('see https://github.com/o/r/pull/12 and https://github.com/o/r/pull/12'), ['o/r#12']);
  assert.equal(countLines('a\nb\n'), 2);
  assert.equal(countLines('a\nb'), 2);
  assert.equal(countLines(''), 0);
  assert.deepEqual(countDiffLines('--- a\n+++ b\n@@\n-x\n+y\n+z\n'), { added: 2, removed: 1 });
});

test('plan signals outside plan tools: request, numbered proposal, plan document', () => {
  assert.equal(isPlanRequest('계획부터 세워줘'), true);
  assert.equal(isPlanRequest('Make a plan first'), true);
  assert.equal(isPlanRequest('fix the button'), false);
  assert.equal(isPlanProposal('진행 계획입니다.\n1. 읽기\n2. 수정\n3. 테스트'), true);
  assert.equal(isPlanProposal('1. a\n2. b'), false, 'two steps is a list, not a plan');
  assert.equal(isPlanProposal('결과\n1. 파일 a\n2. 파일 b\n3. 파일 c'), false, 'numbered results without plan wording');
  assert.equal(isPlanFile('docs/superpowers/plans/2026-12-05-auth.md'), true);
  assert.equal(isPlanFile('docs/agent-workflow-metrics-design.md'), true);
  assert.equal(isPlanFile('src/planner.ts'), false);
  assert.equal(isPlanFile('src/plan.ts'), false, 'only documents count');
  assert.deepEqual(classifyCodexFunction('update_running_summary'), ['plan']);
});

test('skill names come from SKILL.md paths and slash commands; review names are recognised', async () => {
  const { skillNamesIn, slashSkillName, isReviewName } = await import('../../scripts/profile-activity/workflow-classify.mjs');
  assert.deepEqual(skillNamesIn("sed -n '1,80p' /Users/x/.codex/skills/.system/review/SKILL.md && cat skills/git-workflow/SKILL.md"), ['review', 'git-workflow']);
  assert.deepEqual(skillNamesIn('cat README.md'), []);
  assert.deepEqual(skillNamesIn('cat ~/.codex/skills/caveman/SKILL.md'), [], 'output-style skills are not work routines');
  assert.equal(slashSkillName('<command-name>/superpowers:verification-before-completion</command-name>'), 'superpowers:verification-before-completion');
  assert.equal(slashSkillName('<command-name>/compact</command-name>'), null);
  assert.equal(slashSkillName('plain prompt'), null);
  for (const name of ['review', 'code-review', 'claude-harness-reviewer', 'verification-before-completion', 'qa', '검토']) assert.equal(isReviewName(name), true, name);
  for (const name of ['caveman', 'preview-start', 'requirements-grill', undefined]) assert.equal(isReviewName(name), false, String(name));
});

test('v5: script writes are edits; repo check scripts, prettier by path and playwright captures are checks', () => {
  assert.ok(classifyCommand("python3 - <<'PY'\nfrom pathlib import Path\np=Path('src/a.ts'); s=p.read_text(); assert 'x' in s; p.write_text(s.replace('x','y'))\nPY").includes('edit'));
  assert.ok(!classifyCommand("python3 - <<'PY'\nfrom pathlib import Path\nassert Path('x').exists()\nPY").includes('edit'));
  assert.deepEqual(classifyCommand('pnpm run check:pre-push'), ['verify:typeLint']);
  assert.deepEqual(classifyCommand('pnpm format:check'), ['verify:typeLint']);
  assert.ok(classifyCommand('node node_modules/prettier/bin/prettier.cjs --check src').includes('verify:typeLint'));
  assert.ok(!classifyCommand('node node_modules/prettier/bin/prettier.cjs --write src').includes('verify:typeLint'));
  assert.deepEqual(classifyCommand('npx playwright screenshot http://localhost:3000 out.png'), ['verify:runtime']);
  assert.deepEqual(classifyCodexFunction('followup_task'), ['delegate']);
  assert.deepEqual(classifyClaudeTool('SendMessage', {}), ['delegate']);
});

test('v6: shell comparisons and record writes are not edits; scratch folders are not the deliverable', async () => {
  const { isRecordPath, inScratch } = await import('../../scripts/profile-activity/workflow-classify.mjs');
  // `=>`, `>` comparisons and HTML inside quoted script text are not redirects.
  assert.ok(!classifyCommand("node -e 'const f = (a) => a > 1; console.log(\"<b>x</b>\")'").includes('edit'));
  assert.ok(!classifyCommand("python3 - <<'EOF'\nif a > b: print('<div>')\nEOF").includes('edit'));
  assert.ok(classifyCommand('echo x > src/a.ts').includes('edit'));
  // Logs, receipts and context records are results, not changes.
  assert.ok(!classifyCommand('npm test 2>&1 | tee logs/run.log').includes('edit'));
  assert.ok(!classifyCommand('echo ok > reports/qa-receipt.json').includes('edit'));
  assert.deepEqual(classifyClaudeTool('Write', { file_path: 'docs/feeds/CONTEXT-FEEDS.md' }), []);
  assert.deepEqual(classifyClaudeTool('Edit', { file_path: 'src/app.ts' }), ['edit']);
  assert.ok(isRecordPath('.codex/context/CONTEXT-X.md') && !isRecordPath('src/a.ts'));
  // Work done after moving into a temporary folder is scratch.
  assert.ok(inScratch('cd /private/tmp/x && sed -i "" s/a/b/ f.js'));
  assert.ok(inScratch('S=/private/tmp/x cd $S && cat > a.mjs <<EOF\nx\nEOF'));
  assert.ok(!inScratch('X=/opt cd $X && sed -i s/a/b/ a.ts'));
  assert.ok(classifyCommand('cd ~/proj && sed -i "" s/a/b/ src/a.ts').includes('edit'));
  assert.ok(!classifyCommand('cd /tmp/y && sed -i "" s/a/b/ a.ts').includes('edit'));
});

test('v7: writes through temp-path variables are scratch; Orca browser commands are browser checks', () => {
  assert.deepEqual(classifyCommand('S=/private/tmp/x; git diff > $S/review.diff'), ['read']);
  assert.ok(!classifyCommand('F=$(mktemp); cat > $F <<EOF\nx\nEOF').includes('edit'));
  assert.ok(!classifyCommand('git diff > "$TMPDIR/x.diff"').includes('edit'));
  assert.ok(classifyCommand('S=src; echo x > $S/a.ts').includes('edit'));
  assert.deepEqual(classifyCommand('orca goto http://localhost:3000/a'), ['localPreview']);
  assert.deepEqual(classifyCommand('S=/tmp/q; orca click e3 && orca snapshot > $S/.mark'), ['browser']);
  assert.deepEqual(classifyCommand('orca computer click --app Chrome'), ['browser']);
  assert.deepEqual(classifyCommand('orca terminal read --id 1'), []);
  assert.deepEqual(classifyCommand('orca computer --help'), []);
});

test('v8: Orca through a variable is Orca; in-place edits of scratch files are not changes', () => {
  assert.deepEqual(classifyCommand('O=/Applications/Orca.app/Contents/Resources/bin/orca; $O eval "document.title"'), ['browser']);
  assert.deepEqual(classifyCommand('O="/Applications/Orca.app/x/orca"; "$O" computer get-app-state --app Chrome'), ['browser']);
  assert.deepEqual(classifyCommand('O=/x/orca; $O goto http://localhost:5173/'), ['localPreview']);
  assert.ok(!classifyCommand('S=/private/tmp/x; sed -i "" s/a/b/ $S/scan.sh').includes('edit'));
  assert.ok(!classifyCommand('sed -i "" s/a/b/ /tmp/a.sh').includes('edit'));
  assert.ok(classifyCommand('sed -i "" s/a/b/ /tmp/a.sh && sed -i "" s/a/b/ src/b.ts').includes('edit'));
  assert.ok(classifyCommand('for f in src/*.ts; do sed -i "" s/a/b/ "$f"; done').includes('edit'));
});

test('v9: checks count where they run; record and git-state asserts are not tests; hook output is a lint check', async () => {
  const { hookChecked } = await import('../../scripts/profile-activity/workflow-classify.mjs');
  const verify = (c) => classifyCommand(c).filter((k) => k.startsWith('verify:'));
  assert.deepEqual(verify('cat vitest.config.mts | head'), []);
  assert.deepEqual(verify('tail -n 30 node_modules/.bin/tsc'), []);
  assert.deepEqual(verify('command -v pnpm\ntest -w ~/x'), []);
  assert.deepEqual(verify("python3 - <<'PY'\nprint('pnpm test')\nPY"), []);
  assert.deepEqual(verify('git diff --check'), ['verify:typeLint']);
  assert.deepEqual(verify('bash -lc "pnpm lint"'), ['verify:typeLint']);
  assert.deepEqual(verify('pnpm buildcheck'), ['verify:build']);
  assert.deepEqual(verify("python3 - <<'PY'\nimport json\nassert json.load(open('logs/qa/x/receipt.json'))\nPY"), []);
  assert.deepEqual(verify("python3 - <<'PY'\nimport subprocess\nassert not subprocess.check_output(['git','status','--porcelain'])\nPY"), []);
  assert.deepEqual(verify("python3 - <<'PY'\ns=open('src/a/b.ts').read()\nassert s\nPY"), ['verify:test']);
  assert.equal(hookChecked('git commit -m x', '[husky] → lint-staged ✔'), true);
  assert.equal(hookChecked('git commit --no-verify -m x', 'husky'), false);
  assert.equal(hookChecked('git push origin main', 'Everything up-to-date'), false);
});

test('v10: plan skills and issue reads', () => {
  assert.equal(isPlanSkill('uniai-issue-workflow'), true);
  assert.equal(isPlanSkill('superpowers:writing-plans'), true);
  assert.equal(isPlanSkill('review'), false);
  assert.equal(isPlanSkill('figma'), false);
  assert.equal(isIssueRead('atlassian.getJiraIssue'), true);
  assert.equal(isIssueRead('mcp__x__getJiraIssue'), true);
  assert.equal(isIssueRead('atlassian.listJiraIssueComments'), false);
});

test('v11: writing documents only is not a change that needs a check', () => {
  const edits = (command) => classifyCommand(command).includes('edit');
  assert.deepEqual(classifyClaudeTool('Write', { file_path: '/repo/notes/요청.md' }), []);
  assert.deepEqual(classifyClaudeTool('Edit', { file_path: 'docs/guide.mdx' }), []);
  assert.deepEqual(classifyClaudeTool('Edit', { file_path: 'src/report.scss' }), ['edit']);
  assert.deepEqual(classifyClaudeTool('Write', { file_path: 'tsconfig.json' }), ['edit']);
  assert.ok(!edits('cat > notes/문의.md <<EOF\nx\nEOF'));
  assert.ok(!edits('F=notes/answers.md; echo x >> "$F"'));
  assert.ok(!edits('sed -i "" s/a/b/ design/skeleton.md'));
  assert.ok(edits('sed -i "" s/a/b/ design/skeleton.md && sed -i "" s/a/b/ src/a.ts'));
  const script = (file, body = '') => `python3 - <<'PY'\nfrom pathlib import Path\np=Path('${file}'); s=p.read_text(); assert 'x' in s\np.write_text(s.replace('x','${body}y'))\nPY`;
  assert.deepEqual(classifyCommand(script('notes/팀/문의.md')), [], 'a document script is neither a change nor a test');
  assert.ok(!edits(script('notes/문의.md', 'see `src/a.tsx` ')), 'a code file named in the text is not the target');
  assert.ok(edits(script('src/a.tsx')));
  assert.ok(edits("python3 - <<'PY'\nfrom pathlib import Path\nfor f in ['README.md','src/a.ts']:\n  p=Path(f); p.write_text(p.read_text().replace('x','y'))\nPY"));
  for (const file of ['scripts/setup.sh', 'config.toml', 'data/i18n/ko.json', 'App.swift']) {
    assert.ok(edits(`python3 - <<'PY'\nfrom pathlib import Path\nPath('${file}').write_text('x')\nPath('README.md').write_text('y')\nPY`), file);
  }
});

test('v11: commits are recognised where they run', () => {
  assert.equal(isCommitCommand('git add a && git commit -m "x"'), true);
  assert.equal(isCommitCommand('git -C /repo commit --no-verify -m x'), true);
  assert.equal(isCommitCommand('git commit --dry-run'), false);
  assert.equal(isCommitCommand('git log --grep commit'), false);
  assert.equal(isCommitCommand('echo "git commit later"'), false);
});
