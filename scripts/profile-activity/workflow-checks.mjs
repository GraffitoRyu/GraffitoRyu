// Reads whether a check passed: which checks a shell command ran, and what its exit code and output say about each.
// Text is read on the device only; callers keep a fixed result word and test counts, never the text.
import { classifyCommand, isInlineAssertion } from './workflow-classify.mjs';

export const RESULT_KINDS = ['test', 'typeLint', 'build'];

const HEREDOC = /<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;
// The shell layer: heredoc bodies are dropped, and quoted text with spaces is masked so its characters are not operators.
export function shellLayer(command) {
  return command
    .replace(HEREDOC, (match) => match.slice(0, match.indexOf('\n')))
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) => (/\s/.test(quoted) ? 'Q' : quoted.slice(1, -1)));
}

// A whitespace check says nothing about whether the work is right.
const WHITESPACE_CHECK = /\bgit\s+(?:-[Cc]\s+\S+\s+)*diff\s+(?:--cached\s+|--staged\s+)?--check\b/g;

export function checkKinds(input) {
  if (typeof input !== 'string' || !input.trim()) return [];
  const kinds = classifyCommand(input.replace(WHITESPACE_CHECK, 'true'));
  return RESULT_KINDS.filter((kind) => kinds.includes(`verify:${kind}`));
}

