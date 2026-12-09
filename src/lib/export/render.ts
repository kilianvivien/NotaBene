import katex from 'katex';
import type { DocNode, NoteDoc } from '@/lib/schema';
import { documentNoteReferences } from '@/lib/longForm/notes';

/**
 * KaTeX's default output writes the equation twice — once as visually hidden
 * MathML, once as positioned HTML — and relies on `katex.css` plus its bundled
 * web fonts to hide the first and lay out the second. An export is a single
 * self-contained file that can carry neither, so equations came out doubled.
 * MathML alone needs no stylesheet and no fonts, and every browser that opens
 * an export today renders it natively.
 */
const MATH_OUTPUT = 'mathml' as const;

export const EXPORT_STYLES = `
:root{color:#24221f;background:#fff;font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
body{max-width:760px;margin:0 auto;padding:48px 54px}h1,h2,h3,h4,h5,h6{line-height:1.2;margin:1.4em 0 .55em}
h1{font-size:2.1rem}h2{font-size:1.55rem}h3{font-size:1.25rem}p{margin:.65em 0}a{color:#2768ad}
blockquote,.callout,details,pre,table,figure{break-inside:avoid}blockquote{border-left:3px solid #bbb;margin:1em 0;padding:.2em 1em;color:#555}
.callout{border:1px solid #c8c4bd;border-left:4px solid #c17a47;border-radius:8px;padding:.8em 1em;margin:1em 0}
.callout-label{font-size:.75rem;font-weight:700;text-transform:uppercase;color:#725037}pre{background:#f3f1ed;border-radius:7px;padding:1em;overflow:auto}
code{font-family:"SFMono-Regular",Consolas,monospace;background:#f3f1ed;border-radius:4px;padding:.08em .3em}pre code{padding:0}
table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid #ccc;padding:.45em .6em;text-align:left}
img,svg{display:block;max-width:100%;height:auto;margin:1em auto}figcaption{text-align:center;color:#777;font-size:.85rem}
.note{break-after:page}.note:last-child{break-after:auto}.metadata{color:#777;font-size:.85rem}.toc a{text-decoration:none}
.note-ref{font-size:.72em;vertical-align:super}.note-ref a{text-decoration:none}.document-notes{border-top:1px solid #ccc;margin-top:2em;font-size:.88rem}.document-notes h2{font-size:1.1rem}.document-notes li{margin:.35em 0}.note-back{text-decoration:none}
@page{margin:18mm 16mm 20mm}@media print{body{max-width:none;padding:0}.note{break-after:page}}
`;

/** Link targets an exported note may keep: the web, mail, its own anchors,
 * and a PDF excerpt's `notabene-pdf:` citation, which the editor allows and a
 * browser cannot follow. Anything else — `javascript:`, `file:`, `data:` — is
 * dropped and the link text stays. */
function exportableHref(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  if (value.startsWith('#') || value.startsWith('notabene-pdf:')) return value;
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? value : null;
  } catch {
    return null;
  }
}

/**
 * An exported page never needs script. Said in the file itself, so a note
 * that smuggled markup past the renderer still cannot run in whichever
 * browser opens it — and that browser is holding every note in the export.
 */
const EXPORT_CSP =
  "script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

interface HtmlContext {
  assetUrls: ReadonlyMap<string, string>;
  notes: ReadonlyMap<DocNode, ReturnType<typeof documentNoteReferences>[number]>;
}

