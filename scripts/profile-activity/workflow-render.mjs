// Section SVGs for the README agent workflow block: summary strip, stage cards, 30-day daily bars by platform.
// Each SVG keeps the graphic, its own labels and numbers; plain text (heading, period, caption, footnotes)
// lives in the Markdown fragments around it (workflow-markdown.mjs), so the README decides order and wording.
import { parsePublicWorkflow } from './workflow-public.mjs';

export const SECTIONS = ['summary', 'stages', 'daily'];
export const SECTION_WIDTH = 836;
const W = SECTION_WIDTH;

function escapeXml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

const pct = (value) => (value?.rate === null || value?.rate === undefined ? '—' : `${Math.round(value.rate * 100)}%`);
// Already escaped for SVG text. A small share is not shown as 0%, which would read as never.
const share = (value) => (value === null ? '—' : value > 0 && value < 0.01 ? '&lt;1%' : `${Math.round(value * 100)}%`);
const per10 = (value, na) => (value === null ? na : value.per10Turns === null ? '—' : String(value.per10Turns));

const STYLE = `<defs><style>text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;fill:#1f2328}.grid,.divider{stroke:#d0d7de}.stage{fill:#f6f8fa;stroke:#d0d7de}.arrow{stroke:#8c959f;fill:none;stroke-width:1.25}.accent{fill:#0969da}.track{fill:#eaeef2}.bar-empty{fill:#8c959f;fill-opacity:.35}.mix-test{fill:#0969da}.mix-typeLint{fill:#54aeff}.mix-build{fill:#8250df}.mix-runtime{fill:#1a7f37}.mix-review{fill:#bf3989}.out-passed{fill:#0969da}.out-knownFailures{fill:#bf8700}.out-failed{fill:#cf222e}.out-unchecked{fill:#8c959f}.src-codex{fill:#0969da}.src-claude-code{fill:#bc4c00}.muted{fill:#59636e}@media(prefers-color-scheme:dark){text{fill:#e6edf3}.grid,.divider{stroke:#30363d}.stage{fill:#161b22;stroke:#30363d}.arrow{stroke:#8b949e}.accent{fill:#58a6ff}.track{fill:#21262d}.bar-empty{fill:#8b949e;fill-opacity:.35}.mix-test{fill:#58a6ff}.mix-typeLint{fill:#a5d6ff}.mix-build{fill:#a371f7}.mix-runtime{fill:#3fb950}.mix-review{fill:#db61a2}.out-passed{fill:#388bfd}.out-knownFailures{fill:#c69026}.out-failed{fill:#da3633}.out-unchecked{fill:#8b949e}.src-codex{fill:#58a6ff}.src-claude-code{fill:#f0883e}.muted{fill:#9198a1}}</style></defs>`;

