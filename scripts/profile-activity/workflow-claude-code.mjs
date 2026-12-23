// Claude Code session transcript (JSONL) → common workflow turns.
// Reads structure only; prompt, response and command text never leave this module.
import { classifyClaudeTool, countLines, hookChecked, isCommitCommand, isHookCommand, extractPrRefs, isPlanFile, isPlanProposal, isPlanRequest, isPlanSkill, isIssueRead, isReviewName, isWorkSkill, skillNamesIn, slashSkillName } from './workflow-classify.mjs';

const KNOWN_TYPES = new Set([
  'user', 'assistant', 'system', 'attachment', 'summary', 'pr-link', 'file-history-snapshot', 'file-history-delta',
  'queue-operation', 'session-owner', 'data-flow-records', 'atis-latch', 'last-prompt', 'api-request-shape',
  'api-request-blob', 'api-request', 'ai-title', 'tools-used', 'cost-state', 'mode', 'relocated', 'custom-title',
  'agent-name', 'bridge-session', 'derived-from', 'denial-counts', 'api-request-route',
  // A copy of a tool_use block already counted from its assistant record, and artifact bookkeeping.
  'call-started', 'artifact-autoreact-ledger',
]);

const INTERRUPT = /^\[Request interrupted by user/;
// Only denials a person made count as interventions; rule- or classifier-based blocks do not.
const HUMAN_DENIAL_KINDS = new Set(['user-rejected', 'interrupted', 'cancelled']);
const LEGACY_HUMAN_DENIAL = /The user doesn't want to proceed with this tool use/;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((block) => block?.type === 'text').map((block) => block.text ?? '').join('\n');
}

function isToolResult(content) {
  return Array.isArray(content) && content.some((block) => block?.type === 'tool_result');
}

function isHumanPrompt(entry) {
  if (entry.type !== 'user' || entry.isSidechain || entry.isMeta || entry.isCompactSummary || entry.toolUseResult !== undefined) return false;
  const content = entry.message?.content;
  if (isToolResult(content)) return false;
  const text = textOf(content).trim();
  if (!text || INTERRUPT.test(text)) return false;
  return !/^<(?:local-command-stdout|local-command-stderr|bash-stdout|bash-stderr|system-reminder)/.test(text);
}

function container(sessionId, startedAt) {
  return { source: 'claude-code', session: sessionId, startedAt, events: [], lines: { added: 0, removed: 0 }, usage: { input: 0, cacheRead: 0, output: 0 }, prs: [] };
}

