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

// null means the value cannot be shown (too few turns, or not looked up). Its cell or row is left out: a dash that never
// fills reads as a neglected metric.
const pct = (value) => (value?.rate === null || value?.rate === undefined ? null : `${Math.round(value.rate * 100)}%`);
// Already escaped for SVG text. A small share is not shown as 0%, which would read as never.
const share = (value) => (value === null ? '0%' : value > 0 && value < 0.01 ? '&lt;1%' : `${Math.round(value * 100)}%`);
const per10 = (value) => (value === null || value.per10Turns === null ? null : String(value.per10Turns));

const STYLE = `<defs><style>text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;fill:#1f2328}.grid,.divider{stroke:#d0d7de}.stage{fill:#f6f8fa;stroke:#d0d7de}.arrow{stroke:#8c959f;fill:none;stroke-width:1.25}.track{fill:#eaeef2}.bar-empty{fill:#8c959f;fill-opacity:.35}.mix-test{fill:#0969da}.mix-typeLint{fill:#54aeff}.mix-build{fill:#8250df}.mix-runtime{fill:#1a7f37}.mix-review{fill:#bf3989}.out-passed{fill:#0969da}.out-knownFailures{fill:#bf8700}.out-failed{fill:#cf222e}.out-unchecked{fill:#8c959f}.src-codex{fill:#0969da}.src-claude-code{fill:#bc4c00}.muted{fill:#59636e}@media(prefers-color-scheme:dark){text{fill:#e6edf3}.grid,.divider{stroke:#30363d}.stage{fill:#161b22;stroke:#30363d}.arrow{stroke:#8b949e}.track{fill:#21262d}.bar-empty{fill:#8b949e;fill-opacity:.35}.mix-test{fill:#58a6ff}.mix-typeLint{fill:#a5d6ff}.mix-build{fill:#a371f7}.mix-runtime{fill:#3fb950}.mix-review{fill:#db61a2}.out-passed{fill:#388bfd}.out-knownFailures{fill:#c69026}.out-failed{fill:#da3633}.out-unchecked{fill:#8b949e}.src-codex{fill:#58a6ff}.src-claude-code{fill:#f0883e}.muted{fill:#9198a1}}</style></defs>`;