const COPY = {
  en: {
    na: 'n/a',
    sources: { codex: 'Codex', 'claude-code': 'Claude Code' },
    summary: {
      title: 'Agent workflow summary',
      closed: 'Closed after checks passed',
      outcomes: { passed: 'All passed', knownFailures: 'Known failures', failed: 'Failed', unchecked: 'Unchecked' },
      built: 'Build passed too',
      prs: 'Merged agent PRs',
      prsEmpty: 'no PRs in scope yet',
      prsSub: (m) => `merge rate ${pct(m.summary.mergeRate)}`,
      decide: 'Human decision points',
      decideSub: 'questions per 10 turns',
      interventions: 'Human interventions',
      interventionsSub: 'stops and rejections',
    },
    stages: {
      title: 'Plan, execute, verify and decide stages',
      plan: 'Plan', execute: 'Execute', verify: 'Verify', decide: 'Decide',
      contextFirst: 'Context first', planned: 'Planned', skillGuided: 'Skill-guided', handoffs: 'Handed off', handoffsChecked: 'In passed tasks', changeTurns: 'Change turns',
      asks: 'Asks / 10 turns', interventions: 'Interventions',
      checks: (n) => `${n} checks`,
      mix: { test: 'Test', typeLint: 'Lint', build: 'Build', runtime: 'Run', review: 'Review' },
    },
    daily: { title: 'Change turns per day' },
  },
  ko: {
    na: '측정 불가',
    sources: { codex: 'Codex', 'claude-code': 'Claude Code' },
    summary: {
      title: '에이전트 워크플로 요약',
      closed: '검사 통과 뒤 닫은 작업',
      outcomes: { passed: '모두 통과', knownFailures: '기존 실패 있음', failed: '실패', unchecked: '검사 안 함' },
      built: '빌드까지 통과',
      prs: '병합된 에이전트 PR',
      prsEmpty: '집계 범위의 PR 없음',
      prsSub: (m) => `병합률 ${pct(m.summary.mergeRate)}`,
      decide: '사람의 판단 지점',
      decideSub: '10턴당 질문',
      interventions: '사람의 개입',
      interventionsSub: '중단과 거부',
    },
    stages: {
      title: '계획·실행·검증·판단 단계',
      plan: '계획', execute: '실행', verify: '검증', decide: '판단',
      contextFirst: '맥락 먼저', planned: '계획 수립', skillGuided: '스킬 기반', handoffs: '맡긴 일', handoffsChecked: '통과한 작업의 것', changeTurns: '변경 턴',
      asks: '10턴당 질문', interventions: '개입',
      checks: (n) => `검증 ${n}회`,
      mix: { test: '테스트', typeLint: '린트', build: '빌드', runtime: '실행', review: '리뷰' },
    },
    daily: { title: '일별 변경 턴' },
  },
};

