/**
 * markdown-lite: platform-agnostic markdown → structured block AST.
 * desktop renders blocks to React, mobile to RN components. Only the subset
 * needed by chat output is supported: headings, paragraphs, bold, emphasis,
 * inline code, fenced code blocks and (un)ordered lists.
 */

export type InlineNode =
  | { type: 'text'; value: string }
  | { type: 'strong'; children: InlineNode[] }
  | { type: 'em'; children: InlineNode[] }
  | { type: 'inline_code'; value: string };

export type Block =
  | { type: 'heading'; depth: number; children: InlineNode[] }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'code_block'; lang: string | null; code: string }
  | { type: 'list'; ordered: boolean; items: InlineNode[][] };

/* ---------------- inline parsing ---------------- */

export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let plain = '';
  const flush = () => {
    if (plain) {
      nodes.push({ type: 'text', value: plain });
      plain = '';
    }
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    // inline code — highest precedence, no nesting inside
    if (ch === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        nodes.push({ type: 'inline_code', value: text.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    // strong **…**
    if (text.startsWith('**', i)) {
      const end = text.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        nodes.push({ type: 'strong', children: parseInline(text.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    // emphasis *…*
    if (ch === '*' && text[i + 1] !== '*') {
      const end = text.indexOf('*', i + 1);
      if (end > i + 1) {
        flush();
        nodes.push({ type: 'em', children: parseInline(text.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  flush();
  return nodes.length ? nodes : [{ type: 'text', value: '' }];
}

/* ---------------- block parsing ---------------- */

const RE_HEADING = /^(#{1,6})\s+(.*)$/;
const RE_FENCE_OPEN = /^(?:```+|~~~+)\s*([A-Za-z0-9_+-]*)\s*$/;
const RE_FENCE_CLOSE = /^(?:```+|~~~+)\s*$/;
const RE_LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: Block[] = [];
  let para: string[] = [];

  const flushPara = () => {
    if (para.length > 0) {
      blocks.push({ type: 'paragraph', children: parseInline(para.join(' ').trim()) });
      para = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // fenced code block
    const fence = RE_FENCE_OPEN.exec(line);
    if (fence && line.trim().length > 0) {
      flushPara();
      const lang = fence[1] ? fence[1] : null;
      const code: string[] = [];
      i++;
      while (i < lines.length && !RE_FENCE_CLOSE.test(lines[i])) {
        code.push(lines[i]);
        i++;
      }
      i++; // skip closing fence (or EOF)
      blocks.push({ type: 'code_block', lang, code: code.join('\n') });
      continue;
    }

    // heading
    const heading = RE_HEADING.exec(line);
    if (heading) {
      flushPara();
      blocks.push({
        type: 'heading',
        depth: heading[1].length,
        children: parseInline(heading[2].trim()),
      });
      i++;
      continue;
    }

    // list block (consecutive items; continuation lines indented under an item)
    const item = RE_LIST_ITEM.exec(line);
    if (item) {
      flushPara();
      const ordered = /\d/.test(item[2]);
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const m = RE_LIST_ITEM.exec(lines[i]);
        if (!m) {
          // indented continuation of the previous item
          if (items.length > 0 && /^\s+\S/.test(lines[i]) && lines[i].trim() !== '') {
            const last = items[items.length - 1] as InlineNode[];
            const tail = last[last.length - 1];
            const extra = lines[i].trim();
            if (tail && tail.type === 'text') tail.value += ' ' + extra;
            else last.push({ type: 'text', value: extra });
            i++;
            continue;
          }
          break;
        }
        items.push(parseInline(m[3].trim()));
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // blank line → paragraph break
    if (line.trim() === '') {
      flushPara();
      i++;
      continue;
    }

    para.push(line.trim());
    i++;
  }
  flushPara();
  return blocks;
}

/** Convenience: plain text of an inline node tree (for previews/tooltips). */
export function inlineToText(nodes: InlineNode[]): string {
  return nodes
    .map((n) => (n.type === 'strong' || n.type === 'em' ? inlineToText(n.children) : n.value))
    .join('');
}