function inlineHtml(node: DocNode, context: HtmlContext): string {
  if (node.type === 'wikiLink') {
    return `<span class="wiki-link">${escapeHtml(node.attrs?.label || node.attrs?.title)}</span>`;
  }
  // Inert text, like every other live node an export has to flatten: the
  // reader of a PDF cannot tick a box, and a chip that looked interactive
  // would be a promise the document cannot keep.
  if (node.type === 'taskRef') {
    return `<span class="task-ref">☐ ${escapeHtml(node.attrs?.label)}</span>`;
  }
  if (node.type === 'footnote') {
    const reference = context.notes.get(node);
    if (!reference) return '';
    return `<sup class="note-ref ${reference.kind}" id="ref-${reference.id}"><a href="#${reference.id}" aria-label="${escapeHtml(reference.kind)} ${reference.number}">${reference.number}</a></sup>`;
  }
  if (node.type === 'math') {
    try {
      return katex.renderToString(String(node.attrs?.latex ?? ''), {
        output: MATH_OUTPUT,
        throwOnError: false,
      });
    } catch {
      return `<code>${escapeHtml(node.attrs?.latex)}</code>`;
    }
  }
  if (node.type === 'image') return blockHtml(node, context);
  if (node.type !== 'text') {
    return (node.content ?? []).map((child) => inlineHtml(child, context)).join('');
  }

  let value = escapeHtml(node.text);
  for (const mark of node.marks ?? []) {
    switch (mark.type) {
      case 'bold':
        value = `<strong>${value}</strong>`;
        break;
      case 'italic':
        value = `<em>${value}</em>`;
        break;
      case 'strike':
        value = `<s>${value}</s>`;
        break;
      case 'underline':
        value = `<u>${value}</u>`;
        break;
      case 'highlight':
        value = `<mark>${value}</mark>`;
        break;
      case 'code':
        value = `<code>${value}</code>`;
        break;
      case 'link': {
        // An imported vault or a model's Markdown can carry `javascript:`;
        // escaping keeps it inside the attribute but not from running when
        // the exported file is opened and the link clicked.
        const href = exportableHref(mark.attrs?.href);
        value = href ? `<a href="${escapeHtml(href)}">${value}</a>` : value;
        break;
      }
      default:
        break;
    }
  }
  return value;
}

function childrenHtml(node: DocNode, context: HtmlContext): string {
  return (node.content ?? []).map((child) => blockHtml(child, context)).join('');
}

function blockHtml(node: DocNode, context: HtmlContext): string {
  const inline = () =>
    (node.content ?? []).map((child) => inlineHtml(child, context)).join('');
  switch (node.type) {
    case 'paragraph':
      return `<p>${inline() || '<br>'}</p>`;
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level ?? 1)));
      return `<h${level}>${inline()}</h${level}>`;
    }
    case 'horizontalRule':
      return '<hr>';
    case 'blockquote':
      return `<blockquote>${childrenHtml(node, context)}</blockquote>`;
    case 'callout':
      return `<aside class="callout"><div class="callout-label">${escapeHtml(node.attrs?.kind ?? 'info')}</div>${childrenHtml(node, context)}</aside>`;
    case 'toggle':
      return `<details open><summary>${escapeHtml(node.attrs?.summary ?? 'Details')}</summary>${childrenHtml(node, context)}</details>`;
    case 'codeBlock':
      return `<pre><code class="language-${escapeHtml(node.attrs?.language)}">${escapeHtml((node.content ?? []).map((child) => child.text ?? '').join(''))}</code></pre>`;
    case 'mathBlock': {
      try {
        return katex.renderToString(String(node.attrs?.latex ?? ''), {
          output: MATH_OUTPUT,
          displayMode: true,
          throwOnError: false,
        });
      } catch {
        return `<pre>${escapeHtml(node.attrs?.latex)}</pre>`;
      }
    }
    case 'bulletList':
      return `<ul>${(node.content ?? []).map((item) => `<li>${childrenHtml(item, context)}</li>`).join('')}</ul>`;
    case 'orderedList':
      return `<ol start="${Number(node.attrs?.start ?? 1)}">${(node.content ?? []).map((item) => `<li>${childrenHtml(item, context)}</li>`).join('')}</ol>`;
    case 'taskList':
      return `<ul class="tasks">${(node.content ?? []).map((item) => `<li>${item.attrs?.checked ? '☑' : '☐'} ${childrenHtml(item, context)}</li>`).join('')}</ul>`;
    case 'listItem':
    case 'taskItem':
    case 'tableCell':
    case 'tableHeader':
      return childrenHtml(node, context);
    case 'table':
      return `<table>${(node.content ?? [])
        .map(
          (row) =>
            `<tr>${(row.content ?? [])
              .map((cell) => {
                const tag = cell.type === 'tableHeader' ? 'th' : 'td';
                return `<${tag}>${childrenHtml(cell, context)}</${tag}>`;
              })
              .join('')}</tr>`,
        )
        .join('')}</table>`;
    case 'image': {
      const id = String(node.attrs?.assetId ?? '');
      const source = context.assetUrls.get(id);
      if (!source) return `<p>[${escapeHtml(node.attrs?.caption ?? 'Image')}]</p>`;
      return `<figure><img src="${escapeHtml(source)}" alt="${escapeHtml(node.attrs?.alt ?? node.attrs?.caption)}"><figcaption>${escapeHtml(node.attrs?.caption)}</figcaption></figure>`;
    }
    case 'drawing':
    case 'mindMap': {
      const fallback = node.type === 'mindMap' ? 'Mind map' : 'Drawing';
      const svg = typeof node.attrs?.svg === 'string' ? node.attrs.svg : '';
      const title = escapeHtml(node.attrs?.title ?? fallback);
      // As an image, exactly as the editor draws it, never as inline markup:
      // the `svg` attribute can arrive from a `notabene-drawing` fence in any
      // imported Markdown, and inline SVG runs its scripts when the exported
      // file is opened. Inside `<img>` it is a picture and nothing more.
      return svg
        ? `<figure><img src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}" alt="${title}"><figcaption>${title}</figcaption></figure>`
        : `<p>[${title}]</p>`;
    }
    default:
      return childrenHtml(node, context);
  }
}

