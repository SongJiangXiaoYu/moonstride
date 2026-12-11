/** Renders the platform-agnostic markdown-lite block AST as React elements. */
import { Fragment, createElement, type ReactNode } from 'react';
import { parseMarkdown, type Block, type InlineNode } from '@moonstride/shared';

function renderInline(nodes: InlineNode[], keyPrefix: string): ReactNode[] {
  return nodes.map((n, i) => {
    const key = `${keyPrefix}-${i}`;
    switch (n.type) {
      case 'text':
        return <Fragment key={key}>{n.value}</Fragment>;
      case 'strong':
        return <strong key={key}>{renderInline(n.children, key)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(n.children, key)}</em>;
      case 'inline_code':
        return (
          <code key={key} className="md-inline-code">
            {n.value}
          </code>
        );
      default:
        return null;
    }
  });
}

function BlockView({ block }: { block: Block }) {
  switch (block.type) {
    case 'heading':
      return createElement(
        `h${Math.min(6, Math.max(1, block.depth))}`,
        { className: `md-heading md-h${block.depth}` },
        renderInline(block.children, 'h'),
      );
    case 'paragraph':
      return <p className="md-paragraph">{renderInline(block.children, 'p')}</p>;
    case 'code_block':
      return (
        <div className="md-code-wrap">
          {block.lang ? <div className="md-code-lang">{block.lang}</div> : null}
          <pre className="md-code">
            <code>{block.code}</code>
          </pre>
        </div>
      );
    case 'list': {
      const items = block.items.map((it, i) => <li key={i}>{renderInline(it, `li${i}`)}</li>);
      return block.ordered ? <ol className="md-list">{items}</ol> : <ul className="md-list">{items}</ul>;
    }
    default:
      return null;
  }
}

export function MarkdownBlocks({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  return (
    <>
      {blocks.map((b, i) => (
        <div key={i} className="md-block">
          <BlockView block={b} />
        </div>
      ))}
    </>
  );
}
