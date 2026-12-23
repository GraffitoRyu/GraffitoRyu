// Common workflow turns → per-date, per-source aggregate counts (device daily summary body).
import { createHmac } from 'node:crypto';
import { VERIFY_KINDS } from './workflow-classify.mjs';

export function kstDate(timestamp) {
  const millis = typeof timestamp === 'number' ? (timestamp < 1e12 ? timestamp * 1000 : timestamp) : Date.parse(timestamp);
  if (!Number.isFinite(millis)) return null;
  return new Date(millis + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

export function emptyAggregate() {
  return {
    sessions: [],
    turns: { total: 0, change: 0, contextFirst: 0, planned: 0, skillGuided: 0, delegated: 0, verifiedBeforeDone: 0 },
    verify: Object.fromEntries(VERIFY_KINDS.map((kind) => [kind, 0])),
    decide: { asks: 0, interventions: 0 },
    lines: { added: 0, removed: 0 },
    usage: { input: 0, cacheRead: 0, output: 0, source: 'local-log' },
    prs: [],
  };
}

// Per-turn workflow facts. Browser actions count as runtime verification only after a local preview in the same turn.
// carriedPlan: an earlier turn of the same session planned or proposed a plan, and this turn carries it out (v10: until the session ends).
// previewOpen: a local preview opened earlier in the same session stays open, so later browser checks count (v7).
// firstClose: what comes first in the turn, a check that ran or a commit. A review alone does not close earlier changes (v11).
export function turnFacts(turn, { carriedPlan = false, previewOpen = false } = {}) {
  const verify = Object.fromEntries(VERIFY_KINDS.map((kind) => [kind, 0]));
  let firstEdit = -1;
  let lastEdit = -1;
  let firstRead = -1;
  let lastVerify = -1;
  let firstVerify = -1;
  let lastCommit = -1;
  let firstClose = null;
  let localPreview = previewOpen;
  let asks = 0;
  let interventions = 0;
  let planned = false;
  let delegated = false;
  let skill = false;
  turn.events.forEach(({ kind }, index) => {
    if (kind === 'commit') {
      lastCommit = index;
      firstClose ??= 'commit';
    } else if (kind === 'localPreview' || (kind === 'browser' && localPreview) || (kind.startsWith('verify:') && kind !== 'verify:review')) firstClose ??= 'check';
    if (kind === 'edit') {
      if (firstEdit < 0) firstEdit = index;
      lastEdit = index;
    } else if (kind === 'read') {
      if (firstRead < 0) firstRead = index;
    } else if (kind === 'localPreview') {
      localPreview = true;
      verify.runtime += 1;
      lastVerify = index;
      if (firstVerify < 0) firstVerify = index;
    } else if (kind === 'browser') {
      if (localPreview) {
        lastVerify = index;
        if (firstVerify < 0) firstVerify = index;
      }
    } else if (kind.startsWith('verify:')) {
      verify[kind.slice(7)] += 1;
      lastVerify = index;
      if (firstVerify < 0) firstVerify = index;
    } else if (kind === 'plan' || kind === 'planProposal') planned = true;
    else if (kind === 'delegate') delegated = true;
    else if (kind === 'skill') skill = true;
    else if (kind === 'ask') asks += 1;
    else if (kind === 'intervention') interventions += 1;
  });
  const change = firstEdit >= 0;
  return {
    change,
    contextFirst: change && firstRead >= 0 && firstRead < firstEdit,
    verifiedBeforeDone: change && lastVerify > lastEdit,
    // This turn opens with a check before changing anything: it can close the previous turn's change.
    verifiesCarried: firstVerify >= 0 && (firstEdit < 0 || firstVerify < firstEdit),
    firstClose,
    committedAfterEdit: lastCommit > lastEdit,
    // Planned is a share of change turns (v10): a turn without edits is not counted as planned.
    planned: change && (planned || carriedPlan),
    planSignal: planned,
    previewSignal: localPreview,
    skillSignal: skill,
    delegated,
    asks,
    interventions,
    verify,
  };
}

const toMillis = (value) => (typeof value === 'string' ? Date.parse(value) : Number.NaN);

// Attaches each subagent session's flattened work to the parent turn running when it happened.
// Asks and interventions are dropped: inside a subagent they are agent-to-agent, not a person's decision.
// Subagent sessions without a known parent (for example approval reviewers) contribute usage only.
export function attachSubagents(sessions) {
  const parents = new Map();
  for (const session of sessions) {
    if (!session.subagent && session.sessionId) parents.set(`${session.source}:${session.sessionId}`, session);
  }
  let attached = 0;
  let unattached = 0;
  for (const session of sessions) {
    if (!session.subagent || !session.orphan) continue;
    const parent = parents.get(`${session.source}:${session.subagent.parentId}`);
    const turns = (parent?.turns ?? []).filter((turn) => Number.isFinite(toMillis(turn.startedAt)));
    if (turns.length === 0) {
      unattached += 1;
      continue;
    }
    const owner = (at) => {
      const time = toMillis(at);
      let found = null;
      for (const turn of turns) if (toMillis(turn.startedAt) <= time) found = turn;
      return found;
    };
    const events = session.orphan.events.filter(({ kind }) => kind !== 'ask' && kind !== 'intervention');
    const first = owner(events[0]?.at ?? session.orphan.startedAt);
    for (const event of events) {
      const turn = owner(event.at) ?? first;
      if (turn) turn.events.push(event);
    }
    if (first) {
      first.lines.added += session.orphan.lines.added;
      first.lines.removed += session.orphan.lines.removed;
      first.prs = [...new Set([...first.prs, ...session.orphan.prs])];
    }
    for (const turn of turns) {
      // Stable sort by time; events without a timestamp keep their relative position at the front.
      turn.events = turn.events.map((event, index) => ({ event, index, time: toMillis(event.at) })).sort((a, b) => {
        const left = Number.isFinite(a.time) ? a.time : -Infinity;
        const right = Number.isFinite(b.time) ? b.time : -Infinity;
        return left - right || a.index - b.index;
      }).map(({ event }) => event);
    }
    attached += 1;
  }
  return { attached, unattached };
}

function hmac(key, value) {
  return createHmac('sha256', key).update(String(value)).digest('hex').slice(0, 24);
}

// sessions: adapter results ({ source, sessionId, turns, looseUsage }).
// Returns { [date]: { [source]: aggregate } } with session ids and PR refs hashed by hmacKey.
export function reduceSessions(sessions, { hmacKey, from = null, to = null }) {
  if (typeof hmacKey !== 'string' || hmacKey.length < 32) throw new Error('hmacKey required');
  const out = {};
  const sessionSets = new Map();
  const bucket = (date, source) => {
    if (!date || (from && date < from) || (to && date > to)) return null;
    out[date] ??= {};
    out[date][source] ??= emptyAggregate();
    const id = `${date}:${source}`;
    if (!sessionSets.has(id)) sessionSets.set(id, { sessions: new Set(), prs: new Set() });
    return { aggregate: out[date][source], sets: sessionSets.get(id) };
  };

  for (const session of sessions) {
    let carriedPlan = false;
    let previewOpen = false;
    // A skill loaded in a session guides the rest of that session (decision 2026-12-07).
    let skillLoaded = false;
    const turns = session.turns ?? [];
    const allFacts = [];
    for (const turn of turns) {
      const facts = turnFacts(turn, { carriedPlan, previewOpen });
      carriedPlan = carriedPlan || facts.planSignal;
      previewOpen = facts.previewSignal;
      allFacts.push(facts);
    }
    // A change is verified before done when the check comes after the last edit in the same turn, or when the
    // next turn of the same session checks before editing again (work often closes over two turns; v6), or when a
    // later turn of the session runs a check before the change is committed (v11).
    const checkedBeforeCommit = (index) => !allFacts[index].committedAfterEdit && allFacts.slice(index + 1).find(({ firstClose }) => firstClose)?.firstClose === 'check';
    turns.forEach((turn, index) => {
      const facts = allFacts[index];
      const verifiedBeforeDone = facts.verifiedBeforeDone || (facts.change && (Boolean(allFacts[index + 1]?.verifiesCarried) || checkedBeforeCommit(index)));
      skillLoaded = skillLoaded || facts.skillSignal;
      const target = bucket(kstDate(turn.startedAt), session.source);
      if (!target) return;
      const { aggregate, sets } = target;
      if (session.sessionId) sets.sessions.add(hmac(hmacKey, `${session.source}:${session.sessionId}`));
      aggregate.turns.total += 1;
      if (facts.change) aggregate.turns.change += 1;
      if (facts.contextFirst) aggregate.turns.contextFirst += 1;
      if (facts.planned) aggregate.turns.planned += 1;
      if (skillLoaded) aggregate.turns.skillGuided += 1;
      if (facts.delegated) aggregate.turns.delegated += 1;
      if (verifiedBeforeDone) aggregate.turns.verifiedBeforeDone += 1;
      for (const kind of VERIFY_KINDS) aggregate.verify[kind] += facts.verify[kind];
      aggregate.decide.asks += facts.asks;
      aggregate.decide.interventions += facts.interventions;
      aggregate.lines.added += turn.lines.added;
      aggregate.lines.removed += turn.lines.removed;
      aggregate.usage.input += turn.usage.input;
      aggregate.usage.cacheRead += turn.usage.cacheRead;
      aggregate.usage.output += turn.usage.output;
      for (const ref of turn.prs) sets.prs.add(ref);
    });
    for (const usage of session.looseUsage ?? []) {
      const target = bucket(kstDate(usage.at), session.source);
      if (!target) continue;
      target.aggregate.usage.input += usage.input;
      target.aggregate.usage.cacheRead += usage.cacheRead;
      target.aggregate.usage.output += usage.output;
    }
  }

  for (const [id, sets] of sessionSets) {
    const [date, source] = id.split(':');
    out[date][source].sessions = [...sets.sessions].sort();
    // PR refs stay readable here: this body is stored only in the private data repository (design §5).
    out[date][source].prs = [...sets.prs].sort();
  }
  return out;
}
