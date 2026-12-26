// Closed tasks: for every issue a person closed, did the checks after its last product edit pass?
// Input is the marks from workflow-trace.mjs; output is one fixed outcome word per issue, keyed by HMAC.
import { createHmac } from 'node:crypto';
import { kstDate } from './workflow-reduce.mjs';

// 'unread' is a collector fault, not an outcome: the day is withheld until the result can be read.
export const OUTCOMES = ['passed', 'knownFailures', 'failed', 'unchecked', 'noProductChange'];
const SEVERITY = ['failed', 'unread', 'unchecked', 'knownFailures', 'passed'];

const DAY = 24 * 3600 * 1000;
// Work on a task is looked for this far back from its close.
export const LOOKBACK_DAYS = 14;
// Issues closed within this gap in one session were closed together and share the same work.
const BATCH = 10 * 60 * 1000;

function indexTraces(traces) {
  const parents = new Map(traces.filter((trace) => trace.parent).map((trace) => [`${trace.source}:${trace.session}`, `${trace.source}:${trace.parent}`]));
  const rootOf = (key) => {
    const seen = new Set();
    let at = key;
    while (parents.has(at) && !seen.has(at)) {
      seen.add(at);
      at = parents.get(at);
    }
    return at;
  };
  const sessions = new Map();
  const lanes = new Map();
  for (const trace of traces) {
    const id = rootOf(`${trace.source}:${trace.session}`);
    if (!sessions.has(id)) sessions.set(id, { id, events: [], refs: new Set(), named: new Set() });
    const session = sessions.get(id);
    for (const ref of trace.refs) session.refs.add(ref);
    for (const ref of trace.named ?? []) session.named.add(ref);
    for (const [lane, issues] of Object.entries(trace.lanes)) {
      if (!lanes.has(lane)) lanes.set(lane, { issues: new Set(), events: [] });
      for (const issue of issues) lanes.get(lane).issues.add(issue);
    }
    for (const event of trace.events) {
      const marked = { ...event, session: id, source: trace.source };
      session.events.push(marked);
      if (event.lane) {
        if (!lanes.has(event.lane)) lanes.set(event.lane, { issues: new Set(), events: [] });
        lanes.get(event.lane).events.push(marked);
      }
    }
  }
  for (const { events } of [...sessions.values(), ...lanes.values()]) events.sort((left, right) => left.at - right.at);
  return { sessions, lanes };
}

const lanesOf = (events) => [...new Set(events.map((event) => event.lane))];

// The repositories this task changed.
function taskLanes({ sessions, lanes }, close, since) {
  const within = (event) => event.k === 'edit' && event.at <= close.at && event.at > close.at - LOOKBACK_DAYS * DAY;
  const own = sessions.get(close.session).events.filter(within);
  const fresh = own.filter((event) => event.at > since);
  const named = [...lanes].filter(([, lane]) => lane.issues.has(close.issue) && lane.events.some(within)).map(([id]) => id);
  if (own.length > 0) {
    const recent = lanesOf(fresh.length > 0 ? fresh : own);
    const matching = recent.filter((id) => named.includes(id));
    if (matching.length > 0) return matching;
    // A worktree named for another issue this session closed belongs to that issue. Two exceptions, where it counts for
    // both: the issues were closed together, or the worktree was changed again after its own issue was closed.
    const closes = sessions.get(close.session).events.filter((event) => event.k === 'close' && Math.abs(event.at - close.at) > BATCH);
    const lastEdit = (id) => own.findLast((event) => event.lane === id).at;
    const taken = (id) => closes.some((event) => lanes.get(id).issues.has(event.issue) && (event.at > close.at || lastEdit(id) <= event.at));
    const shared = recent.filter((id) => !taken(id));
    const open = shared.length > 0 ? shared : recent;
    // A folder that was only tried out is not part of a task that committed its change elsewhere.
    const committed = open.filter((id) => lanes.get(id).events.some((event) => event.k === 'commit' && event.at <= close.at && event.at > close.at - LOOKBACK_DAYS * DAY));
    return committed.length > 0 ? committed : open;
  }
  if (named.length > 0) return named;
  // Another session did the work: take the latest one that names the issue. A session that only mentions it while
  // working in the worktree of another issue did not.
  const belongs = (session) => (event) => within(event) && (session.named.has(close.issue) || lanes.get(event.lane).issues.size === 0 || lanes.get(event.lane).issues.has(close.issue));
  const others = [...sessions.values()].filter((session) => session.refs.has(close.issue)).flatMap((session) => session.events.filter(belongs(session)));
  const last = others.reduce((latest, event) => (latest && latest.at >= event.at ? latest : event), null);
  return last ? lanesOf(others.filter((event) => event.session === last.session)) : [];
}