function frame(width, height, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
<title>${escapeXml(title)}</title>
${STYLE}
${body}
</svg>
`;
}

const dot = (source, cx, cy) => `<circle class="src-${source}" cx="${cx}" cy="${cy}" r="3.5"/>`;

// Closed tasks by outcome. Tasks without a product change have nothing to check and stay out of the total.
const OUTCOME_ORDER = ['passed', 'knownFailures', 'failed', 'unchecked'];
export function closedCounts(m) {
  const changed = OUTCOME_ORDER.reduce((sum, key) => sum + m.closedTasks[key], 0);
  return { changed, checked: m.closedTasks.passed + m.closedTasks.knownFailures };
}

const closedNumber = (m, y) => {
  const { changed, checked } = closedCounts(m);
  return `<text x="0" y="${y}" font-size="46" font-weight="650" class="accent">${checked}<tspan class="muted" font-size="22" font-weight="600"> / ${changed}</tspan></text>`;
};

function outcomeBar(m, y, width) {
  const { changed } = closedCounts(m);
  const present = OUTCOME_ORDER.filter((key) => m.closedTasks[key] > 0);
  if (changed === 0) return `<rect class="track" x="0" y="${y}" width="${width}" height="8" rx="3"/>`;
  const gap = 2;
  const minimum = 4; // one task among hundreds must still be visible
  const room = width - gap * (present.length - 1) - minimum * present.length;
  let x = 0;
  return present.map((key) => {
    const w = minimum + (room * m.closedTasks[key]) / changed;
    const rect = `<rect class="out-${key}" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="8" rx="2"/>`;
    x += w + gap;
    return rect;
  }).join('');
}

const outcomeItem = (m, s, key, x, y) => `<rect class="out-${key}" x="${x}" y="${y - 8}" width="8" height="8" rx="1.5"/><text x="${x + 12}" y="${y}" font-size="11"><tspan opacity=".8">${escapeXml(s.outcomes[key])}</tspan><tspan font-weight="600" dx="4">${m.closedTasks[key]}</tspan></text>`;

function summarySvg(m, c) {
  const s = c.summary;
  const parts = [];
  parts.push(`<text x="0" y="18" font-size="12" opacity=".68">${escapeXml(s.closed)}</text>`);
  parts.push(closedNumber(m, 64));
  parts.push(`<text x="258" y="46" font-size="10.5" opacity=".68">${escapeXml(s.built)}</text><text x="258" y="64" font-size="16" font-weight="600">${m.closedTasks.built}</text>`);
  parts.push(outcomeBar(m, 80, 372));
  [0, 102, 224, 300].forEach((x, index) => parts.push(outcomeItem(m, s, OUTCOME_ORDER[index], x, 108)));
  const prs = m.summary.agentPrs;
  const hasPrs = prs.merged + prs.closed + prs.open > 0;
  const kpis = [
    [s.prs, hasPrs ? String(prs.merged) : '—', hasPrs ? s.prsSub(m) : s.prsEmpty],
    [s.decide, per10(m.summary.decisionPoints, c.na), s.decideSub],
    [s.interventions, String(m.summary.interventions), s.interventionsSub],
  ];
  kpis.forEach(([label, value, sub], index) => {
    const x = 404 + index * 150;
    parts.push(`<line class="divider" x1="${x}" y1="6" x2="${x}" y2="110" opacity=".55"/>`);
    parts.push(`<text x="${x + 16}" y="18" font-size="12" opacity=".68">${escapeXml(label)}</text>`);
    parts.push(`<text x="${x + 16}" y="54" font-size="25" font-weight="650">${escapeXml(value)}</text>`);
    parts.push(`<text x="${x + 16}" y="76" font-size="10.5" opacity=".58">${escapeXml(sub)}</text>`);
  });
  return frame(W, 114, s.title, parts.join('\n'));
}

function stagesSvg(m, c, mode) {
  const t = c.stages;
  const top = mode === 'by-source' ? 24 : 0;
  const parts = [];
  if (mode === 'by-source') {
    parts.push(`${dot('codex', W - 150, 8)}<text x="${W - 141}" y="12" font-size="10.5" opacity=".8">${c.sources.codex}</text>`);
    parts.push(`${dot('claude-code', W - 76, 8)}<text x="${W - 67}" y="12" font-size="10.5" opacity=".8">${c.sources['claude-code']}</text>`);
  }
  const gap = 18.33;
  const cardW = 195;
  const cardH = mode === 'by-source' ? 177 : 128;
  const r1 = top + 52;
  const r2 = mode === 'by-source' ? top + 94 : top + 84;
  const r3 = mode === 'by-source' ? top + 136 : top + 116;
  const value = (all, codex, claude, x, y) => (mode === 'by-source'
    ? `${dot('codex', x + 3.5, y - 5)}<text x="${x + 12}" y="${y}" font-size="13" font-weight="600">${escapeXml(codex)}</text>${dot('claude-code', x + 87.5, y - 5)}<text x="${x + 96}" y="${y}" font-size="13" font-weight="600">${escapeXml(claude)}</text>`
    : `<text x="${x + 164}" y="${y - 26}" font-size="13" font-weight="600" text-anchor="end">${escapeXml(all)}</text>`);
  const row = (label, values, x, y) => (mode === 'by-source'
    ? `<text x="${x}" y="${y}" font-size="11" opacity=".68">${escapeXml(label)}</text>${value(...values, x, y + 20)}`
    : `<text x="${x}" y="${y - 6}" font-size="11" opacity=".68">${escapeXml(label)}</text>${value(...values, x, y + 20)}`);
  const src = m.bySource;
  const s = m.summary;
  const cards = [
    [t.plan, (x) => row(t.contextFirst, [pct(s.contextFirst), pct(src.codex.contextFirst), pct(src['claude-code'].contextFirst)], x, r1)
      + row(t.planned, [pct(s.planned), pct(src.codex.planned), pct(src['claude-code'].planned)], x, r2)
      + row(t.skillGuided, [pct(s.skillGuided), pct(src.codex.skillGuided), pct(src['claude-code'].skillGuided)], x, r3)],
    [t.execute, (x) => row(t.handoffs, [String(s.handoffs.made), String(src.codex.handoffs.made), String(src['claude-code'].handoffs.made)], x, r1)
      + row(t.handoffsChecked, [String(s.handoffs.checked), String(src.codex.handoffs.checked), String(src['claude-code'].handoffs.checked)], x, r2)
      + row(t.changeTurns, [String(s.changeTurns), String(src.codex.changeTurns), String(src['claude-code'].changeTurns)], x, r3)],
    [t.verify, (x) => {
      const mix = m.verifyMix;
      const kinds = ['test', 'typeLint', 'build', 'runtime', 'review'];
      let cursor = x;
      const segments = kinds.map((kind) => {
        const width = (mix[kind] ?? 0) * 164;
        const rect = width > 0 ? `<rect class="mix-${kind}" x="${cursor.toFixed(1)}" y="${top + 40}" width="${width.toFixed(1)}" height="10"/>` : '';
        cursor += width;
        return rect;
      }).join('');
      const legend = kinds.map((kind, index) => {
        const lx = x + (index % 2) * 84;
        const ly = top + 66 + Math.floor(index / 2) * 20;
        return `<rect class="mix-${kind}" x="${lx}" y="${ly}" width="8" height="8" rx="1.5"/><text x="${lx + 13}" y="${ly + 8}" font-size="11" opacity=".8">${escapeXml(t.mix[kind])} ${share(mix[kind])}</text>`;
      }).join('');
      return `<text x="${x + 164}" y="${top + 26}" font-size="10.5" text-anchor="end" opacity=".62">${escapeXml(t.checks(mix.n))}</text>`
        + `<clipPath id="mix-clip"><rect x="${x}" y="${top + 40}" width="164" height="10" rx="3"/></clipPath><rect class="track" x="${x}" y="${top + 40}" width="164" height="10" rx="3"/><g clip-path="url(#mix-clip)">${segments}</g>${legend}`;
    }],
    [t.decide, (x) => row(t.asks, [per10(s.decisionPoints, c.na), per10(src.codex.decisionPoints, c.na), per10(src['claude-code'].decisionPoints, c.na)], x, r1)
      + row(t.interventions, [String(s.interventions), String(src.codex.interventions), String(src['claude-code'].interventions)], x, r2)],
  ];
  cards.forEach(([title, body], index) => {
    const left = 0.5 + index * (cardW + gap);
    const x = left + 15.5;
    parts.push(`<rect class="stage" x="${left.toFixed(2)}" y="${top + 0.5}" width="${cardW}" height="${cardH}" rx="6"/>`);
    if (index < cards.length - 1) {
      const ax = left + cardW + 3.5;
      const ay = top + Math.round(cardH / 2);
      parts.push(`<path class="arrow" d="M${ax.toFixed(2)} ${ay}h11.33m-5 -5l5 5l-5 5"/>`);
    }
    parts.push(`<text x="${x.toFixed(2)}" y="${top + 26}" font-size="14" font-weight="600">${escapeXml(title)}</text>`);
    parts.push(body(x));
  });
  return frame(W, top + cardH + 2, t.title, parts.join('\n'));
}

// Daily change turns for the last 30 days. Each bar stacks Codex (bottom) and Claude Code (top).
// A share bar on top (turns per platform) doubles as the colour legend.
function dailyBody(m, c, width) {
  const tc = m.bySource.codex.turns;
  const ta = m.bySource['claude-code'].turns;
  const codexShare = tc + ta === 0 ? null : tc / (tc + ta);
  const parts = [];
  const pc = codexShare === null ? null : Math.round(codexShare * 100);
  const label = (source, value) => `<tspan font-weight="600">${c.sources[source]}</tspan><tspan class="muted"> ${value === null ? '—' : `${value}%`}</tspan>`;
  parts.push(`${dot('codex', 4, 7)}<text x="13" y="11" font-size="12">${label('codex', pc)}</text>`);
  parts.push(`<text x="${width - 13}" y="11" font-size="12" text-anchor="end">${label('claude-code', pc === null ? null : 100 - pc)}</text>${dot('claude-code', width - 4, 7)}`);
  if (codexShare === null) parts.push(`<rect class="track" x="0" y="20" width="${width}" height="6" rx="3"/>`);
  else {
    const split = Math.round(width * codexShare);
    if (split > 1) parts.push(`<rect class="src-codex" x="0" y="20" width="${split - 1}" height="6" rx="3"/>`);
    if (width - split > 1) parts.push(`<rect class="src-claude-code" x="${split + 1}" y="20" width="${width - split - 1}" height="6" rx="3"/>`);
  }
  const top = 44;
  const base = width === W ? 144 : 134;
  const slot = width / m.days.length;
  const barW = Math.max(4, Math.round(slot * (width === W ? 0.56 : 0.62)));
  const maximum = Math.max(1, ...m.days.map((day) => day.changeTurns));
  parts.push(`<line class="grid" x1="0" y1="${base + 0.5}" x2="${width}" y2="${base + 0.5}" opacity=".65"/>`);
  const STACK = ['codex', 'claude-code']; // bottom to top
  m.days.forEach((day, index) => {
    const x = (index * slot + (slot - barW) / 2).toFixed(1);
    const by = day.bySource;
    const tip = `<title>${day.date}: Codex ${by.codex.change}, Claude Code ${by['claude-code'].change}</title>`;
    if (day.changeTurns === 0) {
      parts.push(`<rect class="bar-empty" x="${x}" y="${base - 2}" width="${barW}" height="2" rx="1">${tip}</rect>`);
      return;
    }
    // Heights are cumulative so rounding never makes the stack taller than the total.
    const scale = (value) => Math.round((value / maximum) * (base - top));
    const total = Math.max(4, scale(day.changeTurns));
    const segments = [];
    let below = 0;
    for (const source of STACK) {
      const { change } = by[source];
      if (change === 0) continue;
      const upTo = source === STACK.at(-1) ? day.changeTurns : below + change;
      const y0 = base - Math.round((total * below) / day.changeTurns);
      const y1 = base - Math.round((total * upTo) / day.changeTurns);
      if (y0 - y1 > 0) segments.push(`<rect class="src-${source}" x="${x}" y="${y1}" width="${barW}" height="${y0 - y1}"/>`);
      below = upTo;
    }
    const clip = `bar-${index}-${width}`;
    parts.push(`<g>${tip}<clipPath id="${clip}"><rect x="${x}" y="${base - total}" width="${barW}" height="${total}" rx="3"/></clipPath><g clip-path="url(#${clip})">${segments.join('')}</g></g>`);
  });
  const last = m.days.length - 1;
  const ticks = width === W ? [0, 7, 14, 21, last] : [0, Math.floor(last / 2), last];
  for (const index of ticks) {
    const anchor = index === 0 ? 'start' : index === last ? 'end' : 'middle';
    const x = index === 0 ? 0 : index === last ? width : (index * slot + slot / 2).toFixed(1);
    parts.push(`<text class="muted" x="${x}" y="${base + 16}" font-size="10" text-anchor="${anchor}">${m.days[index].date.slice(5)}</text>`);
  }
  return { body: parts.join('\n'), height: base + 20 };
}

function dailySvg(m, c) {
  const { body, height } = dailyBody(m, c, W);
  return frame(W, height, c.daily.title, body);
}

// Narrow variants for README widths below the desktop breakpoint (~263–575px). Like the existing
// ai-assisted-development-narrow.svg they use width="100%" with no viewBox, so text keeps its real size,
// and a 263px column is centred by a nested <svg x="50%"> (plain SVG, no CSS transform percentages).
export const NARROW_COLUMN = 263;
const N = NARROW_COLUMN;

function narrowFrame(height, title, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="${height}" role="img" aria-label="${escapeXml(title)}">
<title>${escapeXml(title)}</title>
${STYLE}
<svg x="50%" overflow="visible"><g transform="translate(${-N / 2} 0)">
${body}
</g></svg>
</svg>
`;
}

