// Public agent workflow metrics: built from merged device summaries and PR outcomes, then strictly validated.
// The public document holds only dates, counts, rates and fixed labels.
import { addDays, parseDate } from './contract.mjs';
import { RULES_VERSION, VERIFY_KINDS } from './workflow-classify.mjs';
import { OUTCOMES } from './workflow-closed.mjs';
import { SOURCES } from './workflow-contract.mjs';

const PUBLIC_SCHEMA = 2;
export const MIN_SAMPLE = 20;
const DAYS = 30;
// Sources whose logs record when the agent asks a person. Codex joined in rules v4 (request_user_input_async).
export const DECISION_SOURCES = ['claude-code', 'codex'];

const round = (value, digits = 3) => (value === null ? null : Number(value.toFixed(digits)));

export function rate(numerator, n) {
  return { rate: n >= MIN_SAMPLE ? round(numerator / n) : null, n };
}

function totals(merged, window, sources) {
  const acc = {
    turns: { total: 0, change: 0, contextFirst: 0, planned: 0, skillGuided: 0 },
    handoffs: { made: 0, checked: 0 },
    verify: Object.fromEntries(VERIFY_KINDS.map((kind) => [kind, 0])),
    decide: { asks: 0, interventions: 0 },
    usage: { input: 0, cacheRead: 0, output: 0 },
  };
  for (let date = window.from; date <= window.to; date = addDays(date, 1)) {
    for (const source of sources) {
      const data = merged[date]?.[source];
      if (!data) continue;
      for (const group of Object.keys(acc)) for (const key of Object.keys(acc[group])) acc[group][key] += data[group][key];
    }
  }
  return acc;
}

function workflowRates(acc) {
  return {
    contextFirst: rate(acc.turns.contextFirst, acc.turns.change),
    planned: rate(acc.turns.planned, acc.turns.change),
    skillGuided: rate(acc.turns.skillGuided, acc.turns.total),
  };
}

function decisionPoints(acc, n) {
  return { per10Turns: n >= MIN_SAMPLE ? round((10 * acc.decide.asks) / n, 2) : null, n };
}

// usageOverrides: optional { codex: { [date]: tokens } } from the official Codex account API.
export function buildPublicMetrics({ merged, closed, window, coverage, outcomes, usageOverrides = {} }) {
  if (addDays(window.from, DAYS - 1) !== window.to) throw new Error('window must contain 30 days');
  const all = totals(merged, window, SOURCES);
  const decision = totals(merged, window, DECISION_SOURCES);
  const verifyTotal = VERIFY_KINDS.reduce((sum, kind) => sum + all.verify[kind], 0);

  const bySource = {};
  let tokens = 0;
  for (const source of SOURCES) {
    const acc = totals(merged, window, [source]);
    const override = usageOverrides[source];
    const usage = override
      ? { total: Object.entries(override).filter(([date]) => date >= window.from && date <= window.to).reduce((sum, [, value]) => sum + value, 0), cacheReuse: null, source: 'account-api' }
      : { total: acc.usage.input + acc.usage.output, cacheReuse: acc.usage.input ? round(acc.usage.cacheRead / acc.usage.input) : null, source: 'local-log' };
    tokens += usage.total;
    bySource[source] = {
      turns: acc.turns.total,
      changeTurns: acc.turns.change,
      ...workflowRates(acc),
      handoffs: acc.handoffs,
      decisionPoints: DECISION_SOURCES.includes(source) ? decisionPoints(acc, acc.turns.total) : null,
      interventions: acc.decide.interventions,
      usage,
    };
  }

  const prOutcome = outcomes;
  const finished = prOutcome.merged + prOutcome.closed;
  const days = [];
  for (let date = window.from; date <= window.to; date = addDays(date, 1)) {
    // bySource lets the daily chart stack both platforms in one bar.
    const day = { date, turns: 0, changeTurns: 0, bySource: Object.fromEntries(SOURCES.map((source) => [source, { change: 0 }])) };
    for (const source of SOURCES) {
      const data = merged[date]?.[source];
      if (!data) continue;
      day.bySource[source] = { change: data.turns.change };
      day.turns += data.turns.total;
      day.changeTurns += data.turns.change;
    }
    days.push(day);
  }

  return parsePublicWorkflow({
    schemaVersion: PUBLIC_SCHEMA,
    metricScope: 'agent-workflow',
    rulesVersion: RULES_VERSION,
    timezone: 'Asia/Seoul',
    window,
    coverage,
    closedTasks: closed,
    summary: {
      turns: all.turns.total,
      changeTurns: all.turns.change,
      ...workflowRates(all),
      handoffs: all.handoffs,
      decisionPoints: { ...decisionPoints(decision, decision.turns.total), sources: DECISION_SOURCES },
      interventions: all.decide.interventions,
      agentPrs: { merged: prOutcome.merged, closed: prOutcome.closed, open: prOutcome.open },
      mergeRate: rate(prOutcome.merged, finished),
      medianLeadTimeHours: prOutcome.merged >= 3 ? round(prOutcome.medianLeadTimeHours, 1) : null,
      revertRate: rate(prOutcome.reverted, prOutcome.merged),
      tokensPerMergedPr: prOutcome.merged > 0 ? Math.round(tokens / prOutcome.merged) : null,
    },
    verifyMix: { n: verifyTotal, ...Object.fromEntries(VERIFY_KINDS.map((kind) => [kind, verifyTotal ? round(all.verify[kind] / verifyTotal) : null])) },
    bySource,
    days,
  });
}

