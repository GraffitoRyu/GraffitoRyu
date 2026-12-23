// Codex rollout session (JSONL) → common workflow turns.
// Reads structure only; prompt, response and command text never leave this module.
import { classifyCodexFunction, classifyCommand, hookChecked, isCommitCommand, isDocPath, countDiffLines, countLines, extractPrRefs, isPlanFile, isPlanProposal, isPlanRequest, isPlanSkill, isIssueRead, isRecordPath, isReviewName, skillNamesIn } from './workflow-classify.mjs';

const itemText = (item) => (Array.isArray(item?.content) ? item.content.filter((block) => /^(?:text|input_text|output_text)$/i.test(block?.type ?? '')).map((block) => block.text ?? '').join('\n') : '');
const PLAN_APP_TOOLS = new Set(['update_running_summary', 'update_plan', 'create_goal']);

const KNOWN_TYPES = new Set(['session_meta', 'event_msg', 'response_item', 'token_usage_record', 'turn_context', 'world_state', 'inter_agent_communication_metadata', 'compacted']);
const READ_PARSED = new Set(['read', 'search', 'list_files']);

function commandText(command) {
  if (typeof command === 'string') return command;
  if (!Array.isArray(command)) return '';
  if (command.length >= 3 && /(?:^|\/)(?:ba|z)?sh$/.test(command[0]) && /^-l?c$/.test(command[1])) return String(command[command.length - 1]);
  return command.map(String).join(' ');
}

function newTurn(sessionId, startedAt) {
  return { source: 'codex', session: sessionId, startedAt, events: [], lines: { added: 0, removed: 0 }, usage: { input: 0, cacheRead: 0, output: 0 }, prs: [] };
}

function addFileChange(turn, changes) {
  if (!changes || typeof changes !== 'object') return;
  for (const change of Object.values(changes)) {
    if (!change || typeof change !== 'object') continue;
    if (typeof change.unified_diff === 'string') {
      const { added, removed } = countDiffLines(change.unified_diff);
      turn.lines.added += added;
      turn.lines.removed += removed;
    } else if (change.type === 'add') {
      turn.lines.added += countLines(change.content);
    } else if (change.type === 'delete') {
      turn.lines.removed += countLines(change.content);
    }
  }
}