export function docToSemanticHtml(
  doc: NoteDoc,
  assetUrls: ReadonlyMap<string, string> = new Map(),
  options: { language?: string; idPrefix?: string } = {},
): string {
  const references = documentNoteReferences(doc).map((reference) => ({
    ...reference,
    id: `${options.idPrefix ?? ''}${reference.id}`,
  }));
  const context: HtmlContext = {
    assetUrls,
    notes: new Map(references.map((reference) => [reference.node, reference])),
  };
  const body = doc.content.map((node) => blockHtml(node, context)).join('');
  const noteSection = (kind: 'footnote' | 'endnote', title: string) => {
    const notes = references.filter((reference) => reference.kind === kind);
    if (!notes.length) return '';
    const back = options.language?.startsWith('fr')
      ? 'Retour à l’appel'
      : 'Back to reference';
    return `<section class="document-notes ${kind}s"><h2>${title}</h2><ol>${notes.map((reference) => `<li id="${reference.id}" value="${reference.number}">${escapeHtml(reference.note)} <a class="note-back" href="#ref-${reference.id}" aria-label="${back}">↩</a></li>`).join('')}</ol></section>`;
  };
  const french = options.language?.startsWith('fr');
  return `${body}${noteSection('footnote', french ? 'Notes de bas de page' : 'Footnotes')}${noteSection('endnote', french ? 'Notes de fin' : 'Endnotes')}`;
}

export function completeHtmlDocument(
  title: string,
  body: string,
  options: { toc?: string; language?: string } = {},
): string {
  return `<!doctype html><html lang="${escapeHtml(options.language ?? 'en')}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>${EXPORT_STYLES}</style></head><body>${options.toc ?? ''}${body}</body></html>`;
}

/**
 * KaTeX's markup for every expression in `docs`, inline and display, keyed by
 * its LaTeX — what the native HTML export needs from the webview, because
 * KaTeX has no Rust counterpart. An expression KaTeX throws on is left out,
 * and the export falls back to its source as it did here.
 */
export function renderMathMarkup(docs: readonly NoteDoc[]): {
  inline: Record<string, string>;
  display: Record<string, string>;
} {
  const inline: Record<string, string> = {};
  const display: Record<string, string> = {};
  const walk = (node: DocNode) => {
    const isDisplay = node.type === 'mathBlock';
    if (isDisplay || node.type === 'math') {
      const latex = String(node.attrs?.latex ?? '');
      const into = isDisplay ? display : inline;
      if (!(latex in into)) {
        try {
          into[latex] = katex.renderToString(latex, {
            output: MATH_OUTPUT,
            displayMode: isDisplay,
            throwOnError: false,
          });
        } catch {
          // Left out: the export writes the source instead.
        }
      }
    }
    for (const child of node.content ?? []) walk(child);
  };
  for (const doc of docs) for (const node of doc.content) walk(node);
  return { inline, display };
}

export function htmlText(value: unknown): string {
  return escapeHtml(value);
}