// ---- strict validation ------------------------------------------------------------------------

function exactKeys(value, expected, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`invalid ${name}`);
  if (Object.keys(value).sort().join(',') !== [...expected].sort().join(',')) throw new Error(`invalid ${name} keys`);
}

function count(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`invalid ${name}`);
  return value;
}

function ratio(value, name, { nullable = true } = {}) {
  if (value === null && nullable) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`invalid ${name}`);
  return value;
}

function nullableNumber(value, name) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`invalid ${name}`);
  return value;
}

function parseRate(value, name) {
  exactKeys(value, ['rate', 'n'], name);
  const n = count(value.n, `${name}.n`);
  const parsed = ratio(value.rate, `${name}.rate`);
  if ((n < MIN_SAMPLE) !== (parsed === null)) throw new Error(`${name} must be null exactly when n < ${MIN_SAMPLE}`);
  return { rate: parsed, n };
}

function parseDecision(value, name, withSources) {
  exactKeys(value, withSources ? ['per10Turns', 'n', 'sources'] : ['per10Turns', 'n'], name);
  const n = count(value.n, `${name}.n`);
  const per10Turns = nullableNumber(value.per10Turns, `${name}.per10Turns`);
  if ((n < MIN_SAMPLE) !== (per10Turns === null)) throw new Error(`${name} must be null exactly when n < ${MIN_SAMPLE}`);
  const out = { per10Turns, n };
  if (withSources) {
    if (!Array.isArray(value.sources) || value.sources.some((source) => !SOURCES.includes(source))) throw new Error(`invalid ${name}.sources`);
    out.sources = [...value.sources];
  }
  return out;
}

const RATE_KEYS = ['contextFirst', 'planned', 'skillGuided'];

function parseHandoffs(value, name) {
  exactKeys(value, ['made', 'checked'], name);
  return { made: count(value.made, `${name}.made`), checked: count(value.checked, `${name}.checked`) };
}

// Tasks a person closed in the window, by outcome. Unread results never reach this document.
function parseClosedTasks(value) {
  exactKeys(value, [...OUTCOMES, 'built'], 'closedTasks');
  const parsed = Object.fromEntries([...OUTCOMES, 'built'].map((key) => [key, count(value[key], `closedTasks.${key}`)]));
  const changed = OUTCOMES.filter((key) => key !== 'noProductChange').reduce((sum, key) => sum + parsed[key], 0);
  if (parsed.built > changed) throw new Error('closedTasks.built exceeds changed tasks');
  return parsed;
}

