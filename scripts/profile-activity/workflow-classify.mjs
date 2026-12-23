// Classification rules for agent workflow metrics.
// Bump RULES_VERSION whenever a rule changes; values across versions are not comparable.
export const RULES_VERSION = 11;

export const VERIFY_KINDS = ['test', 'typeLint', 'build', 'runtime', 'review'];

// Skills: a skill is loaded when its SKILL.md is read (any tool or shell command), when the Skill tool runs,
// or when a person runs it as a slash command. Names stay inside the adapters; only counts leave them.
const SKILL_FILE = /skills\/(?:[\w.@-]+\/)*?([\w.-]+)\/SKILL\.md\b/g;
// Output-style skills only change how replies are worded; they are not a work routine (decision 2026-12-07).
const STYLE_SKILLS = new Set(['caveman', 'ultracave']);
export function isWorkSkill(name) {
  return typeof name === 'string' && Boolean(name) && !STYLE_SKILLS.has(name.split(':').at(-1));
}
// Work skills whose procedure includes a planning step (decision 2026-12-08). Loading one is a plan signal.
const PLAN_SKILLS = new Set([
  'plan', 'uniai-issue-workflow', 'task', 'claude-harness-task', 'writing-plans', 'executing-plans', 'brainstorming',
  'subagent-driven-development', 'openspec-propose', 'openspec-apply-change',
]);
export function isPlanSkill(name) {
  return typeof name === 'string' && PLAN_SKILLS.has(name.split(':').at(-1));
}
// Reading a Jira issue before working treats the issue as the work spec (decision 2026-12-08).
export function isIssueRead(toolName) {
  return typeof toolName === 'string' && /getJiraIssue$/i.test(toolName);
}
export function skillNamesIn(text) {
  if (typeof text !== 'string' || !text.includes('SKILL.md')) return [];
  return [...new Set([...text.matchAll(SKILL_FILE)].map((match) => match[1]))].filter(isWorkSkill);
}
// A review or verification skill or agent counts as a review check (design decision 2026-12-07).
const REVIEW_NAME = /(?:^|[^a-z])(?:review|reviewer|verif\w*|qa|audit)(?:$|[^a-z])|검토|검증/i;
export function isReviewName(name) {
  return typeof name === 'string' && REVIEW_NAME.test(name);
}
const BUILTIN_COMMANDS = new Set(['add-dir', 'agents', 'autocompact', 'bug', 'clear', 'compact', 'config', 'context', 'cost', 'doctor', 'effort', 'exit', 'export', 'fast', 'help', 'hooks', 'ide', 'init', 'login', 'logout', 'mcp', 'memory', 'model', 'output-style', 'permissions', 'plugin', 'plugins', 'release-notes', 'reload-plugins', 'remote-control', 'resume', 'rewind', 'status', 'statusline', 'terminal-setup', 'theme', 'usage', 'vim']);
export function slashSkillName(text) {
  const match = typeof text === 'string' ? /<command-name>\/?([\w:.-]+)<\/command-name>/.exec(text) : null;
  return match && !BUILTIN_COMMANDS.has(match[1]) && isWorkSkill(match[1]) ? match[1] : null;
}

const ORCA_BROWSER = /\borca\s+(?:eval|snapshot|click|goto|open|wait|fill|type|press|hover|screenshot|reload|tab\s+(?:open|new|select|switch)|computer\s+(?!--?help|help|capabilities|permissions)[a-z-]+)\b/;
const LOCAL_ADDRESS = /https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.localhost|[\w.-]+\.test)(?::\d+)?(?:\/|\b)/i;