function judgeLane(index, id, close, isAfter) {
  const events = index.lanes.get(id).events.filter((event) => event.at <= close.at && event.at > close.at - LOOKBACK_DAYS * DAY);
  const lastEdit = events.findLast((event) => event.k === 'edit')?.at;
  const after = events.filter((event) => event.k === 'check' && (isAfter ? isAfter(event) : event.at >= lastEdit));
  const latest = new Map();
  for (const { kind, result } of after) if (result === 'pass' || result === 'fail' || !latest.has(kind)) latest.set(kind, result);
  const results = [...latest.values()];

  const workers = new Set([close.session, ...after.map((event) => event.session)]);
  // Another session's work counts from its own last close: what it closed before was a different task.
  const started = new Map([...workers].map((session) => [session, session === close.session ? 0 : index.sessions.get(session).events.findLast((event) => event.k === 'close' && event.at < close.at)?.at ?? 0]));
  const explained = [...workers].some((session) => index.sessions.get(session).events.some((event) => event.k === 'explained' && event.at > started.get(session) && event.at < (session === close.session ? close.until : close.at)));
  // A narrow rerun must not hide failures left in the widest run of this work.
  const tests = events.filter((event) => event.k === 'check' && event.total > 0 && workers.has(event.session) && event.at > started.get(event.session));
  const size = Math.max(0, ...tests.map((event) => event.total));
  const widest = tests.findLast((event) => event.total >= size * 0.9);

  const built = latest.get('build') === 'pass';
  const outcome = results.includes('fail') ? (explained ? 'knownFailures' : 'failed')
    : results.some((result) => result === 'unread' || result === 'later') ? 'unread'
      : results.includes('pass') ? (widest?.failed > 0 && explained ? 'knownFailures' : 'passed')
        : 'unchecked';
  return { outcome, built, workers };
}

export function judgeClose(index, close) {
  const session = index.sessions.get(close.session);
  const previous = session.events.findLast((event) => event.k === 'close' && event.at < close.at - BATCH)?.at ?? 0;
  const next = session.events.find((event) => event.k === 'prompt' && event.at > close.at)?.at ?? Infinity;
  const task = { ...close, until: next };
  let lanes = taskLanes(index, task, previous);
  let isAfter = null;
  if (lanes.length === 0) {
    // No edit is known here (made on another device, or none at all): what the closing session itself checked decides.
    isAfter = (event) => event.session === close.session && event.at > previous;
    lanes = lanesOf(session.events.filter((event) => event.k === 'check' && event.at <= close.at && isAfter(event)));
  }
  if (lanes.length === 0) return { outcome: 'noProductChange', built: false, workers: new Set([close.session]), since: previous, lanes };
  const judged = lanes.map((id) => judgeLane(index, id, task, isAfter));
  return {
    outcome: SEVERITY.find((word) => judged.some((lane) => lane.outcome === word)),
    built: judged.every((lane) => lane.built),
    workers: new Set(judged.flatMap((lane) => [...lane.workers])),
    since: previous,
    lanes,
  };
}

// Returns { days: { [date]: { tasks, handoffs } }, unread: { [date]: count } }. Days with an unread result hold no tasks.
export function judgeClosedTasks(traces, { hmacKey, from = null, to = null }) {
  if (typeof hmacKey !== 'string' || hmacKey.length < 32) throw new Error('hmacKey required');
  const index = indexTraces(traces);
  const inWindow = (date) => Boolean(date) && (!from || date >= from) && (!to || date <= to);
  const days = {};
  const unread = {};
  const day = (date) => (days[date] ??= { tasks: [], handoffs: {} });
  const handoffs = (date, source) => (day(date).handoffs[source] ??= { made: 0, checked: 0 });

  const closes = new Map();
  for (const session of index.sessions.values()) {
    for (const event of session.events) {
      const date = kstDate(event.at);
      if (!inWindow(date)) continue;
      if (event.k === 'handoff') handoffs(date, event.source).made += event.count;
      if (event.k !== 'close') continue;
      const key = `${date}:${event.issue}`;
      if (!closes.has(key) || closes.get(key).at < event.at) closes.set(key, event);
    }
  }
  const credited = new Set();
  for (const close of [...closes.values()].sort((left, right) => left.at - right.at)) {
    const date = kstDate(close.at);
    const { outcome, built, workers, since } = judgeClose(index, close);
    if (outcome === 'unread') {
      unread[date] = (unread[date] ?? 0) + 1;
      continue;
    }
    day(date).tasks.push({ id: createHmac('sha256', hmacKey).update(`issue:${close.issue}`).digest('hex').slice(0, 24), outcome, built });
    if (outcome !== 'passed' && outcome !== 'knownFailures') continue;
    for (const session of workers) {
      for (const event of index.sessions.get(session).events) {
        if (event.k !== 'handoff' || credited.has(event) || event.at > close.at || event.at <= Math.max(since, close.at - LOOKBACK_DAYS * DAY)) continue;
        credited.add(event);
        handoffs(date, event.source).checked += event.count;
      }
    }
  }
  for (const date of Object.keys(unread)) delete days[date];
  for (const { tasks } of Object.values(days)) tasks.sort((left, right) => (left.id < right.id ? -1 : 1));
  return { days, unread };
}