export function parsePublicWorkflow(value) {
  exactKeys(value, ['schemaVersion', 'metricScope', 'rulesVersion', 'timezone', 'window', 'coverage', 'closedTasks', 'summary', 'verifyMix', 'bySource', 'days'], 'public workflow');
  if (value.schemaVersion !== PUBLIC_SCHEMA || value.metricScope !== 'agent-workflow' || value.timezone !== 'Asia/Seoul' || value.rulesVersion !== RULES_VERSION) throw new Error('invalid public identity');
  exactKeys(value.window, ['from', 'to'], 'window');
  const window = { from: parseDate(value.window.from), to: parseDate(value.window.to) };
  if (addDays(window.from, DAYS - 1) !== window.to) throw new Error('window must contain 30 days');
  if (!['complete', 'partial'].includes(value.coverage)) throw new Error('invalid coverage');

  const s = value.summary;
  exactKeys(s, ['turns', 'changeTurns', ...RATE_KEYS, 'handoffs', 'decisionPoints', 'interventions', 'agentPrs', 'mergeRate', 'medianLeadTimeHours', 'revertRate', 'tokensPerMergedPr'], 'summary');
  exactKeys(s.agentPrs, ['merged', 'closed', 'open'], 'summary.agentPrs');
  const summary = {
    turns: count(s.turns, 'summary.turns'),
    changeTurns: count(s.changeTurns, 'summary.changeTurns'),
    ...Object.fromEntries(RATE_KEYS.map((key) => [key, parseRate(s[key], `summary.${key}`)])),
    handoffs: parseHandoffs(s.handoffs, 'summary.handoffs'),
    decisionPoints: parseDecision(s.decisionPoints, 'summary.decisionPoints', true),
    interventions: count(s.interventions, 'summary.interventions'),
    agentPrs: { merged: count(s.agentPrs.merged, 'agentPrs.merged'), closed: count(s.agentPrs.closed, 'agentPrs.closed'), open: count(s.agentPrs.open, 'agentPrs.open') },
    mergeRate: parseRate(s.mergeRate, 'summary.mergeRate'),
    medianLeadTimeHours: nullableNumber(s.medianLeadTimeHours, 'summary.medianLeadTimeHours'),
    revertRate: parseRate(s.revertRate, 'summary.revertRate'),
    tokensPerMergedPr: s.tokensPerMergedPr === null ? null : count(s.tokensPerMergedPr, 'summary.tokensPerMergedPr'),
  };

  exactKeys(value.verifyMix, ['n', ...VERIFY_KINDS], 'verifyMix');
  const verifyMix = { n: count(value.verifyMix.n, 'verifyMix.n'), ...Object.fromEntries(VERIFY_KINDS.map((kind) => [kind, ratio(value.verifyMix[kind], `verifyMix.${kind}`)])) };

  exactKeys(value.bySource, SOURCES, 'bySource');
  const bySource = {};
  for (const source of SOURCES) {
    const item = value.bySource[source];
    exactKeys(item, ['turns', 'changeTurns', ...RATE_KEYS, 'handoffs', 'decisionPoints', 'interventions', 'usage'], `bySource.${source}`);
    exactKeys(item.usage, ['total', 'cacheReuse', 'source'], `bySource.${source}.usage`);
    if (!['local-log', 'account-api'].includes(item.usage.source)) throw new Error('invalid usage source');
    bySource[source] = {
      turns: count(item.turns, 'turns'),
      changeTurns: count(item.changeTurns, 'changeTurns'),
      ...Object.fromEntries(RATE_KEYS.map((key) => [key, parseRate(item[key], `bySource.${source}.${key}`)])),
      handoffs: parseHandoffs(item.handoffs, `bySource.${source}.handoffs`),
      decisionPoints: item.decisionPoints === null ? null : parseDecision(item.decisionPoints, `bySource.${source}.decisionPoints`, false),
      interventions: count(item.interventions, 'interventions'),
      usage: { total: count(item.usage.total, 'usage.total'), cacheReuse: ratio(item.usage.cacheReuse, 'usage.cacheReuse'), source: item.usage.source },
    };
  }

  if (!Array.isArray(value.days) || value.days.length !== DAYS) throw new Error('days must contain 30 entries');
  const days = value.days.map((day, index) => {
    exactKeys(day, ['date', 'turns', 'changeTurns', 'bySource'], 'day');
    if (parseDate(day.date) !== addDays(window.from, index)) throw new Error('days must be contiguous');
    exactKeys(day.bySource, SOURCES, 'day.bySource');
    const bySource = Object.fromEntries(SOURCES.map((source) => {
      exactKeys(day.bySource[source], ['change'], 'day.bySource source');
      return [source, { change: count(day.bySource[source].change, 'day.bySource.change') }];
    }));
    const parsed = { date: day.date, turns: count(day.turns, 'day.turns'), changeTurns: count(day.changeTurns, 'day.changeTurns'), bySource };
    if (parsed.changeTurns > parsed.turns) throw new Error('inconsistent day counts');
    if (SOURCES.reduce((total, source) => total + bySource[source].change, 0) !== parsed.changeTurns) throw new Error('day bySource mismatch');
    return parsed;
  });
  if (days.reduce((sum, day) => sum + day.turns, 0) !== summary.turns) throw new Error('summary turns mismatch');

  for (const key of ['made', 'checked']) if (SOURCES.reduce((sum, source) => sum + bySource[source].handoffs[key], 0) !== summary.handoffs[key]) throw new Error('summary handoffs mismatch');

  return { schemaVersion: PUBLIC_SCHEMA, metricScope: 'agent-workflow', rulesVersion: RULES_VERSION, timezone: 'Asia/Seoul', window, coverage: value.coverage, closedTasks: parseClosedTasks(value.closedTasks), summary, verifyMix, bySource, days };
}