function stageRows(m, c) {
  const t = c.stages;
  const s = m.summary;
  const src = m.bySource;
  const triple = (key, format) => [format(s[key]), format(src.codex[key]), format(src['claude-code'][key])];
  const asks = (value) => per10(value, c.na);
  const count = (value) => String(value);
  return [
    [t.plan, [[t.contextFirst, triple('contextFirst', pct)], [t.planned, triple('planned', pct)], [t.skillGuided, triple('skillGuided', pct)]]],
    [t.execute, [[t.handoffs, triple('handoffs', (value) => String(value.made))], [t.handoffsChecked, triple('handoffs', (value) => String(value.checked))], [t.changeTurns, triple('changeTurns', count)]]],
    [t.verify, null],
    [t.decide, [[t.asks, triple('decisionPoints', asks)], [t.interventions, triple('interventions', count)]]],
  ];
}

function verifyMix(m, c, x, y, width, clipId) {
  const mix = m.verifyMix;
  const kinds = ['test', 'typeLint', 'build', 'runtime', 'review'];
  let cursor = x;
  const segments = kinds.map((kind) => {
    const w = (mix[kind] ?? 0) * width;
    const rect = w > 0 ? `<rect class="mix-${kind}" x="${cursor.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="10"/>` : '';
    cursor += w;
    return rect;
  }).join('');
  const legend = kinds.map((kind, index) => {
    const lx = x + (index % 2) * Math.round(width / 2);
    const ly = y + 24 + Math.floor(index / 2) * 20;
    return `<rect class="mix-${kind}" x="${lx}" y="${ly}" width="8" height="8" rx="1.5"/><text x="${lx + 13}" y="${ly + 8}" font-size="11" opacity=".8">${escapeXml(c.stages.mix[kind])} ${share(mix[kind])}</text>`;
  }).join('');
  return `<clipPath id="${clipId}"><rect x="${x}" y="${y}" width="${width}" height="10" rx="3"/></clipPath><rect class="track" x="${x}" y="${y}" width="${width}" height="10" rx="3"/><g clip-path="url(#${clipId})">${segments}</g>${legend}`;
}

