import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../scripts/profile-activity/contract.mjs';
import { FRAGMENTS, renderFragments } from '../../scripts/profile-activity/workflow-markdown.mjs';
import { buildPublicMetrics } from '../../scripts/profile-activity/workflow-public.mjs';
import { assertOnlyBlocksChanged, findBlocks, replaceBlocks } from '../../scripts/profile-activity/workflow-readme.mjs';
import { NARROW_COLUMN, renderSectionSvgs, SECTION_WIDTH, SECTIONS } from '../../scripts/profile-activity/workflow-render.mjs';

const window = { from: '2026-11-06', to: '2026-12-05' };

const CLOSED = { passed: 20, knownFailures: 9, failed: 1, unchecked: 0, noProductChange: 2, built: 4 };

function aggregate(total, change, asks = 2) {
  return {
    turns: { total, change, contextFirst: change, planned: 1, skillGuided: 1 },
    handoffs: { made: 2, checked: 1 },
    verify: { test: 3, typeLint: 2, build: 0, runtime: 1, review: 1 },
    decide: { asks, interventions: 1 },
    lines: { added: 1, removed: 0 },
    usage: { input: 1000, cacheRead: 900, output: 10 },
    sessions: 1,
  };
}

function metrics({ coverage = 'complete', merged = 12, emptyDay = null, closed = CLOSED } = {}) {
  const data = {};
  for (let index = 0; index < 30; index += 1) {
    const date = addDays(window.from, index);
    if (date !== emptyDay) data[date] = { codex: aggregate(4, 2, 0), 'claude-code': aggregate(3, 2) };
  }
  return buildPublicMetrics({ merged: data, closed, window, coverage, mergedPrs: merged });
}

test('section SVGs keep graphics and their labels, no external references, theme aware', () => {
  for (const locale of ['en', 'ko']) {
    for (const mode of ['by-source', 'combined']) {
      const svgs = renderSectionSvgs(metrics({ emptyDay: '2026-11-10' }), { locale, mode });
      assert.deepEqual(Object.keys(svgs), SECTIONS);
      for (const svg of Object.values(svgs)) {
        assert.match(svg, new RegExp(`^<svg xmlns="http://www\\.w3\\.org/2000/svg" width="${SECTION_WIDTH}"`));
        assert.equal(/<script|href=|https?:\/\/(?!www\.w3\.org)/.test(svg), false);
        assert.match(svg, /prefers-color-scheme:dark/);
      }
      assert.equal((svgs.daily.match(/class="bar-empty"/g) ?? []).length, 1);
      assert.equal(/class="src-codex"/.test(svgs.stages), mode === 'by-source');
    }
  }
  const en = renderSectionSvgs(metrics());
  assert.match(en.stages, />Handed off<\/text>.*>60<.*>60</);
  assert.match(en.stages, />In passed tasks<\/text>.*>30<.*>30</);
  assert.match(en.stages, />420 checks</);
  assert.match(en.stages, />Planned<\/text>.*>50%<.*>50%</);
  assert.equal(/Context first|Skill-guided/.test(en.stages), false, 'signals that are always high are not shown');
  assert.match(en.stages, /class="mix-review"/);
  assert.equal(/Agent workflow<\/text>|2026-11-06 —/.test(Object.values(en).join('')), false, 'heading and period are Markdown');
});

