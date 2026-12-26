// Device collector: local Claude Code + Codex logs → validated per-date device summaries.
// Files are re-parsed only when their size or mtime changed; parsed structure is cached in the private state dir.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createZstdDecompress } from 'node:zlib';
import { addDays, parseDate } from './contract.mjs';
import { atomicWrite } from './storage.mjs';
import { RULES_VERSION } from './workflow-classify.mjs';
import { parseClaudeSession } from './workflow-claude-code.mjs';
import { judgeClosedTasks, LOOKBACK_DAYS } from './workflow-closed.mjs';
import { parseCodexSession } from './workflow-codex.mjs';
import { DEVICE_SCHEMA, DEVICE_SLOT, parseDeviceSummary } from './workflow-contract.mjs';
import { attachSubagents, emptyAggregate, reduceSessions } from './workflow-reduce.mjs';
import { laneResolver, traceClaudeSession, traceCodexSession } from './workflow-trace.mjs';

// Bump when an adapter reads records differently but the metric rules stay the same: only the parse cache is
// rebuilt, and days already uploaded are not collected again.
const PARSER_VERSION = 3;
const ADAPTERS = { 'claude-code': parseClaudeSession, codex: parseCodexSession };
const TRACERS = { 'claude-code': traceClaudeSession, codex: traceCodexSession };

