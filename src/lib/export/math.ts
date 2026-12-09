import katex from 'katex';
import type { DocNode, NoteDoc } from '@/lib/schema';

export interface MathExpressions {
  inline: string[];
  display: string[];
}

export function collectMathExpressions(docs: readonly NoteDoc[]): MathExpressions {
  const inline = new Set<string>();
  const display = new Set<string>();
  const walk = (node: DocNode) => {
    if (node.type === 'math') inline.add(String(node.attrs?.latex ?? ''));
    if (node.type === 'mathBlock') display.add(String(node.attrs?.latex ?? ''));
    for (const child of node.content ?? []) walk(child);
  };
  for (const doc of docs) for (const node of doc.content) walk(node);
  return { inline: [...inline], display: [...display] };
}

/** MathML keeps exports self-contained. KaTeX's HTML output needs its
 * stylesheet and fonts. The Rust renderer falls back to the source if KaTeX
 * can't produce markup for it. */
export function renderMathMarkup(expressions: MathExpressions) {
  function render(values: string[], displayMode: boolean): Record<string, string> {
    const markup: Record<string, string> = Object.create(null);
    for (const latex of values) {
      try {
        markup[latex] = katex.renderToString(latex, {
          output: 'mathml',
          displayMode,
          throwOnError: false,
        });
      } catch {
        // The export writes the source instead.
      }
    }
    return markup;
  }
  return {
    inline: render(expressions.inline, false),
    display: render(expressions.display, true),
  };
}