function summaryNarrow(m, c) {
  const s = c.summary;
  const parts = [`<text x="0" y="16" font-size="12" opacity=".68">${escapeXml(s.closed)}</text>`, closedNumber(m, 62), outcomeBar(m, 76, N)];
  OUTCOME_ORDER.forEach((key, index) => parts.push(outcomeItem(m, s, key, (index % 2) * 132, 104 + Math.floor(index / 2) * 20)));
  parts.push(`<text x="0" y="146" font-size="11"><tspan opacity=".68">${escapeXml(s.built)}</tspan><tspan font-weight="600" dx="4">${m.closedTasks.built}</tspan></text>`);
  let y = 146;
  const prs = m.summary.agentPrs;
  const hasPrs = prs.merged + prs.closed + prs.open > 0;
  const kpis = [
    [s.prs, hasPrs ? String(prs.merged) : '—', hasPrs ? s.prsSub(m) : s.prsEmpty],
    [s.decide, per10(m.summary.decisionPoints, c.na), s.decideSub],
    [s.interventions, String(m.summary.interventions), s.interventionsSub],
  ];
  kpis.forEach(([label, value, sub]) => {
    y += 12;
    parts.push(`<line class="divider" x1="0" y1="${y}" x2="${N}" y2="${y}" opacity=".55"/>`);
    parts.push(`<text x="0" y="${y + 20}" font-size="12" opacity=".68">${escapeXml(label)}</text>`);
    parts.push(`<text x="0" y="${y + 37}" font-size="10.5" opacity=".58">${escapeXml(sub)}</text>`);
    parts.push(`<text x="${N}" y="${y + 31}" font-size="22" font-weight="650" text-anchor="end">${escapeXml(value)}</text>`);
    y += 42;
  });
  return narrowFrame(y + 4, s.title, parts.join('\n'));
}