function exactKeys(value, expected, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid ${name}`);
  if (Object.keys(value).sort().join(',') !== [...expected].sort().join(',')) throw new Error(`invalid ${name} keys`);
}

function absolute(value, name) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error(`invalid ${name}`);
  return path.normalize(value);
}

function integer(value, min, max, name) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`invalid ${name}`);
  return value;
}

export function parseDeviceConfig(value) {
  exactKeys(value, ['schemaVersion', 'deviceSlot', 'stateDir', 'hmacKeyFile', 'roots', 'prOwners', 'backfillDays', 'recomputeDays', 'maxUnknownRatio', 'dataRepo'], 'device config');
  if (value.schemaVersion !== 1) throw new Error('invalid device config schemaVersion');
  if (typeof value.deviceSlot !== 'string' || !DEVICE_SLOT.test(value.deviceSlot)) throw new Error('invalid deviceSlot');
  exactKeys(value.roots, ['claude-code', 'codex'], 'roots');
  const roots = Object.fromEntries(Object.entries(value.roots).map(([source, list]) => {
    if (!Array.isArray(list)) throw new Error(`invalid roots.${source}`);
    return [source, list.map((item) => absolute(item, `roots.${source}`))];
  }));
  if (!Array.isArray(value.prOwners) || value.prOwners.some((owner) => typeof owner !== 'string' || !/^[A-Za-z0-9-]+$/.test(owner))) throw new Error('invalid prOwners');
  if (typeof value.maxUnknownRatio !== 'number' || value.maxUnknownRatio < 0 || value.maxUnknownRatio > 0.2) throw new Error('invalid maxUnknownRatio');
  exactKeys(value.dataRepo, ['dir', 'remote', 'branch'], 'dataRepo');
  if (typeof value.dataRepo.remote !== 'string' || !value.dataRepo.remote) throw new Error('invalid dataRepo.remote');
  if (typeof value.dataRepo.branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value.dataRepo.branch) || value.dataRepo.branch.includes('..')) throw new Error('invalid dataRepo.branch');
  return {
    schemaVersion: 1,
    deviceSlot: value.deviceSlot,
    stateDir: absolute(value.stateDir, 'stateDir'),
    hmacKeyFile: absolute(value.hmacKeyFile, 'hmacKeyFile'),
    roots,
    prOwners: value.prOwners.map((owner) => owner.toLowerCase()),
    backfillDays: integer(value.backfillDays, 1, 90, 'backfillDays'),
    recomputeDays: integer(value.recomputeDays, 1, 14, 'recomputeDays'),
    maxUnknownRatio: value.maxUnknownRatio,
    dataRepo: { dir: absolute(value.dataRepo.dir, 'dataRepo.dir'), remote: value.dataRepo.remote, branch: value.dataRepo.branch },
  };
}

export async function readHmacKey(file) {
  const info = await lstat(file);
  if (info.isSymbolicLink() || !info.isFile() || (info.mode & 0o077) !== 0) throw new Error('HMAC key file must be a private regular file');
  const key = (await readFile(file, 'utf8')).trim();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('invalid HMAC key');
  return key;
}

const STATE_FILE = 'collector-state.json';

export async function readCollectorState(stateDir) {
  try {
    const state = JSON.parse(await readFile(path.join(stateDir, STATE_FILE), 'utf8'));
    // After a rules change the whole backfill window is collected again, so no day keeps old-rule numbers.
    if (state?.rulesVersion !== RULES_VERSION) return null;
    exactKeys(state, ['schemaVersion', 'lastUploadedDate', 'rulesVersion'], 'collector state');
    return { schemaVersion: 1, lastUploadedDate: parseDate(state.lastUploadedDate), rulesVersion: RULES_VERSION };
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function writeCollectorState(stateDir, lastUploadedDate) {
  await atomicWrite(path.join(stateDir, STATE_FILE), { schemaVersion: 1, lastUploadedDate: parseDate(lastUploadedDate), rulesVersion: RULES_VERSION }, stateDir);
}

// First run backfills; later runs recompute the trailing days and anything missed since the last upload.
export function collectionWindow({ asOfDate, state, backfillDays, recomputeDays }) {
  const recomputeFrom = addDays(asOfDate, -(recomputeDays - 1));
  if (!state) return { from: addDays(asOfDate, -(backfillDays - 1)), to: asOfDate };
  const missedFrom = addDays(state.lastUploadedDate, 1);
  const earliest = addDays(asOfDate, -(backfillDays - 1));
  const from = [missedFrom, recomputeFrom].sort()[0];
  return { from: from < earliest ? earliest : from, to: asOfDate };
}

async function* walk(directory) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  // Codex compresses older rollouts in place to .jsonl.zst. When both forms of one session exist, the plain file wins.
  const plain = new Set(entries.filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => entry.name));
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(file);
    else if (entry.isFile() && entry.name.endsWith('.jsonl')) yield file;
    else if (entry.isFile() && entry.name.endsWith('.jsonl.zst') && !plain.has(entry.name.slice(0, -4))) yield file;
  }
}

async function readLines(file) {
  const lines = [];
  const raw = createReadStream(file);
  const input = file.endsWith('.zst') ? raw.pipe(createZstdDecompress()) : raw;
  input.setEncoding('utf8');
  for await (const line of createInterface({ input, crlfDelay: Infinity })) lines.push(line);
  return lines;
}

async function parseWithCache(file, source, info, cacheDir, laneFor) {
  const cacheFile = path.join(cacheDir, `${createHash('sha256').update(`${source}\0${file}`).digest('hex')}.json`);
  try {
    const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
    if (cached.size === info.size && cached.mtimeMs === info.mtimeMs && cached.rulesVersion === RULES_VERSION && cached.parserVersion === PARSER_VERSION) return { result: cached.result, trace: cached.trace, cached: true };
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const lines = await readLines(file);
  const result = ADAPTERS[source](lines);
  const trace = TRACERS[source](lines, { laneFor });
  await atomicWrite(cacheFile, JSON.stringify({ size: info.size, mtimeMs: info.mtimeMs, rulesVersion: RULES_VERSION, parserVersion: PARSER_VERSION, result, trace }), cacheDir);
  return { result, trace, cached: false };
}

function kstMidnightMillis(date) {
  return Date.parse(`${date}T00:00:00+09:00`);
}

// The last day whose numbers are settled: a withheld day and everything after it is collected again next time.
export function settledDate(asOfDate, withheld) {
  return withheld.length > 0 ? addDays([...withheld].sort()[0], -1) : asOfDate;
}

export async function collectDevice(config, hmacKey, window, { laneFor = laneResolver() } = {}) {
  const cacheDir = path.join(config.stateDir, 'parse-cache');
  // A session can only contribute to dates on or before its last write; one day of margin covers clock skew.
  // The work behind a task closed inside the window may be older, so logs are read further back for it.
  const sinceMillis = kstMidnightMillis(window.from) - (LOOKBACK_DAYS + 1) * 24 * 3600 * 1000;
  const sessions = [];
  const traces = [];
  const parse = {};
  const stats = { files: 0, reparsed: 0 };
  for (const [source, roots] of Object.entries(config.roots)) {
    parse[source] = { totalRecords: 0, unknownRecords: 0 };
    for (const root of roots) {
      for await (const file of walk(root)) {
        const info = await lstat(file);
        if (info.mtimeMs < sinceMillis) continue;
        const { result, trace, cached } = await parseWithCache(file, source, info, cacheDir, laneFor);
        stats.files += 1;
        if (!cached) stats.reparsed += 1;
        parse[source].totalRecords += result.parse.totalRecords;
        parse[source].unknownRecords += result.parse.unknownRecords;
        sessions.push(structuredClone(result));
        traces.push(trace);
      }
    }
    const { totalRecords, unknownRecords } = parse[source];
    if (totalRecords > 0 && unknownRecords / totalRecords > config.maxUnknownRatio) throw new Error(`${source} log format drift: unknown record ratio above limit`);
  }
  const subagents = attachSubagents(sessions);
  const daily = reduceSessions(sessions, { hmacKey, from: window.from, to: window.to });
  const { days, unread } = judgeClosedTasks(traces, { hmacKey, from: window.from, to: window.to });
  const summaries = {};
  for (let date = window.from; date <= window.to; date = addDays(date, 1)) {
    // A check result that could not be read is a collector fault: the day is withheld rather than published wrong.
    if (unread[date]) continue;
    const { tasks = [], handoffs = {} } = days[date] ?? {};
    const sources = {};
    for (const source of new Set([...Object.keys(daily[date] ?? {}), ...Object.keys(handoffs)])) {
      const aggregate = daily[date]?.[source] ?? emptyAggregate();
      sources[source] = {
        ...aggregate,
        handoffs: handoffs[source] ?? aggregate.handoffs,
        // Decision 2026-12-06: only PRs in allow-listed owners are kept (company repositories are on hold).
        prs: aggregate.prs.filter((ref) => config.prOwners.includes(ref.split('/')[0].toLowerCase())),
        parse: parse[source],
      };
    }
    summaries[date] = parseDeviceSummary({ schemaVersion: DEVICE_SCHEMA, deviceSlot: config.deviceSlot, date, rulesVersion: RULES_VERSION, sources, closed: tasks });
  }
  return { summaries, stats: { ...stats, withheld: Object.keys(unread).sort(), subagentsAttached: subagents.attached, subagentsUnattached: subagents.unattached } };
}