export function parseClaudeSession(lines) {
  const parse = { totalRecords: 0, unknownRecords: 0 };
  const turns = [];
  const seenUsage = new Set();
  const prCommandIds = new Set();
  const hookCommands = new Map();
  const commitIds = new Set();
  const looseUsage = [];
  // Sidechain activity outside any human turn (a separate subagent transcript) is attached to the parent later.
  const orphan = container(null, null);
  let sessionId = null;
  let turn = null;
  // A review skill loaded twice in one turn is one review; skill names are dropped here.
  const reviewSkills = new WeakMap();
  const addSkill = (target, name, at) => {
    target.events.push({ kind: 'skill', at });
    if (isPlanSkill(name)) target.events.push({ kind: 'plan', at });
    if (!isReviewName(name)) return;
    if (!reviewSkills.has(target)) reviewSkills.set(target, new Set());
    const seen = reviewSkills.get(target);
    if (!seen.has(name)) target.events.push({ kind: 'verify:review', at });
    seen.add(name);
  };

  for (const line of lines) {
    if (!line.trim()) continue;
    parse.totalRecords += 1;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      parse.unknownRecords += 1;
      continue;
    }
    if (!entry || typeof entry !== 'object' || !KNOWN_TYPES.has(entry.type)) {
      parse.unknownRecords += 1;
      continue;
    }
    sessionId ??= entry.sessionId ?? null;
    const at = entry.timestamp ?? null;

    if (isHumanPrompt(entry)) {
      turn = container(sessionId, at);
      turns.push(turn);
      if (isPlanRequest(textOf(entry.message?.content))) turn.events.push({ kind: 'plan', at });
      const slash = slashSkillName(textOf(entry.message?.content));
      if (slash) addSkill(turn, slash, at);
      continue;
    }

    const usage = entry.type === 'assistant' ? entry.message?.usage : null;
    if (usage && entry.message.id && !seenUsage.has(entry.message.id)) {
      seenUsage.add(entry.message.id);
      const value = {
        input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
        cacheRead: usage.cache_read_input_tokens ?? 0,
        output: usage.output_tokens ?? 0,
      };
      if (turn) {
        turn.usage.input += value.input;
        turn.usage.cacheRead += value.cacheRead;
        turn.usage.output += value.output;
      } else {
        looseUsage.push({ at, ...value });
      }
    }

    const target = turn ?? (entry.isSidechain ? orphan : null);
    if (!target) continue;

    if (entry.type === 'pr-link' && typeof entry.prUrl === 'string') {
      target.prs.push(...extractPrRefs(entry.prUrl));
      continue;
    }

    const content = entry.message?.content;
    if (entry.type === 'user') {
      if (!entry.isSidechain && INTERRUPT.test(textOf(content).trim())) target.events.push({ kind: 'intervention', at });
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type !== 'tool_result') continue;
          const resultText = typeof block.content === 'string' ? block.content : textOf(block.content);
          const human = entry.toolDenialKind ? HUMAN_DENIAL_KINDS.has(entry.toolDenialKind) : LEGACY_HUMAN_DENIAL.test(resultText);
          if (human && !entry.isSidechain) target.events.push({ kind: 'intervention', at });
          if (prCommandIds.has(block.tool_use_id)) target.prs.push(...extractPrRefs(resultText));
          // A commit or push whose output shows git hooks running counts as a lint check (v9).
          if (hookCommands.has(block.tool_use_id) && hookChecked(hookCommands.get(block.tool_use_id), resultText)) target.events.push({ kind: 'verify:typeLint', at });
          if (commitIds.has(block.tool_use_id) && !block.is_error) target.events.push({ kind: 'commit', at });
        }
      }
      continue;
    }

    if (entry.type !== 'assistant' || !Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === 'text' && !entry.isSidechain && isPlanProposal(block.text)) target.events.push({ kind: 'planProposal', at });
      if (block?.type !== 'tool_use') continue;
      const input = block.input ?? {};
      if (/^(?:Write|Edit|MultiEdit)$/.test(block.name) && isPlanFile(input.file_path)) target.events.push({ kind: 'plan', at });
      if (isIssueRead(block.name)) target.events.push({ kind: 'plan', at });
      if (block.name === 'Skill' && isWorkSkill(input.skill)) addSkill(target, input.skill, at);
      for (const name of skillNamesIn(block.name === 'Bash' ? input.command : block.name === 'Read' ? input.file_path : '')) addSkill(target, name, at);
      if (/^(?:Agent|Task)$/.test(block.name) && (isReviewName(input.subagent_type) || isReviewName(input.description))) target.events.push({ kind: 'verify:review', at });
      const kinds = classifyClaudeTool(block.name, input);
      for (const kind of kinds) target.events.push({ kind, at });
      if (kinds.includes('pr')) prCommandIds.add(block.id);
      if (block.name === 'Bash' && isHookCommand(input.command)) hookCommands.set(block.id, input.command);
      if (block.name === 'Bash' && isCommitCommand(input.command)) commitIds.add(block.id);
      if (block.name === 'Edit') {
        target.lines.added += countLines(input.new_string);
        target.lines.removed += countLines(input.old_string);
      } else if (block.name === 'Write') {
        target.lines.added += countLines(input.content);
      } else if (block.name === 'MultiEdit' && Array.isArray(input.edits)) {
        for (const edit of input.edits) {
          target.lines.added += countLines(edit?.new_string);
          target.lines.removed += countLines(edit?.old_string);
        }
      }
    }
  }
  for (const item of [...turns, orphan]) item.prs = [...new Set(item.prs)];
  const isSubagent = turns.length === 0 && (orphan.events.length > 0 || looseUsage.length > 0);
  return {
    source: 'claude-code',
    sessionId,
    subagent: isSubagent ? { parentId: sessionId } : null,
    turns,
    orphan: isSubagent ? orphan : null,
    looseUsage,
    parse,
  };
}