export function parseCodexSession(lines) {
  const parse = { totalRecords: 0, unknownRecords: 0 };
  const turns = [];
  const byId = new Map();
  const looseUsage = [];
  const seenResponses = new Set();
  let sessionId = null;
  let subagent = null;
  let current = null;
  // Codex Desktop asks through request_user_input_async: one question per call_id, counted once it was
  // delivered (an async AgentMessage with questions, or an accepted tool result). Decision 2026-12-07.
  const askCalls = new Set();
  const askedCalls = new Set();
  const addAsk = (turn, callId, at) => {
    if (!callId || askedCalls.has(callId)) return;
    askedCalls.add(callId);
    turn.events.push({ kind: 'ask', at });
  };
  // Codex may log one SKILL.md read twice (tool call and command item); a skill counts once per turn.
  const turnSkills = new WeakMap();
  const addSkills = (turn, text, at) => {
    for (const name of skillNamesIn(text)) {
      if (!turnSkills.has(turn)) turnSkills.set(turn, new Set());
      const seen = turnSkills.get(turn);
      if (seen.has(name)) continue;
      seen.add(name);
      turn.events.push({ kind: 'skill', at });
      if (isPlanSkill(name)) turn.events.push({ kind: 'plan', at });
      if (isReviewName(name)) turn.events.push({ kind: 'verify:review', at });
    }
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
    const payload = entry.payload ?? {};
    const at = entry.timestamp ?? null;

    if (entry.type === 'session_meta') {
      sessionId ??= payload.id ?? payload.session_id ?? null;
      const spawn = payload.source && typeof payload.source === 'object' ? payload.source.subagent : null;
      if (spawn) subagent = { parentId: (typeof spawn === 'object' && spawn.thread_spawn?.parent_thread_id) || null };
      continue;
    }

    if (entry.type === 'token_usage_record') {
      const usage = payload.usage;
      if (!usage || (payload.response_id && seenResponses.has(payload.response_id))) continue;
      if (payload.response_id) seenResponses.add(payload.response_id);
      const value = { input: usage.input_tokens ?? 0, cacheRead: usage.cached_input_tokens ?? 0, output: usage.output_tokens ?? 0 };
      const target = !subagent && (byId.get(payload.turn_id) ?? current);
      if (target) {
        target.usage.input += value.input;
        target.usage.cacheRead += value.cacheRead;
        target.usage.output += value.output;
      } else {
        looseUsage.push({ at: entry.timestamp ?? null, ...value });
      }
      continue;
    }

    if (entry.type === 'event_msg' && payload.type === 'task_started') {
      current = newTurn(sessionId, entry.timestamp ?? null);
      turns.push(current);
      if (payload.turn_id) byId.set(payload.turn_id, current);
      continue;
    }

    const turn = (payload.turn_id && byId.get(payload.turn_id)) || current;
    if (!turn) continue;

    if (entry.type === 'event_msg' && payload.type === 'thread_goal_updated') {
      turn.events.push({ kind: 'plan', at });
      continue;
    }

    if (entry.type === 'event_msg' && payload.type === 'turn_aborted') {
      turn.events.push({ kind: 'intervention', at });
      continue;
    }

    if (entry.type === 'event_msg' && payload.type === 'item_completed') {
      const item = payload.item ?? {};
      if (item.type === 'CommandExecution') {
        const command = commandText(item.command);
        addSkills(turn, command, at);
        const kinds = new Set(classifyCommand(command));
        if (Array.isArray(item.parsed_cmd) && item.parsed_cmd.some((parsed) => READ_PARSED.has(parsed?.type))) kinds.add('read');
        if (hookChecked(command, item.aggregated_output)) kinds.add('verify:typeLint');
        const ok = item.exit_code === 0;
        for (const kind of kinds) turn.events.push(kind.startsWith('verify:') ? { kind, at, ok } : { kind, at });
        if (ok && isCommitCommand(command)) turn.events.push({ kind: 'commit', at });
        if (kinds.has('pr')) turn.prs.push(...extractPrRefs(item.aggregated_output));
      } else if (item.type === 'FileChange') {
        const changed = Object.keys(item.changes ?? {});
        if (changed.some(isPlanFile)) turn.events.push({ kind: 'plan', at });
        // Result records (logs, receipts, checkpoints) and documents written after a check do not reopen the work.
        if (changed.length === 0 || !changed.every((file) => isRecordPath(file) || isDocPath(file))) turn.events.push({ kind: 'edit', at });
        addFileChange(turn, item.changes);
      } else if (item.type === 'UserMessage') {
        if (isPlanRequest(itemText(item))) turn.events.push({ kind: 'plan', at });
      } else if (item.type === 'AgentMessage') {
        if (item.delivery === 'async' && Array.isArray(item.questions) && item.questions.length > 0) addAsk(turn, item.id, at);
        if (isPlanProposal(itemText(item))) turn.events.push({ kind: 'planProposal', at });
      } else if (item.type === 'McpToolCall' && (PLAN_APP_TOOLS.has(item.tool) || isIssueRead(item.tool))) {
        turn.events.push({ kind: 'plan', at });
      } else if (item.type === 'McpToolCall' && item.server === 'codex_app' && /^(?:create_thread|send_message_to_thread)$/.test(item.tool)) {
        turn.events.push({ kind: 'delegate', at });
      } else if (item.type === 'Extension' && item.kind === 'web.search') {
        turn.events.push({ kind: 'read', at });
      } else if (item.type === 'SubAgentActivity' && item.kind === 'started') {
        turn.events.push({ kind: 'delegate', at });
      }
      continue;
    }

    if (entry.type === 'response_item' && payload.type === 'function_call') {
      for (const kind of classifyCodexFunction(payload.name)) turn.events.push({ kind, at });
      if (payload.namespace === 'mcp__cua_repl' && payload.name === 'js') turn.events.push({ kind: /localhost|127\.0\.0\.1|\[::1\]|\.localhost\b|\.test[/:'"]/.test(String(payload.arguments ?? '')) ? 'localPreview' : 'browser', at });
      if (payload.name === 'request_user_input_async' && payload.call_id) askCalls.add(payload.call_id);
      if (payload.name === 'spawn_agent') {
        let args = {};
        try { args = JSON.parse(payload.arguments ?? '{}'); } catch { args = {}; }
        if (isReviewName(args?.task_name) || isReviewName(args?.agent_type)) turn.events.push({ kind: 'verify:review', at });
      }
      continue;
    }

    if (entry.type === 'response_item' && payload.type === 'function_call_output' && askCalls.has(payload.call_id)) {
      const output = typeof payload.output === 'string' ? payload.output : JSON.stringify(payload.output ?? null);
      if (/"accepted"\s*:\s*true/.test(output)) addAsk(turn, payload.call_id, at);
      continue;
    }

    if (entry.type === 'response_item' && payload.type === 'custom_tool_call' && typeof payload.input === 'string') {
      addSkills(turn, payload.input, at);
      if (/\btools\.(?:create_goal|update_goal|update_plan)\s*\(/.test(payload.input)) turn.events.push({ kind: 'plan', at });
      if (/\btools\.request_user_input\s*\(/.test(payload.input)) turn.events.push({ kind: 'ask', at });
    }
  }
  for (const item of turns) item.prs = [...new Set(item.prs)];
  if (!subagent) return { source: 'codex', sessionId, subagent: null, turns, orphan: null, looseUsage, parse };
  // A subagent thread's work belongs to the parent turn that spawned it; flatten it for attachSubagents().
  const orphan = newTurn(sessionId, turns[0]?.startedAt ?? null);
  for (const item of turns) {
    orphan.events.push(...item.events);
    orphan.lines.added += item.lines.added;
    orphan.lines.removed += item.lines.removed;
    orphan.prs.push(...item.prs);
  }
  orphan.prs = [...new Set(orphan.prs)];
  return { source: 'codex', sessionId, subagent, turns: [], orphan, looseUsage, parse };
}