const FAIL = {
  test: /\bFailed Tests\s+[1-9]|\b[1-9]\d* (?:failed|failing)\b|(?:#|ℹ)\s*fail\s+[1-9]|^\s*(?:FAIL|not ok)\b|AssertionError/m,
  typeLint: /error TS\d+|\b[1-9]\d* errors?\b|Code style issues|trailing whitespace\.|검사 실패/,
  build: /Failed to compile|Build (?:failed|error)|BUILD FAILED/i,
};
const PASS = {
  test: /\b[1-9]\d* (?:passed|passing)\b|(?:#|ℹ)\s*(?:pass\s+[1-9]|fail\s+0\b)|\b0 (?:failed|failures)\b|^\s*PASS\b|\bOK\b/m,
  typeLint: /\b0 errors?\b|All matched files use|전체 검사 통과/,
  build: /Compiled successfully|BUILD SUCCEEDED|\bbuilt in\b|\(Static\)|(?<!\[(?:pre-push|pre-commit|commit-msg)\] )전체 검사 통과/i,
};
const SCRIPT_FAIL = /ELIFECYCLE|ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL/;
const TRIVIAL = /^(?:echo|printf|true|exit|done|fi|\})\b/;

// A script that starts other commands may have run the check itself.
const STARTS_COMMANDS = /\bsubprocess\b|\bos\.system\(|\bexec(?:File)?(?:Sync)?\(|\bspawn(?:Sync)?\(/;
// `bash -lc "..."` runs its quoted text as shell.
const NESTED_SHELL = /\b(?:ba|z)?sh\s+-\w*c\s+(?:'([^']*)'|"((?:\\.|[^"\\])*)")/g;

// Ordered shell parts with the operator that follows each one. `raw` keeps quoted text for reading what was printed.
function parts(command) {
  const quotes = [];
  const layer = command
    .replace(NESTED_SHELL, (match, single, double) => single ?? double)
    .replace(HEREDOC, (match) => match.slice(0, match.indexOf('\n')))
    .replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (quoted) => (/\s/.test(quoted) ? `\u0001${quotes.push(quoted) - 1}\u0001` : quoted.slice(1, -1)));
  const pieces = layer.trim().split(/(\n|&&|\|\||;|\|)/);
  const out = [];
  for (let index = 0; index < pieces.length; index += 2) {
    const raw = pieces[index].replace(/\u0001(\d+)\u0001/g, (match, at) => quotes[at].slice(1, -1));
    const text = pieces[index].replace(/\u0001\d+\u0001/g, 'Q').trim();
    if (text) out.push({ text, raw, next: pieces[index + 1] ?? null, kinds: checkKinds(text) });
    else if (out.length > 0 && pieces[index + 1]) out.at(-1).next = pieces[index + 1];
  }
  if (out.length > 0) out.at(-1).next = null;
  return out;
}

// The exit code of the part at `at` when the command printed it (`echo "exit=$?"`), or null.
function printedStatus(list, at, text) {
  let start = at;
  while (start > 0 && list[start - 1].next === '|') start -= 1;
  let end = at;
  while (list[end]?.next === '|') end += 1;
  const echo = list[end + 1];
  if (!echo || list[end].next === '||' || !/^\(?\s*(?:echo|printf)\b/.test(echo.text)) return null;
  const position = at - start;
  const own = [];
  if (end === at) own.push(String.raw`\$\?`);
  own.push(String.raw`\$\{pipestatus\[${position + 1}\]\}`, String.raw`\$\{PIPESTATUS\[${position}\]\}`);
  const label = new RegExp(String.raw`(?:echo|printf)\s+(?:-\w+\s+)*([^$]*)(?:${own.join('|')})`).exec(echo.raw)?.[1];
  if (label === undefined) return null;
  const escaped = label.replace(/^["']/, '').trimStart().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = [...text.matchAll(new RegExp(`^${escaped ? `.*?${escaped}` : '\\s*'}(\\d+)\\b`, 'gm'))].map((match) => Number(match[1]));
  // Several checks may print the same label, one line each; more lines than that come from a loop, where any failure counts.
  const same = list.map((part, index) => ({ index, raw: part.raw })).filter(({ raw }) => raw.trim() === echo.raw.trim());
  if (found.length === same.length) return found[same.findIndex(({ index }) => index === end + 1)];
  return found.length > 0 ? Math.max(...found) : null;
}

const plain = (text) => String(text ?? '').replace(/\u001b\[[\d;]*m/g, '');

// 'pass' | 'fail' | 'later' (the result comes in another record) | 'unread' (this command cannot tell) |
// 'none' (the command only carries text that names the check).
export function readCheck(kind, command, output, exitCode) {
  const text = plain(output);
  const list = parts(command);
  const at = list.findLastIndex((part) => part.kinds.includes(kind));
  const asserts = at < 0 && kind === 'test' && isInlineAssertion(command);
  if (at < 0 && !asserts) {
    if (!STARTS_COMMANDS.test(command)) return 'none';
    return FAIL[kind].test(text) ? 'fail' : PASS[kind].test(text) ? 'pass' : 'none';
  }
  if (exitCode === null || exitCode === undefined || /running in (?:the )?background/i.test(text)) return 'later';
  const kinds = new Set(list.flatMap((part) => part.kinds));
  const printed = at < 0 ? null : printedStatus(list, at, text);
  if (printed === 0) return 'pass';
  if (printed !== null) return list[at].kinds.some((other) => other !== kind && FAIL[other].test(text)) && !FAIL[kind].test(text) ? 'unread' : 'fail';
  if (FAIL[kind].test(text) || (kinds.size <= 1 && SCRIPT_FAIL.test(text))) return 'fail';
  if (PASS[kind].test(text)) return 'pass';

  // An inline assertion script is one part of its own; its exit code is the result.
  if (asserts) return exitCode === 0 ? 'pass' : 'fail';
  const layer = shellLayer(command);
  const stops = /\bset\s+-\w*e/.test(layer);
  const piped = /\bset\s+-\w*o\s+pipefail\b|\bset\s+-\w*\s*-o\s+pipefail\b/.test(layer);
  const after = list.slice(at, -1).map((part) => part.next);
  const hidden = after.some((operator) => (operator === '|' ? !piped : operator === '||' || (operator !== '&&' && !stops)));
  if (exitCode === 0 && !hidden) return 'pass';
  if (exitCode !== 0) {
    const failedAt = list.findIndex((part) => part.kinds.some((other) => other !== kind && FAIL[other].test(text)));
    if (failedAt > at && !hidden) return 'pass';
    if (failedAt >= 0) return 'unread';
    return list.slice(at + 1).every((part) => TRIVIAL.test(part.text)) ? 'fail' : 'unread';
  }
  // The exit code is hidden and the output says nothing. Type and lint checks are silent when they pass; others are not.
  return kind === 'typeLint' ? 'pass' : 'unread';
}

export function testCounts(output) {
  const text = plain(output);
  let found = null;
  for (const [, body, total] of text.matchAll(/\bTests\s+([^\n]*?)\((\d+)\)/g)) {
    const failed = Number(/\b(\d+) failed\b/.exec(body)?.[1] ?? 0);
    if (!found || Number(total) >= found.total) found = { total: Number(total), failed };
  }
  if (found) return found;
  const total = /(?:#|ℹ)\s*tests\s+(\d+)/.exec(text);
  return total ? { total: Number(total[1]), failed: Number(/(?:#|ℹ)\s*fail\s+(\d+)/.exec(text)?.[1] ?? 0) } : null;
}

// A report line that names a failure and says it was there before this work or does not come from it.
const NAMES_FAILURE = /실패|\bfail(?:s|ed|ing|ures?)?\b/i;
const NOT_THIS_CHANGE = /(?:기존|원래|이전부터|작업 ?전부터|수정 ?전부터|기준 커밋|병합 ?전부터|이전 기록|변경 전 (?:코드|원격|브랜치)|변경 ?(?:탓|때문)[은이]? ?아|똑같이 실패|이전 \w+ 코드|이번에 바꾸지 않은|이번 (?:변경|수정|작업)[^\n]{0,12}(?:때문|관계|무관|없)|관계없|관련 없|무관)|\bpre-?existing\b|\balready fail|\bunrelated\b|\bfails? on (?:main|the base)/i;
export function isExplainedFailure(text) {
  return typeof text === 'string' && text.split('\n').some((line) => NAMES_FAILURE.test(line) && NOT_THIS_CHANGE.test(line));
}
