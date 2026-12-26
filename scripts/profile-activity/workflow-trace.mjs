// Session log (JSONL) → the marks needed to judge closed tasks: product edits, check results, issues closed,
// work handed to another agent, prompts, and whether a report explained a failure.
// Repositories and issue keys leave this module as digests only; prompts, commands and output never do.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkKinds, isExplainedFailure, readCheck, shellLayer, testCounts } from './workflow-checks.mjs';
import { classifyCommand, hookChecked, isCommitCommand, isDocPath, isRecordPath } from './workflow-classify.mjs';

export const digest = (value) => createHash('sha256').update(String(value)).digest('hex').slice(0, 24);

// ---- where the work happened -------------------------------------------------------------------

// A removed worktree has no .git left on disk, so the usual worktree folders are known by their shape.
const WORKTREE = /^.*?\/(?:\.orca-worktrees\/[^/]+|\.claude\/worktrees|\.worktrees|worktrees)\/[^/]+(?=\/|$)/;
// Folders a build makes; when they are gone they are still part of their repository.
const GENERATED = /^(?:\..*|dist|build|out|coverage|node_modules)$/;
const TEMPORARY = /^\/(?:private\/)?(?:tmp|var)\//;

// Returns (file or folder, session folder) → repository or worktree root, or null outside one.
export function laneResolver({ isRoot = (dir) => existsSync(path.join(dir, '.git')), exists = existsSync } = {}) {
  const known = new Map();
  const root = (dir) => {
    if (known.has(dir)) return known.get(dir);
    const parent = path.dirname(dir);
    const found = isRoot(dir) ? dir : parent === dir ? null : root(parent);
    known.set(dir, found);
    return found;
  };
  return (target, cwd = null) => {
    if (typeof target !== 'string' || !path.isAbsolute(target) || TEMPORARY.test(target)) return null;
    const worktree = WORKTREE.exec(target)?.[0];
    if (worktree) return worktree;
    const found = root(path.normalize(target));
    if (found) {
      // A checkout kept directly inside another repository and removed since: its folder is missing right under the root.
      const [first, ...rest] = path.relative(found, path.normalize(target)).split(path.sep);
      const isFolder = rest.length > 0 || !path.extname(first);
      return first && isFolder && !GENERATED.test(first) && !exists(path.join(found, first)) ? path.join(found, first) : found;
    }
    // The session's own folder is gone: treat it as the root it was.
    return cwd && `${target}/`.startsWith(`${cwd}/`) && !exists(cwd) ? cwd : null;
  };
}

// ---- what counts as a product edit --------------------------------------------------------------

const PRODUCT_FILE = /\.(?:[cm]?[jt]sx?|json[c5]?|ya?ml|toml|(?:ba|z)?sh|py|rb|go|rs|swift|kts?|java|sql|s?css|less|html?|vue|svelte|svg|plist|lock)$/i;
const SCRATCH_FILE = /\.(?:raw|tmp|patch|diff|log|out|snapshot)$|(?:^|\/)_?tmp\/|(?:^|\/)scratch(?:pad)?\/|chat-scratch|(?:^|\/)node_modules\//i;
const isProduct = (file) => typeof file === 'string' && file !== '' && !SCRATCH_FILE.test(file) && !isRecordPath(file) && !isDocPath(file);