test('daily bars stack both platforms in solid segments and show the turn share', () => {
  const data = {};
  for (let index = 0; index < 30; index += 1) {
    const date = addDays(window.from, index);
    data[date] = index === 29
      ? { codex: aggregate(2, 1, 0), 'claude-code': aggregate(6, 5) }
      : index === 0 ? {} : { codex: aggregate(6, 4, 0), 'claude-code': aggregate(2, 1) };
  }
  const m = buildPublicMetrics({ merged: data, closed: CLOSED, window, coverage: 'complete', mergedPrs: null });
  assert.deepEqual(m.days[29].bySource, { codex: { change: 1 }, 'claude-code': { change: 5 } });
  for (const variant of ['wide', 'narrow']) {
    const { daily } = renderSectionSvgs(m, { variant });
    const bars = [...daily.matchAll(/<g><title>(\d{4}-\d{2}-\d{2})[^<]*<\/title><clipPath[^>]*><rect[^>]*height="(\d+)"[^>]*\/><\/clipPath><g clip-path="url\(#[^)]+\)">([\s\S]*?)<\/g><\/g>/g)];
    assert.equal(bars.length, 29, 'one stacked bar per active day');
    assert.equal((daily.match(/class="bar-empty"/g) ?? []).length, 1);
    for (const [, , total, inner] of bars) {
      assert.match(inner, /class="src-codex"/);
      assert.match(inner, /class="src-claude-code"/);
      const heights = [...inner.matchAll(/class="src-[a-z-]+"[^>]*height="(\d+)"/g)].reduce((sum, match) => sum + Number(match[1]), 0);
      assert.equal(heights, Number(total), 'segments fill the bar exactly');
      assert.equal(/fill-opacity|verified/.test(inner), false, 'no unverified tint');
    }
    const last = bars.at(-1)[3];
    const codexRest = Number(last.match(/class="src-codex"[^>]*height="(\d+)"/)[1]);
    const claudeRest = Number(last.match(/class="src-claude-code"[^>]*height="(\d+)"/)[1]);
    assert.ok(claudeRest > codexRest, 'claude segment is taller on the last day');
    // share by all turns: codex 28*6+2 = 170, claude 28*2+6 = 62
    assert.match(daily, />Codex<\/tspan><tspan class="muted"> 73%</);
    assert.match(daily, />Claude Code<\/tspan><tspan class="muted"> 27%</);
  }
  const broken = structuredClone(m);
  broken.days[1].bySource.codex.change += 1;
  assert.throws(() => renderSectionSvgs(broken), /bySource mismatch/);
});

test('narrow variants keep real text size and centre a fixed column', () => {
  for (const mode of ['by-source', 'combined']) {
    const narrow = renderSectionSvgs(metrics(), { variant: 'narrow', mode });
    assert.deepEqual(Object.keys(narrow), SECTIONS);
    for (const svg of Object.values(narrow)) {
      assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="100%" height="\d+"/);
      assert.equal(/viewBox/.test(svg), false, 'no viewBox, so text does not shrink');
      assert.match(svg, new RegExp(`<svg x="50%" overflow="visible"><g transform="translate\\(${-NARROW_COLUMN / 2} 0\\)">`));
      assert.equal(/<script|href=|https?:\/\/(?!www\.w3\.org)/.test(svg), false);
    }
    assert.equal(/class="src-codex"/.test(narrow.stages), mode === 'by-source');
  }
  assert.throws(() => renderSectionSvgs(metrics(), { variant: 'tiny' }), /variant/);
});

test('fragments hold only plain text around the section images', () => {
  const fragments = renderFragments(metrics());
  assert.deepEqual(Object.keys(fragments), FRAGMENTS);
  assert.match(fragments.summary, new RegExp(`^<picture>\\n  <source media="\\(max-width: 1279px\\)" srcset="\\./assets/agent-workflow-summary-narrow\\.svg">\\n  <img src="\\./assets/agent-workflow-summary\\.svg" alt="[^"]+" width="${SECTION_WIDTH}">\\n</picture>`));
  assert.match(fragments.summary, /alt="30 closed tasks: 20 with every check passed, 9 with known failures, 1 failed, 0 unchecked"[\s\S]*<sub>30 closed tasks · .* · 2026-11-06 — 2026-12-05<\/sub>/);
  assert.match(fragments.stages, /srcset="\.\/assets\/agent-workflow-stages-narrow\.svg"[\s\S]*<img src="\.\/assets\/agent-workflow-stages\.svg"/);
  assert.match(fragments.daily, /^\*\*Change turns per day\*\*\n\n<picture>[\s\S]*<img src="\.\/assets\/agent-workflow-daily\.svg"[\s\S]*<\/picture>\n\n<sub>Last 30 days\. Each bar stacks/);
  assert.match(fragments.notes, /Codex 30\.3K \(local logs, cache 90%\)/);
  const ko = renderFragments(metrics({ coverage: 'partial' }), { locale: 'ko' });
  assert.match(ko.summary, /일부 데이터/);
  assert.match(ko.notes, /\[측정 방법\]\(\.\/docs\/agent-workflow-metrics-design\.md\)/);
  assert.throws(() => renderFragments(metrics(), { assetDir: 'https://evil.example' }), /assetDir/);
});

const README = `# Me

Intro stays.

<!-- agent-workflow:summary:start -->
old
<!-- agent-workflow:summary:end -->

Hand-written text between blocks.

<!-- agent-workflow:stages:start -->
<!-- agent-workflow:stages:end -->
`;

