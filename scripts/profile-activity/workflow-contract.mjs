// Strict schema for a device daily summary stored in the private data repository.
// Anything outside this shape (paths, names, free text) is rejected before it can be written or uploaded.
import { parseDate } from './contract.mjs';
import { RULES_VERSION, VERIFY_KINDS } from './workflow-classify.mjs';

export const SOURCES = ['claude-code', 'codex'];
export const DEVICE_SLOT = /^d-[0-9a-f]{8}$/;
const SESSION_HASH = /^[0-9a-f]{24}$/;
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

const TURN_KEYS = ['total', 'change', 'contextFirst', 'planned', 'skillGuided', 'delegated', 'verifiedBeforeDone'];

function parseSource(value, name) {
  exactKeys(value, ['sessions', 'turns', 'verify', 'decide', 'lines', 'usage', 'prs', 'parse'], name);
  const turns = counts(value.turns, TURN_KEYS, `${name}.turns`);
  for (const key of ['change', 'planned', 'skillGuided', 'delegated']) if (turns[key] > turns.total) throw new Error(`${name}.turns.${key} exceeds total`);
  if (turns.planned > turns.change) throw new Error(`${name}.turns.planned exceeds change`);
  for (const key of ['contextFirst', 'verifiedBeforeDone']) if (turns[key] > turns.change) throw new Error(`${name}.turns.${key} exceeds change`);
  exactKeys(value.usage, ['input', 'cacheRead', 'output', 'source'], `${name}.usage`);
  if (value.usage.source !== 'local-log') throw new Error(`invalid ${name}.usage.source`);
  const usage = { input: count(value.usage.input, 'usage.input'), cacheRead: count(value.usage.cacheRead, 'usage.cacheRead'), output: count(value.usage.output, 'usage.output'), source: 'local-log' };
  if (usage.cacheRead > usage.input) throw new Error(`${name}.usage.cacheRead exceeds input`);
  const parse = counts(value.parse, ['totalRecords', 'unknownRecords'], `${name}.parse`);
  if (parse.unknownRecords > parse.totalRecords) throw new Error(`invalid ${name}.parse`);
  return {
    sessions: sortedUnique(value.sessions, SESSION_HASH, `${name}.sessions`),
    turns,
    verify: counts(value.verify, VERIFY_KINDS, `${name}.verify`),
    decide: counts(value.decide, ['asks', 'interventions'], `${name}.decide`),
    lines: counts(value.lines, ['added', 'removed'], `${name}.lines`),
    usage,
    prs: sortedUnique(value.prs, PR_REF, `${name}.prs`),
    parse,
  };
}

export function parseDeviceSummary(value) {
  exactKeys(value, ['schemaVersion', 'deviceSlot', 'date', 'rulesVersion', 'sources'], 'device summary');
  if (value.schemaVersion !== 1) throw new Error('invalid device summary schemaVersion');
  if (typeof value.deviceSlot !== 'string' || !DEVICE_SLOT.test(value.deviceSlot)) throw new Error('invalid deviceSlot');
  if (value.rulesVersion !== RULES_VERSION) throw new Error('rulesVersion mismatch');
  if (!value.sources || typeof value.sources !== 'object' || Array.isArray(value.sources)) throw new Error('invalid sources');
  const names = Object.keys(value.sources).sort();
  if (names.some((source) => !SOURCES.includes(source))) throw new Error('unknown source');
  return {
    schemaVersion: 1,
    deviceSlot: value.deviceSlot,
    date: parseDate(value.date),
    rulesVersion: RULES_VERSION,
    sources: Object.fromEntries(names.map((source) => [source, parseSource(value.sources[source], `sources.${source}`)])),
  };
}