const PATH_LITERAL = /['"]([\w@./()[\]-]+\.[a-z0-9]{1,8})['"]/gi;
const WRITE_CALL = /(?:writeFileSync|writeFile|appendFileSync)\(\s*([^,\n]+),|open\(\s*([^,)\n]+),\s*r?['"][wa]|([\w.]+|Path\([^)\n]*\))\.write_(?:text|bytes)\(/g;
// Files an inline script writes. A name is followed to the one path it holds; when that is not possible,
// every path in the script counts except installed packages.
function scriptTargets(script) {
  const targets = [];
  for (const match of script.matchAll(WRITE_CALL)) {
    const target = (match[1] ?? match[2] ?? match[3]).trim();
    const literal = /^(?:Path\(\s*)?['"]([^'"]+)['"]\s*\)?$/.exec(target)?.[1];
    const held = literal ? [literal] : /^\w+$/.test(target) ? [...script.matchAll(new RegExp(`\\b${target}\\s*=\\s*(?:Path\\(\\s*)?['"]([^'"\\n]+)['"]`, 'g'))].map((found) => found[1]) : [];
    if (held.length > 0) targets.push(...held);
    else targets.push(...[...script.matchAll(PATH_LITERAL)].map((found) => found[1]).filter((file) => file.includes('/') && !file.includes('node_modules/')));
  }
  return targets;
}

const LEADING_CD = /^\s*(?:\w+=\S+\s+)*cd\s+["']?((?:\\.|[^\s"';&|])+)/;
function shellProductEdits(command) {
  if (!classifyCommand(command).includes('edit')) return [];
  const layer = shellLayer(command);
  const targets = [];
  // What a page or a local server printed, kept in a hidden file, is a look at the work and not the work.
  const looks = classifyCommand(command).some((kind) => ['browser', 'localPreview', 'verify:runtime'].includes(kind));
  for (const match of layer.matchAll(/(?:^|[\s;&|(])\d?>>?(?![=&>])\s*([^\s|;&<>()]+)/g)) if (!looks || !path.basename(match[1]).startsWith('.')) targets.push(match[1]);
  for (const match of layer.matchAll(/\btee\s+(?:-a\s+)?([^\s|;&]+)/g)) targets.push(match[1]);
  for (const part of layer.split(/\n|&&|\|\||;|\|/)) if (/\bsed\s+-i\b|\bperl\s+-pi\b/.test(part)) targets.push(...part.trim().split(/\s+/).slice(2));
  for (const match of command.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) targets.push(match[1].trim());
  if (/\b(?:python3?|node)\b/.test(layer)) targets.push(...scriptTargets(command));
  return targets.filter((target) => !/^[$&]/.test(target) && PRODUCT_FILE.test(target) && isProduct(target));
}

// ---- shared recorder ----------------------------------------------------------------------------

const ISSUE_KEY = /(?<![A-Za-z0-9])[A-Z][A-Z0-9]+-\d+(?![A-Za-z0-9])/g;
const issueKeys = (text) => (typeof text === 'string' ? [...new Set(text.match(ISSUE_KEY) ?? [])] : []);
// The status names that mean the person closed the task.
const CLOSED_STATUS = /^(?:완료|Done)$|배포 ?완료$/i;
function landedStatus(text) {
  return /"status"\s*:\s*\{(?:[^{}]|\{[^{}]*\})*?"name"\s*:\s*"([^"]+)"/.exec(String(text).replace(/\\+"/g, '"').replace(/"statusCategory"\s*:\s*\{[^{}]*\}\s*,?/g, ''))?.[1] ?? null;
}
const HANDOFF_COMMAND = /\borchestration\s+(?:worker-start|dispatch)\b(?![^\n;&|]*--help)/g;
const HOOK_PASSED = /전체 검사 통과|pre-push[^\n]*(?:통과|passed)/;
const fromUrl = (value) => (typeof value === 'string' && value.startsWith('file://') ? decodeURIComponent(value.slice(7)) : value);

function recorder(source, laneFor) {
  const trace = { source, session: null, parent: null, events: [], lanes: {}, refs: [], named: [] };
  const refs = new Set();
  const named = new Set(); // issues a commit, a branch or the title of the assignment names
  const lane = (target, cwd) => {
    const root = laneFor(target, cwd);
    if (!root) return null;
    const id = digest(root);
    trace.lanes[id] ??= issueKeys(path.basename(root).toUpperCase()).map(digest);
    return id;
  };
  const resolve = (target, cwd) => {
    const file = fromUrl(target).replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/, os.homedir());
    return path.isAbsolute(file) ? file : path.resolve(cwd ?? '/', file);
  };
  const mark = (event) => { trace.events.push(event); return event; };
  const refer = (text) => { for (const key of issueKeys(text)) refs.add(digest(key)); };
  return {
    trace,
    mark,
    refer,
    edit(files, cwd, at) {
      const lanes = new Set(files.filter(isProduct).map((file) => lane(resolve(file, cwd), cwd)).filter(Boolean));
      for (const id of lanes) mark({ k: 'edit', at, lane: id });
    },
    // Returns a function that takes the command's output and exit code when they arrive.
    command(command, cwd, at) {
      const layer = shellLayer(command);
      const moved = [...layer.matchAll(/(?:\bcd|\bgit\s+-C|\s--dir|\s--prefix|\bpnpm\s+-C)\s+([^\s;&|)]+)/g)].map((match) => match[1]).filter((dir) => !/[$`]/.test(dir.replace(/^\$\{?HOME\}?/, '')));
      const base = LEADING_CD.test(layer) && moved.length > 0 ? resolve(moved[0], cwd) : cwd;
      this.edit(shellProductEdits(command), base, at);
      if (/\bgit\b[^\n]*\b(?:commit|switch|checkout|branch|worktree)\b/.test(layer)) {
        refer(command);
        for (const key of issueKeys(command)) named.add(digest(key));
      }
      const lanes = [...new Set(moved.map((dir) => lane(resolve(dir, cwd), cwd)).filter(Boolean))];
      if (lanes.length === 0) lanes.push(lane(cwd ?? '', cwd));
      const checks = lanes.filter(Boolean).flatMap((id) => checkKinds(command).map((kind) => mark({ k: 'check', at, lane: id, kind, result: 'later' })));
      const handoffs = [...layer.matchAll(HANDOFF_COMMAND)].length;
      return {
        checks,
        settle(output, exitCode) {
          for (const check of checks) {
            check.result = readCheck(check.kind, command, output, exitCode);
            if (check.kind === 'test') Object.assign(check, testCounts(output) ?? {});
          }
          if (exitCode === 0 && handoffs > 0) mark({ k: 'handoff', at, count: Math.max(handoffs, new Set(output.match(/\bctx_\w+/g) ?? []).size) });
          if (exitCode === 0 && isCommitCommand(command)) for (const id of lanes.filter(Boolean)) mark({ k: 'commit', at, lane: id });
          // A commit or push whose hook printed its result is a lint check that passed.
          const hookPassed = /\bgit\b[^\n]*\b(?:commit|push)\b/.test(layer) && HOOK_PASSED.test(output);
          if (checks.length === 0 && (hookPassed || (exitCode === 0 && hookChecked(command, output)))) {
            for (const id of lanes.filter(Boolean)) mark({ k: 'check', at, lane: id, kind: 'typeLint', result: 'pass' });
          }
        },
      };
    },
    transition(issue, output, at) {
      if (typeof issue !== 'string') return;
      refer(issue);
      const status = landedStatus(output);
      if (status && CLOSED_STATUS.test(status)) mark({ k: 'close', at, issue: digest(issue) });
    },
    prompt(text, at) {
      // The first line that names an issue is the title of the assignment.
      if (!trace.events.some((event) => event.k === 'prompt')) {
        const title = text.split('\n').find((line) => issueKeys(line).length > 0);
        for (const key of issueKeys(title)) named.add(digest(key));
      }
      refer(text);
      mark({ k: 'prompt', at });
    },
    report(text, at) { if (isExplainedFailure(text)) mark({ k: 'explained', at }); },
    done() {
      trace.events = trace.events.filter((event) => event.result !== 'none').sort((left, right) => left.at - right.at);
      trace.refs = [...refs].sort();
      trace.named = [...named].sort();
      return trace;
    },
  };
}

function* records(lines) {
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const entry = JSON.parse(line);
      if (entry && typeof entry === 'object') yield entry;
    } catch { /* unknown lines are counted by the session parser */ }
  }
}

const blockText = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.filter((block) => /text$/i.test(block?.type ?? '') || typeof block?.text === 'string').map((block) => block.text ?? '').join('\n') : '');

// ---- Claude Code --------------------------------------------------------------------------------

export function traceClaudeSession(lines, { laneFor }) {
  const to = recorder('claude-code', laneFor);
  const waiting = new Map();
  const background = new Map();
  const readBack = (text, exitCode) => {
    for (const [id, checks] of background) {
      if (!text.includes(id)) continue;
      for (const { check, command } of checks) {
        const result = exitCode === null ? readCheck(check.kind, `${command} | cat`, text, 0) : readCheck(check.kind, command, text, exitCode);
        if (result === 'pass' || result === 'fail') Object.assign(check, { result }, check.kind === 'test' ? testCounts(text) ?? {} : {});
      }
    }
  };
  for (const entry of records(lines)) {
    if (entry.type !== 'user' && entry.type !== 'assistant') continue;
    const at = Date.parse(entry.timestamp ?? '');
    if (!Number.isFinite(at)) continue;
    to.trace.session ??= entry.sessionId ?? null;
    const content = entry.message?.content;
    const cwd = entry.cwd ?? null;
    if (entry.type === 'user') {
      let results = false;
      for (const block of Array.isArray(content) ? content : []) {
        if (block?.type !== 'tool_result') continue;
        results = true;
        const text = blockText(block.content);
        const exitCode = block.is_error ? Number(/^Exit code (\d+)/.exec(text)?.[1] ?? 1) : 0;
        waiting.get(block.tool_use_id)?.(text, exitCode);
        waiting.delete(block.tool_use_id);
      }
      const text = blockText(content).trim();
      const finished = /<task-id>/.test(text) ? /exit code (\d+)/.exec(text) : null;
      if (finished) readBack(text, Number(finished[1]));
      if (!results && text && !entry.isSidechain && !entry.isMeta && !entry.isCompactSummary && entry.toolUseResult === undefined && !/^<|^\[Request interrupted/.test(text)) to.prompt(text, at);
      continue;
    }
    for (const block of Array.isArray(content) ? content : []) {
      if (block?.type === 'text' && !entry.isSidechain) to.report(block.text, at);
      if (block?.type !== 'tool_use' || typeof block.name !== 'string') continue;
      const input = block.input ?? {};
      if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/.test(block.name)) {
        const file = input.file_path ?? input.notebook_path;
        if (typeof file === 'string') to.edit([file], cwd, at);
      } else if (block.name === 'Bash' && typeof input.command === 'string') {
        const run = to.command(input.command, cwd, at);
        const { command } = input;
        waiting.set(block.id, (text, exitCode) => {
          run.settle(text, exitCode);
          const id = /running in (?:the )?background with ID:\s*([\w-]+)/i.exec(text)?.[1];
          if (id && run.checks.length > 0) background.set(id, run.checks.map((check) => ({ check, command })));
          else if ([...background.keys()].some((known) => command.includes(known))) readBack(`${[...background.keys()].filter((known) => command.includes(known)).join(' ')}\n${text}`, null);
        });
      } else if (/^(?:Agent|Task)$/.test(block.name)) to.mark({ k: 'handoff', at, count: 1 });
      else if (/transitionJiraIssue$/.test(block.name) || (/executeWrite$/.test(block.name) && /transitionJiraIssue/i.test(input.name ?? ''))) {
        const issue = (input.inputs ?? input).issueIdOrKey;
        waiting.set(block.id, (text, exitCode) => { if (exitCode === 0) to.transition(issue, text, at); });
      } else {
        if (/JiraIssue/i.test(block.name)) to.refer((input.inputs ?? input).issueIdOrKey);
        const asked = JSON.stringify(input);
        const known = [...background.keys()].filter((id) => asked.includes(id));
        if (known.length > 0) waiting.set(block.id, (text) => readBack(`${known.join(' ')}\n${text}`, null));
      }
    }
  }
  return to.done();
}

// ---- Codex --------------------------------------------------------------------------------------

function commandText(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command)) return '';
  return command.length >= 3 && /(?:^|\/)(?:ba|z)?sh$/.test(command[0]) ? String(command.at(-1)) : command.map(String).join(' ');
}

export function traceCodexSession(lines, { laneFor }) {
  const to = recorder('codex', laneFor);
  let cwd = null;
  let subagent = false;
  for (const entry of records(lines)) {
    const payload = entry.payload ?? {};
    if (entry.type === 'session_meta') {
      to.trace.session ??= payload.id ?? payload.session_id ?? null;
      cwd ??= fromUrl(payload.cwd) ?? null;
      const spawn = payload.source && typeof payload.source === 'object' ? payload.source.subagent : null;
      if (spawn) {
        subagent = true;
        to.trace.parent = spawn.thread_spawn?.parent_thread_id ?? null;
      }
      continue;
    }
    if (entry.type === 'turn_context') {
      cwd = fromUrl(payload.cwd) ?? cwd;
      continue;
    }
    const at = Date.parse(entry.timestamp ?? '');
    if (!Number.isFinite(at)) continue;
    if (entry.type === 'response_item' && payload.type === 'function_call' && payload.name === 'spawn_agent') to.mark({ k: 'handoff', at, count: 1 });
    if (entry.type !== 'event_msg' || payload.type !== 'item_completed') continue;
    const item = payload.item ?? {};
    const text = () => blockText(item.content);
    if (item.type === 'CommandExecution') to.command(commandText(item.command), fromUrl(item.cwd) ?? cwd, at).settle(item.aggregated_output ?? '', item.exit_code ?? null);
    else if (item.type === 'FileChange') to.edit(Object.keys(item.changes ?? {}), cwd, at);
    else if (item.type === 'UserMessage' && !subagent) to.prompt(text(), at);
    else if (item.type === 'AgentMessage' && !subagent) to.report(text(), at);
    else if (item.type === 'McpToolCall') {
      let input = item.arguments ?? {};
      if (typeof input === 'string') try { input = JSON.parse(input || '{}'); } catch { input = {}; }
      if (/transitionJiraIssue$/i.test(item.tool ?? '')) {
        if (!item.error && item.status !== 'failed') to.transition((input.inputs ?? input).issueIdOrKey, JSON.stringify(item.result ?? ''), at);
      } else if (/JiraIssue$/i.test(item.tool ?? '')) to.refer((input.inputs ?? input).issueIdOrKey);
      else if (item.server === 'codex_app' && item.tool === 'create_thread') to.mark({ k: 'handoff', at, count: 1 });
    }
  }
  return to.done();
}
