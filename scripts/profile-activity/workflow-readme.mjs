// Replaces only the content between agent workflow markers in a Markdown file.
//   <!-- agent-workflow:stages:start --> ... <!-- agent-workflow:stages:end -->
// The README decides which fragments appear and in what order; every byte outside the markers is preserved.
import { FRAGMENTS } from './workflow-markdown.mjs';

const MARKER = /<!-- agent-workflow:([a-z]+):(start|end) -->/g;

export function findBlocks(text) {
  const blocks = [];
  let open = null;
  for (const match of text.matchAll(MARKER)) {
    const [, name, kind] = match;
    if (!FRAGMENTS.includes(name)) throw new Error('unknown agent-workflow marker');
    if (kind === 'start') {
      if (open) throw new Error('nested agent-workflow markers');
      open = { name, contentStart: match.index + match[0].length };
    } else {
      if (!open || open.name !== name) throw new Error('unbalanced agent-workflow markers');
      blocks.push({ name, contentStart: open.contentStart, contentEnd: match.index });
      open = null;
    }
  }
  if (open) throw new Error('unbalanced agent-workflow markers');
  const names = blocks.map((block) => block.name);
  if (new Set(names).size !== names.length) throw new Error('duplicate agent-workflow block');
  return blocks;
}

export function replaceBlocks(text, fragments) {
  const blocks = findBlocks(text);
  let out = '';
  let cursor = 0;
  for (const block of blocks) {
    if (typeof fragments[block.name] !== 'string') throw new Error('missing fragment');
    out += `${text.slice(cursor, block.contentStart)}\n${fragments[block.name]}\n`;
    cursor = block.contentEnd;
  }
  out += text.slice(cursor);
  return { text: out, blocks: blocks.map((block) => block.name) };
}

// Proves a change touched nothing outside the markers: both sides must be identical once block contents are removed.
export function outsideBlocks(text) {
  let out = '';
  let cursor = 0;
  for (const block of findBlocks(text)) {
    out += text.slice(cursor, block.contentStart);
    cursor = block.contentEnd;
  }
  return out + text.slice(cursor);
}

export function assertOnlyBlocksChanged(before, after) {
  if (outsideBlocks(before) !== outsideBlocks(after)) throw new Error('change outside agent-workflow blocks');
}