// Orca called through a variable (O=/Applications/Orca.app/.../orca; $O eval ...) is still Orca (v8).
function orcaByName(command) {
  let out = command;
  for (const match of command.matchAll(/(?:^|[\s;&(])(\w+)=["']?[^\s;&'"]*\/orca["']?(?=[\s;&]|$)/g)) {
    out = out.replace(new RegExp(`"?\\$\\{?${match[1]}\\}?"?(?=\\s)`, 'g'), 'orca');
  }
  return out;
}

const PM = String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?`;

const VERIFY_RULES = [
  ['test', new RegExp(String.raw`\b(?:vitest|jest|pytest|playwright\s+test|node\s+--test|go\s+test|cargo\s+test|swift\s+test|xcodebuild\b[^\n]*\btest)\b|\b${PM}test(?::[\w-]+)?\b`)],
  ['typeLint', new RegExp(String.raw`\b(?:tsc|eslint|biome|ruff|mypy|stylelint|git\s+diff\s+(?:--cached\s+)?--check)\b|\bprettier\S*\s+(?:[^\n|;&]*\s)?--(?:check|list-different)\b|\b${PM}(?:lint|typecheck|type-check|check-types|check|format:check|gate|verify|validate)(?::[\w-]+)?\b`)],
  ['build', new RegExp(String.raw`\b(?:next\s+build|vite\s+build|turbo\s+(?:run\s+)?build|cargo\s+build|go\s+build|xcodebuild)\b|\b${PM}build(?:check)?(?::[\w-]+)?\b`)],
  ['runtime', /\bcurl\b[^\n|;&]*\b(?:localhost|127\.0\.0\.1|\[::1\]|[\w-]+\.localhost)\b|\bplaywright\s+(?:screenshot|pdf|open|codegen)\b|\bxcrun\s+simctl\b/],
];

const READ_SEGMENT = /^(?:cat|head|tail|less|rg|grep|egrep|find|fd|ls|tree|wc|jq|sed\s+-n|awk|git\s+(?:log|diff|show|status|blame|grep|ls-files))\b/;
const EDIT_COMMAND = /\bsed\s+-i\b|\bperl\s+-pi\b|\bapply_patch\b/;
const SAFE_REDIRECT_TARGET = /^(?:\/dev\/|\/tmp\/|\/private\/tmp\/|&\d)/;

function segments(command) {
  return command
    .split(/\n|&&|\|\||;|\|/)
    .map((part) => part.trim().replace(/^(?:\(|\{|sudo\s+|env\s+(?:\w+=\S+\s+)*|\w+=\S+\s+)+/, '').trim())
    .filter(Boolean);
}

// The shell layer of a command: heredoc bodies and quoted strings with spaces are script or text, not shell.
// Without this, `=>` in JavaScript, `a > b` in Python or `<div>` in a string read as file redirections (v6 fix).
function shellLayer(command) {
  return command
    .replace(/<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, (match) => match.slice(0, match.indexOf('\n')))
    .replace(/'[^'\n]*[\s][^']*'|'[^']*\n[^']*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*[\s](?:\\.|[^"\\])*"/g, '""');
}

const INLINE_SCRIPT = /\b(?:python3?|node)\b[^\n]*(?:<<|\s-[ce]\s)/;
const SCRIPT_WRITE = /\.write_text\(|\.write_bytes\(|open\([^)\n]*,\s*r?['"][wa]|writeFileSync\(|writeFile\(|appendFileSync\(/;
// Writes that record results rather than change the work: logs, reports, evidence, caches and app state.
const RECORD_PATH = /(?:^|\/)(?:logs?|reports?|evidence|tmp|cache|state|qa-supervision|Library)(?:\/|$)|\.codex\/(?:automations|sessions|memories|context)\/|(?:^|\/)CONTEXT-[\w.-]*\.md$|\.claude\/projects\/|(?:receipt|checkpoint|closeout|readback|manifest|ledger)[\w.-]*\.(?:json|md|txt)$|^\/(?:tmp|private\/tmp|dev)\/|\.log$/i;
export function isRecordPath(target) {
  return typeof target === 'string' && RECORD_PATH.test(target);
}
// Documents (requests, research notes, design notes, memory) have no test, lint or build to run, so writing only
// documents is not a change that needs a check (v11, decision 2026-12-23).
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json[c5]?|ya?ml|toml|(?:ba|z)?sh|py|rb|go|rs|swift|kts?|java|sql|s?css|less|html?|vue|svelte|svg|plist|env)$/i;
const DOC_PATH = /\.(?:mdx?|markdown|txt|rst)$/i;
export function isDocPath(target) {
  return typeof target === 'string' && DOC_PATH.test(target);
}
const WORK_FILE = /\.(?:tsx?|jsx?|mjs|cjs|s?css|html|vue|svelte|py|swift|kt|go|rs|ya?ml|toml|mdx?)$/i;

// Shell variables that hold a document path (F=notes/a.md).
function docVars(command) {
  return new Set([...command.matchAll(/(?:^|[\s;&(])(\w+)=(?:"([^"\n]*)"|'([^'\n]*)'|([^\s;&]+))/g)].filter((match) => isDocPath(match[2] ?? match[3] ?? match[4])).map((match) => match[1]));
}
function docTarget(target, vars) {
  const variable = /^\$\{?(\w+)\}?$/.exec(target);
  return isDocPath(target) || Boolean(variable && vars.has(variable[1]));
}

// An inline script that names a document and no other work file. A code file counts only as a whole quoted
// string: document text may mention code files.
function scriptWritesDocs(command) {
  if (!INLINE_SCRIPT.test(command) || !SCRIPT_WRITE.test(command)) return false;
  const files = [...command.matchAll(/(['"])([^'"\n]+)\1/g)].map((match) => match[2]);
  if (files.some((file) => !/\s/.test(file) && !isDocPath(file) && !RECORD_PATH.test(file) && (WORK_FILE.test(file) || CODE_FILE.test(file)))) return false;
  return files.some(isDocPath) || docVars(command).size > 0;
}

function scriptWritesWork(command) {
  if (!INLINE_SCRIPT.test(command) || !SCRIPT_WRITE.test(command)) return false;
  if (scriptWritesDocs(command)) return false;
  // A script that names record paths (logs, receipts, checkpoints) and no work file is recording results.
  const literals = [...command.matchAll(/['"]((?:~|\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+|[\w.@-]+\.[a-z]{1,5})['"]/gi)].map((match) => match[1]);
  const records = literals.filter((target) => RECORD_PATH.test(target));
  // Bare file names (no folder) are usually joined onto a record folder, so only paths count as work files.
  const work = literals.filter((target) => target.includes('/') && !RECORD_PATH.test(target) && WORK_FILE.test(target));
  const viaScratch = /open\(\s*f?['"]\$\{?\w+|os\.environ\[['"]TMPDIR|tempfile\./.test(command) || [...scratchVars(command)].some((name) => name !== 'TMPDIR');
  const recordsSomething = records.length > 0 || viaScratch || /CODEX_HOME|["']automations["']/.test(command);
  const patches = /\.replace\(|re\.sub\(|replaceAll\(/.test(command);
  if (recordsSomething && (work.length === 0 || !patches)) return false;
  return true;
}

// Commands that start by moving into a temporary folder work on scratch files, not on the deliverable.
const SCRATCH_CWD = /^\s*(?:(\w+)=["']?(?:\/private)?\/tmp\/\S*\s+)?(?:mkdir\s+-p\s+\S+\s*&&\s*)?cd\s+(?:["']?(?:\/private)?\/tmp\/|["']?\$\{?TMPDIR\b|["']?\$\{?(\w+)\}?["']?(?=[\s;&]))/;
export function inScratch(command) {
  const match = SCRATCH_CWD.exec(command);
  if (!match) return false;
  return match[2] === undefined || match[2] === match[1];
}

// Shell variables that hold a temporary path (S=/tmp/x, F=$(mktemp), D="$TMPDIR/y"): writes through them are scratch (v7).
function scratchVars(command) {
  const names = new Set();
  for (const match of command.matchAll(/(?:^|[\s;&(])(\w+)=["']?(?:(?:\/private)?\/tmp\/|\$\{?TMPDIR\b|\$\(\s*mktemp\b)/g)) names.add(match[1]);
  names.add('TMPDIR');
  return names;
}
function scratchTarget(target, vars) {
  const match = /^\$\{?(\w+)/.exec(target);
  return Boolean(match && vars.has(match[1]));
}

// sed -i / perl -pi on scratch or record files (the last argument of that command) is not a change (v8).
function inPlaceEditsWork(command) {
  if (/\bapply_patch\b/.test(command)) return true;
  const vars = scratchVars(command);
  const docs = docVars(command);
  return segments(command).some((part) => {
    if (!/\bsed\s+-i\b|\bperl\s+-pi\b/.test(part)) return false;
    const target = (part.trim().split(/\s+/).pop() ?? '').replace(/^["']|["']$/g, '');
    return !(SAFE_REDIRECT_TARGET.test(target) || RECORD_PATH.test(target) || docTarget(target, docs) || scratchTarget(target, vars));
  });
}

function writesFile(command) {
  if (inScratch(command)) return false;
  if (EDIT_COMMAND.test(command) && inPlaceEditsWork(command)) return true;
  if (scriptWritesWork(command)) return true;
  const shell = shellLayer(command);
  const vars = scratchVars(command);
  const docs = docVars(command);
  const counts = (target) => !SAFE_REDIRECT_TARGET.test(target) && !RECORD_PATH.test(target) && !docTarget(target, docs) && !scratchTarget(target, vars);
  for (const match of shell.matchAll(/(?:^|[\s;&|(])\d?>>?(?![=&>])\s*"?([^\s|;&<>()'"]+)/g)) if (counts(match[1])) return true;
  for (const match of shell.matchAll(/\btee\s+(?:-a\s+)?"?([^\s|;&"]+)/g)) if (counts(match[1])) return true;
  return false;
}

function runnableText(command) {
  // Heredoc bodies are script text, not shell commands; segments are joined so a pattern cannot span two commands.
  const shell = command.replace(/<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g, (match) => match.slice(0, match.indexOf('\n')));
  return segments(shell).filter((part) => !READ_SEGMENT.test(part) || /\bgit\s+diff\b[^\n]*--check\b/.test(part)).join('\n;\n');
}

// Git hooks that ran on commit or push (husky, lint-staged, pre-commit/pre-push checks), read from the command output (v9).
const HOOK_OUTPUT = /\[husky\]|\bhusky\b|lint-staged|check:pre-(?:push|commit)|Running tasks for staged files/;
export function isHookCommand(command) {
  return typeof command === 'string' && /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push)\b/.test(command) && !/--no-verify\b/.test(command);
}
// A commit closes the work: a change committed before any check stays unverified (v11).
export function isCommitCommand(command) {
  return typeof command === 'string' && segments(runnableText(command)).some((part) => /^git\s+(?:-[Cc]\s+\S+\s+)*commit\b/.test(part) && !/\s--dry-run\b/.test(part));
}
export function hookChecked(command, output) {
  return isHookCommand(command) && typeof output === 'string' && HOOK_OUTPUT.test(output);
}

// An ad-hoc assertion script (python/node via heredoc or -c/-e) counts as a test,
// unless it also changes work files (then it is an editing script that merely mentions assert).
function isInlineAssertion(command) {
  if (!INLINE_SCRIPT.test(command)) return false;
  if (scriptWritesWork(command) || scriptWritesDocs(command)) return false;
  if (!/(?:^|[\n;"'{]\s*)(?:await\s+)?assert\b(?:\.\w+)?\s*[(\w]/.test(command)) return false;
  // Checks of result records (logs, receipts, manifests, hashes of them) or of git state only are not tests of the work (v9).
  const literals = [...command.matchAll(/['"]((?:~|\.{0,2}\/)?[\w.@-]+(?:\/[\w.@-]+)+|[\w.@-]+\.[a-z]{1,5})['"]/gi)].map((match) => match[1]);
  if (literals.some((target) => RECORD_PATH.test(target)) || /CODEX_HOME|["']automations["']/.test(command)) return false;
  const work = literals.filter((target) => !RECORD_PATH.test(target) && WORK_FILE.test(target));
  if (work.length === 0 && /["']git["']\s*,/.test(command)) return false;
  return true;
}

// Returns the event kinds a shell command contributes, in a stable order.
export function classifyCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return [];
  const kinds = [];
  if (segments(command).some((part) => READ_SEGMENT.test(part))) kinds.push('read');
  if (writesFile(command)) kinds.push('edit');
  // Checks count only where a command runs them, not where a read command or quoted text names them (v9).
  const runnable = runnableText(command);
  for (const [kind, rule] of VERIFY_RULES) {
    if (rule.test(runnable) || (kind === 'test' && isInlineAssertion(command))) kinds.push(`verify:${kind}`);
  }
  // Orca's embedded browser and its desktop control are browser checks; a local address makes it a local preview (v7).
  if (ORCA_BROWSER.test(orcaByName(command))) kinds.push(LOCAL_ADDRESS.test(command) ? 'localPreview' : 'browser');
  if (/\bgh\s+pr\s+create\b/.test(command)) kinds.push('pr');
  return kinds;
}

const LOCAL_URL = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]|[\w.-]+\.localhost|[\w.-]+\.test)(?::\d+)?(?:\/|$)/i;

export function isLocalUrl(value) {
  return typeof value === 'string' && LOCAL_URL.test(value);
}

const CLAUDE_TOOL_KINDS = new Map([
  ['Read', ['read']], ['Grep', ['read']], ['Glob', ['read']], ['LS', ['read']], ['NotebookRead', ['read']],
  ['WebFetch', ['read']], ['WebSearch', ['read']],
  ['NotebookEdit', ['edit']],
  ['TodoWrite', ['plan']], ['mcp__ccd_turn__update_plan', ['plan']],
  ['ExitPlanMode', ['plan', 'ask']],
  ['Agent', ['delegate']], ['Task', ['delegate']], ['SendMessage', ['delegate']],
  ['AskUserQuestion', ['ask']],
]);

// Claude Code tool_use block → event kinds.
export function classifyClaudeTool(name, input = {}) {
  if (typeof name !== 'string') return [];
  if (/^(?:Edit|MultiEdit|Write)$/.test(name)) return isRecordPath(input?.file_path) || isDocPath(input?.file_path) ? [] : ['edit'];
  if (CLAUDE_TOOL_KINDS.has(name)) return CLAUDE_TOOL_KINDS.get(name);
  if (name === 'Bash') return classifyCommand(input?.command);
  if (/^mcp__(?:remote-devices__)?Claude_Browser__preview_start$/.test(name)) return input?.name || isLocalUrl(input?.url) ? ['localPreview'] : ['browser'];
  if (/^mcp__(?:remote-devices__)?Claude_Browser__|^mcp__claude-in-chrome__/.test(name)) {
    return isLocalUrl(input?.url) ? ['localPreview'] : ['browser'];
  }
  if (/^mcp__Claude_Code_iOS_Simulator__/.test(name)) return ['verify:runtime'];
  return [];
}

const CODEX_FUNCTION_KINDS = new Map([
  ['spawn_agent', ['delegate']],
  ['followup_task', ['delegate']],
  ['update_goal', ['plan']],
  ['update_plan', ['plan']],
  ['create_goal', ['plan']],
  ['update_running_summary', ['plan']],
  ['request_user_input', ['ask']],
]);

// Plans also live outside plan tools: an explicit request in the prompt, a numbered plan in a reply,
// or a plan document. These read text locally and return only a boolean.
const PLAN_WORD = /계획|플랜|\bplan(?:s|ning)?\b/i;
export function isPlanRequest(text) {
  return typeof text === 'string' && PLAN_WORD.test(text);
}
export function isPlanProposal(text) {
  if (typeof text !== 'string') return false;
  const steps = text.match(/^\s*\d+[.)]\s+\S/gm) ?? [];
  return steps.length >= 3 && /계획|단계|순서|진행|\b(?:plan|steps?)\b/i.test(text);
}
export function isPlanFile(filePath) {
  if (typeof filePath !== 'string') return false;
  const parts = filePath.split(/[\\/]/);
  const base = parts.at(-1) ?? '';
  return /\.(?:md|mdx|txt)$/i.test(base) && (/(?:^|[-_.])(?:plan|plans|spec|design|계획)(?:[-_.]|$)/i.test(base) || parts.slice(0, -1).some((part) => /^(?:plans?|specs?)$/i.test(part)));
}

export function classifyCodexFunction(name) {
  return CODEX_FUNCTION_KINDS.get(name) ?? [];
}

const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9-]+\/[A-Za-z0-9._-]+)\/pull\/(\d+)/g;

export function extractPrRefs(text) {
  if (typeof text !== 'string') return [];
  return [...new Set([...text.matchAll(PR_URL)].map((match) => `${match[1]}#${match[2]}`))];
}

export function countLines(text) {
  if (typeof text !== 'string' || text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

export function countDiffLines(diff) {
  let added = 0;
  let removed = 0;
  if (typeof diff !== 'string') return { added, removed };
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) added += 1;
    else if (line.startsWith('-') && !line.startsWith('---')) removed += 1;
  }
  return { added, removed };
}