const COPY = {
  en: {
    sources: { codex: 'Codex', 'claude-code': 'Claude Code' },
    summary: {
      title: 'Agent workflow summary',
      closed: 'Closed tasks',
      outcomes: { passed: 'All passed', knownFailures: 'Known failures', failed: 'Failed', unchecked: 'Unchecked' },
      built: 'Build passed too',
      prs: 'Merged agent PRs',
      prsSub: 'last 30 days',
      decide: 'Human decision points',
      decideSub: 'questions per 10 turns',
      interventions: 'Human interventions',
      interventionsSub: 'stops and rejections',
    },
    stages: {
      title: 'Plan, execute, verify and decide stages',
      plan: 'Plan', execute: 'Execute', verify: 'Verify', decide: 'Decide',
      planned: 'Planned', plannedNote: ['of change turns followed', 'a plan or an issue'], handoffs: 'Handed off', handoffsChecked: 'In passed tasks', changeTurns: 'Change turns',
      asks: 'Asks / 10 turns', interventions: 'Interventions',
      checks: (n) => `${n} checks`,
      mix: { test: 'Test', typeLint: 'Lint', build: 'Build', runtime: 'Run', review: 'Review' },
    },
    daily: { title: 'Change turns per day' },
  },
  ko: {
    sources: { codex: 'Codex', 'claude-code': 'Claude Code' },
    summary: {
      title: '에이전트 워크플로 요약',
      closed: '닫은 작업',
      outcomes: { passed: '모두 통과', knownFailures: '기존 실패 있음', failed: '실패', unchecked: '검사 안 함' },
      built: '빌드까지 통과',
      prs: '병합된 에이전트 PR',
      prsSub: '최근 30일',
      decide: '사람의 판단 지점',
      decideSub: '10턴당 질문',
      interventions: '사람의 개입',
      interventionsSub: '중단과 거부',
    },
    stages: {
      title: '계획·실행·검증·판단 단계',
      plan: '계획', execute: '실행', verify: '검증', decide: '판단',
      planned: '계획 수립', plannedNote: ['변경 턴 가운데 계획이나', '이슈를 먼저 본 비율'], handoffs: '맡긴 일', handoffsChecked: '통과한 작업의 것', changeTurns: '변경 턴',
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
  return { changed: OUTCOME_ORDER.reduce((sum, key) => sum + m.closedTasks[key], 0) };
}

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

const chip = (key, x, y) => `<rect class="out-${key}" x="${x}" y="${y - 8}" width="8" height="8" rx="1.5"/>`;
const outcomeItem = (m, s, key, x, y) => `${chip(key, x, y)}<text x="${x + 12}" y="${y}" font-size="11"><tspan opacity=".8">${escapeXml(s.outcomes[key])}</tspan><tspan font-weight="600" dx="4">${m.closedTasks[key]}</tspan></text>`;
const builtItem = (m, s, x, y) => `<text x="${x}" y="${y}" font-size="11"><tspan opacity=".8">${escapeXml(s.built)}</tspan><tspan font-weight="600" dx="4">${m.closedTasks.built}</tspan></text>`;

// Closed tasks, then the two results that split nearly all of them. Tasks are closed once their checks pass, so a
// "passed / closed" figure would always read as a perfect score; the known failures left behind are what can change.
function closedHead(m, s, columns) {
  const { changed } = closedCounts(m);
  const [first, second, third] = columns;
  const split = (key, x) => `${chip(key, x, 17)}<text x="${x + 12}" y="17" font-size="11" opacity=".8">${escapeXml(s.outcomes[key])}</text><text x="${x}" y="58" font-size="28" font-weight="650">${m.closedTasks[key]}</text>`;
  return `<text x="${first}" y="17" font-size="12" opacity=".68">${escapeXml(s.closed)}</text><text x="${first}" y="58" font-size="40" font-weight="650">${changed}</text>${split('passed', second)}${split('knownFailures', third)}`;
}

// A count that is not known, or a PR count with nothing to count, is left out and the rest share the room.
function kpiCells(m, s) {
  return [
    [s.prs, m.summary.mergedPrs ? String(m.summary.mergedPrs) : null, s.prsSub],
    [s.decide, per10(m.summary.decisionPoints), s.decideSub],
    [s.interventions, String(m.summary.interventions), s.interventionsSub],
  ].filter(([, value]) => value !== null);
}

function summarySvg(m, c) {
  const s = c.summary;
  const parts = [closedHead(m, s, [0, 128, 252]), outcomeBar(m, 74, 372)];
  parts.push(outcomeItem(m, s, 'failed', 0, 104), outcomeItem(m, s, 'unchecked', 128, 104), builtItem(m, s, 252, 104));
  const kpis = kpiCells(m, s);
  const step = 450 / kpis.length;
  kpis.forEach(([label, value, sub], index) => {
    const x = 404 + index * step;
    parts.push(`<line class="divider" x1="${x}" y1="6" x2="${x}" y2="106" opacity=".55"/>`);
    parts.push(`<text x="${x + 16}" y="17" font-size="12" opacity=".68">${escapeXml(label)}</text>`);
    parts.push(`<text x="${x + 16}" y="58" font-size="28" font-weight="650">${escapeXml(value)}</text>`);
    parts.push(`<text x="${x + 16}" y="80" font-size="10.5" opacity=".58">${escapeXml(sub)}</text>`);
  });
  return frame(W, 110, s.title, parts.join('\n'));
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
  const rowStep = mode === 'by-source' ? 42 : 32;
  const cell = (source, text, x, y) => (text === null ? '' : `${dot(source, x + 3.5, y - 5)}<text x="${x + 12}" y="${y}" font-size="13" font-weight="600">${escapeXml(text)}</text>`);
  const row = ({ label, all, codex, claude }, x, y) => (mode === 'by-source'
    ? `<text x="${x}" y="${y}" font-size="11" opacity=".68">${escapeXml(label)}</text>${cell('codex', codex, x, y + 20)}${cell('claude-code', claude, x + 84, y + 20)}`
    : `<text x="${x}" y="${y - 6}" font-size="11" opacity=".68">${escapeXml(label)}</text><text x="${x + 164}" y="${y - 6}" font-size="13" font-weight="600" text-anchor="end">${escapeXml(all)}</text>`);
  const rowsCard = ([title, list, note]) => [title, (x) => {
    const rows = list.map((item, index) => row(item, x, top + 52 + index * rowStep)).join('');
    const from = top + 52 + list.length * rowStep;
    return rows + (list.length ? note.map((line, index) => `<text x="${x}" y="${from + index * 15}" font-size="10.5" opacity=".58">${escapeXml(line)}</text>`).join('') : '');
  }];
  const [plan, execute, , decide] = stageRows(m, c, mode);
  const cards = [
    rowsCard(plan),
    rowsCard(execute),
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
    rowsCard(decide),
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
  const label = (source, value) => `<tspan font-weight="600">${c.sources[source]}</tspan><tspan class="muted"> ${value === null ? '' : `${value}%`}</tspan>`;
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

// Rows per stage: [title, rows, note lines]. A row without any value to show is dropped.
function stageRows(m, c, mode) {
  const t = c.stages;
  const s = m.summary;
  const src = m.bySource;
  const row = (label, key, format) => ({ label, all: format(s[key]), codex: format(src.codex[key]), claude: format(src['claude-code'][key]) });
  const shown = (rows) => rows.filter((item) => (mode === 'by-source' ? item.codex !== null || item.claude !== null : item.all !== null));
  return [
    [t.plan, shown([row(t.planned, 'planned', pct)]), t.plannedNote],
    [t.execute, shown([row(t.handoffs, 'handoffs', (value) => String(value.made)), row(t.handoffsChecked, 'handoffs', (value) => String(value.checked)), row(t.changeTurns, 'changeTurns', String)]), []],
    [t.verify, null, []],
    [t.decide, shown([row(t.asks, 'decisionPoints', per10), row(t.interventions, 'interventions', String)]), []],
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
  const parts = [closedHead(m, s, [0, 90, 166]), outcomeBar(m, 74, N)];
  parts.push(outcomeItem(m, s, 'failed', 0, 104), outcomeItem(m, s, 'unchecked', 132, 104), builtItem(m, s, 0, 126));
  let y = 128;
  const kpis = kpiCells(m, s);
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
  const rows = stageRows(m, c, mode);
  rows.forEach(([title, list, note], index) => {
    // Cards are only as tall as their rows; the check mix needs three legend lines.
    const cardH = list === null ? 122 : 44 + Math.max(1, list.length) * 26 + (list.length && note.length ? note.length * 15 + 4 : 0);
    parts.push(`<rect class="stage" x="0.5" y="${y + 0.5}" width="${N - 1}" height="${cardH}" rx="6"/>`);
    parts.push(`<text x="14" y="${y + 26}" font-size="14" font-weight="600">${escapeXml(title)}</text>`);
    if (list === null) {
      parts.push(`<text x="${N - 14}" y="${y + 26}" font-size="10.5" text-anchor="end" opacity=".62">${escapeXml(t.checks(m.verifyMix.n))}</text>`);
      parts.push(verifyMix(m, c, 14, y + 38, N - 28, 'mix-clip-narrow'));
    } else {
      list.forEach(({ label, all, codex, claude }, row) => {
        const ly = y + 54 + row * 26;
        parts.push(`<text x="14" y="${ly}" font-size="11" opacity=".68">${escapeXml(label)}</text>`);
        if (mode === 'by-source') {
          if (codex !== null) parts.push(`${dot('codex', 141.5, ly - 5)}<text x="150" y="${ly}" font-size="13" font-weight="600">${escapeXml(codex)}</text>`);
          if (claude !== null) parts.push(`${dot('claude-code', 199.5, ly - 5)}<text x="208" y="${ly}" font-size="13" font-weight="600">${escapeXml(claude)}</text>`);
        } else {
          parts.push(`<text x="${N - 14}" y="${ly}" font-size="13" font-weight="600" text-anchor="end">${escapeXml(all)}</text>`);
        }
      });
      if (list.length) note.forEach((line, row) => parts.push(`<text x="14" y="${y + 50 + list.length * 26 + row * 15}" font-size="10.5" opacity=".58">${escapeXml(line)}</text>`));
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
