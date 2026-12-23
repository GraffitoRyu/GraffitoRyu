import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays } from '../../scripts/profile-activity/contract.mjs';
import { FRAGMENTS, renderFragments } from '../../scripts/profile-activity/workflow-markdown.mjs';
import { buildPublicMetrics } from '../../scripts/profile-activity/workflow-public.mjs';
import { assertOnlyBlocksChanged, findBlocks, replaceBlocks } from '../../scripts/profile-activity/workflow-readme.mjs';
import { NARROW_COLUMN, renderSectionSvgs, SECTION_WIDTH, SECTIONS } from '../../scripts/profile-activity/workflow-render.mjs';

const window = { from: '2026-11-06', to: '2026-12-05' };

function aggregate(total, change, verified, asks = 2) {
  return {
    turns: { total, change, contextFirst: change, planned: 1, skillGuided: 1, delegated: 1, verifiedBeforeDone: verified },
    verify: { test: 3, typeLint: 2, build: 0, runtime: 1, review: 1 },
    decide: { asks, interventions: 1 },
    lines: { added: 1, removed: 0 },
    usage: { input: 1000, cacheRead: 900, output: 10 },
    sessions: 1,
    prs: [],
  };
}

function metrics({ coverage = 'complete', merged = 0, emptyDay = null } = {}) {
  const data = {};
  for (let index = 0; index < 30; index += 1) {
    const date = addDays(window.from, index);
    if (date !== emptyDay) data[date] = { codex: aggregate(4, 2, 1, 0), 'claude-code': aggregate(3, 2, 2) };
  }
  return buildPublicMetrics({ merged: data, window, coverage, outcomes: { total: merged, merged, closed: 0, open: 0, reverted: 0, medianLeadTimeHours: merged >= 3 ? 5 : null } });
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
      assert.match(svgs.summary, />75%</);
      assert.equal((svgs.daily.match(/class="bar-empty"/g) ?? []).length, 1);
      assert.equal(/class="src-codex"/.test(svgs.stages), mode === 'by-source');
    }
  }
  const en = renderSectionSvgs(metrics());
  assert.match(en.summary, />50%</);
  assert.match(en.summary, />100%</);
  assert.match(en.stages, />25%<.*>33%</);
  assert.match(en.stages, />420 checks</);
  assert.match(en.stages, />Skill-guided<\/text>/);
  assert.match(en.stages, /class="mix-review"/);
  assert.equal(/Agent workflow<\/text>|2026-11-06 —/.test(Object.values(en).join('')), false, 'heading and period are Markdown');
});

test('daily bars stack both platforms in solid segments and show the turn share', () => {
  const data = {};
  for (let index = 0; index < 30; index += 1) {
    const date = addDays(window.from, index);
    data[date] = index === 29
      ? { codex: aggregate(2, 1, 1, 0), 'claude-code': aggregate(6, 5, 2) }
      : index === 0 ? {} : { codex: aggregate(6, 4, 2, 0), 'claude-code': aggregate(2, 1, 1) };
  }
  const m = buildPublicMetrics({ merged: data, window, coverage: 'complete', outcomes: { total: 0, merged: 0, closed: 0, open: 0, reverted: 0, medianLeadTimeHours: null } });
  assert.deepEqual(m.days[29].bySource, { codex: { change: 1, verified: 1 }, 'claude-code': { change: 5, verified: 2 } });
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
  broken.days[1].bySource.codex.verified += 1;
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
    assert.match(narrow.summary, />75%</);
    assert.equal(/class="src-codex"/.test(narrow.stages), mode === 'by-source');
  }
  assert.throws(() => renderSectionSvgs(metrics(), { variant: 'tiny' }), /variant/);
});

test('fragments hold only plain text around the section images', () => {
  const fragments = renderFragments(metrics());
  assert.deepEqual(Object.keys(fragments), FRAGMENTS);
  assert.match(fragments.summary, new RegExp(`^<picture>\\n  <source media="\\(max-width: 1279px\\)" srcset="\\./assets/agent-workflow-summary-narrow\\.svg">\\n  <img src="\\./assets/agent-workflow-summary\\.svg" alt="[^"]+" width="${SECTION_WIDTH}">\\n</picture>`));
  assert.match(fragments.summary, /<sub>120 change turns · .* · 2026-11-06 — 2026-12-05<\/sub>/);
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