test('replaceBlocks fills only the blocks the README contains, in its own order', () => {
  const { text, blocks } = replaceBlocks(README, { summary: 'NEW HEAD', stages: '| a |', daily: 'unused' });
  assert.deepEqual(blocks, ['summary', 'stages']);
  assert.match(text, /<!-- agent-workflow:summary:start -->\nNEW HEAD\n<!-- agent-workflow:summary:end -->/);
  assert.match(text, /Hand-written text between blocks\./);
  assertOnlyBlocksChanged(README, text);
  assert.equal(replaceBlocks(text, { summary: 'NEW HEAD', stages: '| a |' }).text, text, 'idempotent');
});

test('marker problems and outside edits are rejected', () => {
  assert.throws(() => findBlocks('<!-- agent-workflow:summary:start -->'), /unbalanced/);
  assert.throws(() => findBlocks('<!-- agent-workflow:bogus:start --><!-- agent-workflow:bogus:end -->'), /unknown/);
  assert.throws(() => findBlocks('<!-- agent-workflow:notes:start --><!-- agent-workflow:notes:end --><!-- agent-workflow:notes:start --><!-- agent-workflow:notes:end -->'), /duplicate/);
  assert.throws(() => replaceBlocks(README, { summary: 'x' }), /missing fragment/);
  assert.throws(() => assertOnlyBlocksChanged(README, README.replace('Intro stays.', 'Intro changed.')), /outside/);
});

test('a check kind with a share above zero and below one percent reads <1%, not 0%', () => {
  const m = metrics();
  m.verifyMix = { ...m.verifyMix, build: 0.002, runtime: 0 };
  for (const variant of ['wide', 'narrow']) {
    const { stages } = renderSectionSvgs(m, { variant });
    assert.match(stages, />Build &lt;1%</);
    assert.match(stages, />Run 0%</);
  }
});

test('the summary leads with closed tasks split by outcome, zero included, and never as a perfect score', () => {
  for (const variant of ['wide', 'narrow']) {
    const { summary } = renderSectionSvgs(metrics(), { variant });
    for (const [label, value] of [['Closed tasks', 30], ['All passed', 20], ['Known failures', 9], ['Failed', 1], ['Unchecked', 0], ['Build passed too', 4], ['Merged agent PRs', 12]]) {
      assert.match(summary, new RegExp(`>${label}<[\\s\\S]*?>${value}<`), `${variant} ${label}`);
    }
    assert.equal(/ \/ 30/.test(summary), false);
    const widths = [...summary.matchAll(/class="out-[a-zA-Z]+" x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="8" rx="2"/g)].map((match) => Number(match[1]));
    assert.equal(widths.length, 3, 'no segment for an outcome with no task');
    assert.match(renderSectionSvgs(metrics(), { variant, locale: 'ko' }).summary, />닫은 작업</);
  }
});

test('a value that cannot be filled takes its cell away instead of leaving a dash', () => {
  for (const variant of ['wide', 'narrow']) {
    for (const merged of [null, 0]) {
      const { summary } = renderSectionSvgs(metrics({ merged }), { variant });
      assert.equal(/Merged agent PRs|—/.test(summary), false);
      assert.match(summary, />Human decision points</);
    }
    const m = metrics();
    m.bySource.codex.planned = { rate: null, n: 5 };
    const one = renderSectionSvgs(m, { variant }).stages;
    assert.match(one, />Planned</);
    assert.equal(/—/.test(one), false, 'a tool below the minimum sample is left out of the row');
    m.bySource['claude-code'].planned = { rate: null, n: 5 };
    const none = renderSectionSvgs(m, { variant }).stages;
    assert.equal(/>Planned<|—/.test(none), false);
  }
});

test('the summary has no closed tasks to show without a division or an empty bar segment', () => {
  const none = Object.fromEntries(Object.keys(CLOSED).map((key) => [key, 0]));
  for (const variant of ['wide', 'narrow']) {
    const { summary } = renderSectionSvgs(metrics({ closed: none }), { variant });
    assert.equal(/NaN|Infinity/.test(summary), false);
    assert.match(summary, />Closed tasks<[\s\S]*?>0</);
  }
});

test('the caption says what is counted and what is left out', () => {
  const en = renderFragments(metrics()).summary;
  assert.match(en, /work without an issue is not counted/);
  assert.match(en, /2 without a product change left out/);
  assert.equal(/left out/.test(renderFragments(metrics({ closed: { ...CLOSED, noProductChange: 0 } })).summary), false);
  assert.match(renderFragments(metrics(), { locale: 'ko' }).summary, /이슈 없이 한 작업은 세지 않음/);
});