function stagesNarrow(m, c, mode) {
  const t = c.stages;
  const parts = [];
  let y = 0;
  if (mode === 'by-source') {
    parts.push(`${dot('codex', N - 141, 8)}<text x="${N - 132}" y="12" font-size="10.5" opacity=".8">${c.sources.codex}</text>`);
    parts.push(`${dot('claude-code', N - 77, 8)}<text x="${N - 68}" y="12" font-size="10.5" opacity=".8">${c.sources['claude-code']}</text>`);
    y = 24;
  }
  const cardH = 122;
  const rows = stageRows(m, c);
  rows.forEach(([title, list], index) => {
    parts.push(`<rect class="stage" x="0.5" y="${y + 0.5}" width="${N - 1}" height="${cardH}" rx="6"/>`);
    parts.push(`<text x="14" y="${y + 26}" font-size="14" font-weight="600">${escapeXml(title)}</text>`);
    if (list === null) {
      parts.push(`<text x="${N - 14}" y="${y + 26}" font-size="10.5" text-anchor="end" opacity=".62">${escapeXml(t.checks(m.verifyMix.n))}</text>`);
      parts.push(verifyMix(m, c, 14, y + 38, N - 28, 'mix-clip-narrow'));
    } else {
      list.forEach(([label, [all, codex, claude]], row) => {
        const ly = y + 54 + row * 26;
        parts.push(`<text x="14" y="${ly}" font-size="11" opacity=".68">${escapeXml(label)}</text>`);
        if (mode === 'by-source') {
          parts.push(`${dot('codex', 141.5, ly - 5)}<text x="150" y="${ly}" font-size="13" font-weight="600">${escapeXml(codex)}</text>`);
          parts.push(`${dot('claude-code', 199.5, ly - 5)}<text x="208" y="${ly}" font-size="13" font-weight="600">${escapeXml(claude)}</text>`);
        } else {
          parts.push(`<text x="${N - 14}" y="${ly}" font-size="13" font-weight="600" text-anchor="end">${escapeXml(all)}</text>`);
        }
      });
    }
    y += cardH + 1;
    if (index < rows.length - 1) {
      const ax = Math.round(N / 2);
      parts.push(`<path class="arrow" d="M${ax} ${y + 3}v11.33m-5 -5l5 5l5 -5"/>`);
      y += 18;
    }
  });
  return narrowFrame(y + 1, t.title, parts.join('\n'));
}

function dailyNarrow(m, c) {
  const { body, height } = dailyBody(m, c, N);
  return narrowFrame(height, c.daily.title, body);
}

// mode: 'by-source' shows Codex / Claude Code values with a colour legend; 'combined' shows one value.
// variant: 'wide' for the desktop README column, 'narrow' for the <picture> source below the breakpoint.
export function renderSectionSvgs(input, { locale = 'en', mode = 'by-source', variant = 'wide' } = {}) {
  if (!COPY[locale]) throw new Error('unsupported locale');
  if (!['by-source', 'combined'].includes(mode)) throw new Error('unsupported mode');
  if (!['wide', 'narrow'].includes(variant)) throw new Error('unsupported variant');
  const m = parsePublicWorkflow(input);
  const c = COPY[locale];
  if (variant === 'narrow') return { summary: summaryNarrow(m, c), stages: stagesNarrow(m, c, mode), daily: dailyNarrow(m, c) };
  return { summary: summarySvg(m, c), stages: stagesSvg(m, c, mode), daily: dailySvg(m, c) };
}
