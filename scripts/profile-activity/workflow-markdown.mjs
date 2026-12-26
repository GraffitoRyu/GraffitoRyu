// Markdown fragments for the README agent workflow section. The graphics stay in section SVGs
// (workflow-render.mjs); only plain text — period caption, chart heading, footnotes — is Markdown.
// Each fragment is an independent block the README places between its own markers.
import { closedCounts, SECTION_WIDTH } from './workflow-render.mjs';
import { parsePublicWorkflow } from './workflow-public.mjs';

export const FRAGMENTS = ['summary', 'stages', 'daily', 'notes'];

function compact(value) {
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return String(value);
}

const COPY = {
  en: {
    summaryAlt: (m, t) => `${t.checked} of ${t.changed} closed tasks passed their checks: ${m.closedTasks.passed} all passed, ${m.closedTasks.knownFailures} with known failures, ${m.closedTasks.failed} failed, ${m.closedTasks.unchecked} unchecked`,
    caption: (m, t) => `<sub>${t.changed} closed tasks · issues marked done, judged by the checks after their last code change · known failures were there before the change · work without an issue is not counted${m.closedTasks.noProductChange > 0 ? ` · ${m.closedTasks.noProductChange} without a product change left out` : ''} · ${m.window.from} — ${m.window.to}${m.coverage === 'partial' ? ' · partial data' : ''}</sub>`,
    stagesAlt: 'Plan, execute, verify and decide stage metrics',
    dailyHeading: '**Change turns per day**',
    dailyCaption: '<sub>Last 30 days. Each bar stacks Codex (bottom) and Claude Code (top). Share above: all turns per platform.</sub>',
    dailyAlt: 'Change turns per day for 30 days, stacked by platform',
    notes: (m, tokens) => `<sub>Rates appear at n ≥ 20 · Tokens ${tokens}${m.summary.tokensPerMergedPr === null ? '' : ` · ${compact(m.summary.tokensPerMergedPr)} per merged PR`} · rules v${m.rulesVersion} · [How it is measured](./docs/agent-workflow-metrics-design.md)</sub>`,
    tokenSource: { 'local-log': 'local logs', 'account-api': 'account API' },
  },
  ko: {
    summaryAlt: (m, t) => `닫은 작업 ${t.changed}건 중 ${t.checked}건이 검사 통과: 모두 통과 ${m.closedTasks.passed}, 기존 실패 있음 ${m.closedTasks.knownFailures}, 실패 ${m.closedTasks.failed}, 검사 안 함 ${m.closedTasks.unchecked}`,
    caption: (m, t) => `<sub>닫은 작업 ${t.changed}건 · 완료로 옮긴 이슈를 마지막 코드 변경 뒤의 검사로 판정 · 기존 실패는 변경 전부터 있던 것 · 이슈 없이 한 작업은 세지 않음${m.closedTasks.noProductChange > 0 ? ` · 제품 변경이 없는 ${m.closedTasks.noProductChange}건 제외` : ''} · ${m.window.from} — ${m.window.to}${m.coverage === 'partial' ? ' · 일부 데이터' : ''}</sub>`,
    stagesAlt: '계획·실행·검증·판단 단계 지표',
    dailyHeading: '**일별 변경 턴**',
    dailyCaption: '<sub>최근 30일. 막대는 Codex(아래)와 Claude Code(위)를 쌓은 것. 위 비중: 플랫폼별 전체 턴.</sub>',
    dailyAlt: '30일 일별 변경 턴, 플랫폼별로 쌓음',
    notes: (m, tokens) => `<sub>비율은 n ≥ 20일 때 표시 · 토큰 ${tokens}${m.summary.tokensPerMergedPr === null ? '' : ` · 병합 PR당 ${compact(m.summary.tokensPerMergedPr)}`} · 판정 규칙 v${m.rulesVersion} · [측정 방법](./docs/agent-workflow-metrics-design.md)</sub>`,
    tokenSource: { 'local-log': '로컬 로그', 'account-api': '계정 API' },
  },
};

export const ASSET_NAMES = { summary: 'agent-workflow-summary.svg', stages: 'agent-workflow-stages.svg', daily: 'agent-workflow-daily.svg' };
export const NARROW_ASSET_NAMES = { summary: 'agent-workflow-summary-narrow.svg', stages: 'agent-workflow-stages-narrow.svg', daily: 'agent-workflow-daily-narrow.svg' };
// Same breakpoint as the existing ai-assisted-development <picture> in the profile README.
export const NARROW_MEDIA = '(max-width: 1279px)';

export function renderFragments(input, { locale = 'en', assetDir = './assets' } = {}) {
  if (!COPY[locale]) throw new Error('unsupported locale');
  if (!/^\.{1,2}(\/[\w.-]+)*$/.test(assetDir)) throw new Error('invalid assetDir');
  const m = parsePublicWorkflow(input);
  const c = COPY[locale];
  const closed = closedCounts(m);
  const img = (section, alt) => `<picture>\n  <source media="${NARROW_MEDIA}" srcset="${assetDir}/${NARROW_ASSET_NAMES[section]}">\n  <img src="${assetDir}/${ASSET_NAMES[section]}" alt="${alt}" width="${SECTION_WIDTH}">\n</picture>`;
  const tokens = [['codex', 'Codex'], ['claude-code', 'Claude Code']]
    .map(([source, label]) => {
      const usage = m.bySource[source].usage;
      return `${label} ${compact(usage.total)} (${c.tokenSource[usage.source]}${usage.cacheReuse === null ? '' : `, cache ${Math.round(usage.cacheReuse * 100)}%`})`;
    })
    .join(' · ');
  return {
    summary: `${img('summary', c.summaryAlt(m, closed))}\n\n${c.caption(m, closed)}`,
    stages: img('stages', c.stagesAlt),
    daily: `${c.dailyHeading}\n\n${img('daily', c.dailyAlt)}\n\n${c.dailyCaption}`,
    notes: c.notes(m, tokens),
  };
}
