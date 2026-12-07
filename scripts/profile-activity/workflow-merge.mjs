// Publisher side: read every device summary from the private data repository and merge them per date and source.
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { addDays, parseDate } from './contract.mjs';
import { RULES_VERSION, VERIFY_KINDS } from './workflow-classify.mjs';
import { DEVICE_SLOT, parseDeviceSummary } from './workflow-contract.mjs';

const COUNT_GROUPS = {
  turns: ['total', 'change', 'contextFirst', 'planned', 'skillGuided', 'delegated', 'verifiedBeforeDone'],
  verify: VERIFY_KINDS,
  decide: ['asks', 'interventions'],
  lines: ['added', 'removed'],
  usage: ['input', 'cacheRead', 'output'],
};

export async function readDeviceSummaries(dataDir, window) {
  const devicesDir = path.join(dataDir, 'devices');
  const summaries = [];
  let slots = [];
  try {
    slots = await readdir(devicesDir);
  } catch (error) {
    if (error.code === 'ENOENT') return summaries;
    throw error;
  }
  for (const slot of slots.sort()) {
    if (!DEVICE_SLOT.test(slot)) throw new Error('unexpected entry in devices directory');
    const slotDir = path.join(devicesDir, slot);
    if ((await lstat(slotDir)).isSymbolicLink()) throw new Error('symlink refused');
    for (const name of (await readdir(slotDir)).sort()) {
      const match = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(name);
      if (!match) throw new Error('unexpected file in device directory');
      const date = parseDate(match[1]);
      if (date < window.from || date > window.to) continue;
      const file = path.join(slotDir, name);
      const info = await lstat(file);
      if (info.isSymbolicLink() || !info.isFile()) throw new Error('device summary must be a regular file');
      const raw = JSON.parse(await readFile(file, 'utf8'));
      // A device that has not re-collected since a rules change is skipped; coverage then shows it as missing.
      if (raw?.rulesVersion !== RULES_VERSION) continue;
      const summary = parseDeviceSummary(raw);
      if (summary.deviceSlot !== slot || summary.date !== date) throw new Error('device summary identity mismatch');
      summaries.push(summary);
    }
  }
  return summaries;
}

function emptyMerged() {
  return {
    ...Object.fromEntries(Object.entries(COUNT_GROUPS).map(([group, keys]) => [group, Object.fromEntries(keys.map((key) => [key, 0]))])),
    sessions: new Set(),
    prs: new Set(),
  };
}

// Devices never share a session unless a log was copied between them. If two devices report overlapping
// sessions for the same date and source, their counts cannot be separated, so the larger value of each count
// is kept instead of the sum, and the overlap is reported.
export function mergeSummaries(summaries, { window, expectedDevices = [], staleAfterDays = 2 }) {
  const byKey = new Map();
  for (const summary of summaries) {
    for (const [source, data] of Object.entries(summary.sources)) {
      const key = `${summary.date}\0${source}`;
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(data);
    }
  }
  const merged = {};
  let overlaps = 0;
  for (const [key, parts] of byKey) {
    const [date, source] = key.split('\0');
    const target = emptyMerged();
    const seen = new Set();
    const overlap = parts.some((part) => part.sessions.some((session) => (seen.has(session) ? true : (seen.add(session), false))));
    if (overlap) overlaps += 1;
    for (const part of parts) {
      for (const [group, keys] of Object.entries(COUNT_GROUPS)) {
        for (const name of keys) target[group][name] = overlap ? Math.max(target[group][name], part[group][name]) : target[group][name] + part[group][name];
      }
      for (const session of part.sessions) target.sessions.add(session);
      for (const ref of part.prs) target.prs.add(ref);
    }
    merged[date] ??= {};
    merged[date][source] = { ...target, sessions: target.sessions.size, prs: [...target.prs].sort() };
  }

  // Coverage: every expected device must have reported each of the most recent days.
  const reported = new Set(summaries.map((summary) => `${summary.deviceSlot}\0${summary.date}`));
  let coverage = 'complete';
  for (let offset = 0; offset < staleAfterDays; offset += 1) {
    const date = addDays(window.to, -offset);
    if (expectedDevices.some((slot) => !reported.has(`${slot}\0${date}`))) coverage = 'partial';
  }
  return { merged, coverage, overlaps };
}
