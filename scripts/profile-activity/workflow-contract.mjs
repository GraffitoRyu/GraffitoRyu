// Strict schema for a device daily summary stored in the private data repository.
// Anything outside this shape (paths, names, free text) is rejected before it can be written or uploaded.
import { parseDate } from './contract.mjs';
import { RULES_VERSION, VERIFY_KINDS } from './workflow-classify.mjs';
import { OUTCOMES } from './workflow-closed.mjs';

export const SOURCES = ['claude-code', 'codex'];
export const DEVICE_SLOT = /^d-[0-9a-f]{8}$/;
export const DEVICE_SCHEMA = 2;
const KEYED_HASH = /^[0-9a-f]{24}$/;
const PR_REF = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+#\d+$/;

function exactKeys(value, expected, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid ${name}`);
  if (Object.keys(value).sort().join(',') !== [...expected].sort().join(',')) throw new Error(`invalid ${name} keys`);
}

function count(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid ${name}`);
  return value;
}

function counts(value, keys, name) {
  exactKeys(value, keys, name);
  return Object.fromEntries(keys.map((key) => [key, count(value[key], `${name}.${key}`)]));
}

function sortedUnique(values, pattern, name) {
  if (!Array.isArray(values) || values.some((item) => typeof item !== 'string' || !pattern.test(item))) throw new Error(`invalid ${name}`);
  const sorted = [...new Set(values)].sort();
  if (sorted.length !== values.length || sorted.some((item, index) => item !== values[index])) throw new Error(`${name} must be sorted and unique`);
  return sorted;
}

const TURN_KEYS = ['total', 'change', 'contextFirst', 'planned', 'skillGuided'];

function parseSource(value, name) {
  exactKeys(value, ['sessions', 'turns', 'handoffs', 'verify', 'decide', 'lines', 'usage', 'prs', 'parse'], name);
  const turns = counts(value.turns, TURN_KEYS, `${name}.turns`);
  for (const key of ['change', 'planned', 'skillGuided']) if (turns[key] > turns.total) throw new Error(`${name}.turns.${key} exceeds total`);
  if (turns.planned > turns.change) throw new Error(`${name}.turns.planned exceeds change`);
  if (turns.contextFirst > turns.change) throw new Error(`${name}.turns.contextFirst exceeds change`);
  exactKeys(value.usage, ['input', 'cacheRead', 'output', 'source'], `${name}.usage`);
  if (value.usage.source !== 'local-log') throw new Error(`invalid ${name}.usage.source`);
  const usage = { input: count(value.usage.input, 'usage.input'), cacheRead: count(value.usage.cacheRead, 'usage.cacheRead'), output: count(value.usage.output, 'usage.output'), source: 'local-log' };
  if (usage.cacheRead > usage.input) throw new Error(`${name}.usage.cacheRead exceeds input`);
  const parse = counts(value.parse, ['totalRecords', 'unknownRecords'], `${name}.parse`);
  if (parse.unknownRecords > parse.totalRecords) throw new Error(`invalid ${name}.parse`);
  return {
    sessions: sortedUnique(value.sessions, KEYED_HASH, `${name}.sessions`),
    turns,
    handoffs: counts(value.handoffs, ['made', 'checked'], `${name}.handoffs`),
    verify: counts(value.verify, VERIFY_KINDS, `${name}.verify`),
    decide: counts(value.decide, ['asks', 'interventions'], `${name}.decide`),
    lines: counts(value.lines, ['added', 'removed'], `${name}.lines`),
    usage,
    prs: sortedUnique(value.prs, PR_REF, `${name}.prs`),
    parse,
  };
}

// Closed tasks: a keyed hash of the issue and one fixed outcome word. An unread result is never stored.
function parseClosed(value) {
  if (!Array.isArray(value)) throw new Error('invalid closed');
  const tasks = value.map((task) => {
    exactKeys(task, ['id', 'outcome', 'built'], 'closed task');
    if (typeof task.id !== 'string' || !KEYED_HASH.test(task.id)) throw new Error('invalid closed task id');
    if (!OUTCOMES.includes(task.outcome)) throw new Error('invalid closed task outcome');
    if (typeof task.built !== 'boolean') throw new Error('invalid closed task built');
    return { id: task.id, outcome: task.outcome, built: task.built };
  });
  if (tasks.some((task, index) => index > 0 && task.id <= tasks[index - 1].id)) throw new Error('closed tasks must be sorted and unique');
  return tasks;
}

export function parseDeviceSummary(value) {
  exactKeys(value, ['schemaVersion', 'deviceSlot', 'date', 'rulesVersion', 'sources', 'closed'], 'device summary');
  if (value.schemaVersion !== DEVICE_SCHEMA) throw new Error('invalid device summary schemaVersion');
  if (typeof value.deviceSlot !== 'string' || !DEVICE_SLOT.test(value.deviceSlot)) throw new Error('invalid deviceSlot');
  if (value.rulesVersion !== RULES_VERSION) throw new Error('rulesVersion mismatch');
  if (!value.sources || typeof value.sources !== 'object' || Array.isArray(value.sources)) throw new Error('invalid sources');
  const names = Object.keys(value.sources).sort();
  if (names.some((source) => !SOURCES.includes(source))) throw new Error('unknown source');
  return {
    schemaVersion: DEVICE_SCHEMA,
    deviceSlot: value.deviceSlot,
    date: parseDate(value.date),
    rulesVersion: RULES_VERSION,
    sources: Object.fromEntries(names.map((source) => [source, parseSource(value.sources[source], `sources.${source}`)])),
    closed: parseClosed(value.closed),
  };
}
