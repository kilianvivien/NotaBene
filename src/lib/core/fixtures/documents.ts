/**
 * Documents for the core's contract and parity tests: every one goes through
 * Zod and through Rust, and the two must agree.
 *
 * Real documents first — the editor's own Markdown reader over a page that
 * uses its whole vocabulary, the agent corpus's library, the wire fixture —
 * then the hand-written shapes the plan names (anchors, mind maps, drawings,
 * a wiki link's label) and the malformed ones a backup or an MCP client could
 * send.
 */
import { markdownToDoc } from '@/editor/markdown';
import { agentEvaluationLibrary } from '@/lib/ai/fixtures/agentEvaluation';
import wireNote from '@/lib/schema/fixtures/wire-note.json';

export const RICH_MARKDOWN = `# Thermodynamique — cours 4

Le **cycle de Carnot** est *réversible*: $\\eta = 1 - T_c/T_h$, voir [[Entropie|note_entropy]] et [[Week 4]].

> [!warning] Attention
> Le rendement réel est toujours inférieur.

- Compression **isotherme**
  - sous-étape avec \`code\`
- Détente ==adiabatique==
  1. un
  2. deux

- [ ] Relire le chapitre
- [x] Faire l'exercice [task:task_1|Problem set 3]

| Étape | Q | W |
| --- | --- | --- |
| 1→2 | Q_h | W_1 |

$$
\\oint \\frac{\\delta Q}{T} \\le 0
$$

\`\`\`python
print("Σ ΟΔΟΣ")
\`\`\`

Claim[^fn-1] and coda[^en-1].

[^fn-1]: Source note
[^en-1]: Closing note

---

Fin 😀 — émojis, l'élision et laissez-faire.
`;

const paragraph = (text: string, attrs?: Record<string, unknown>) => ({
  type: 'paragraph',
  ...(attrs ? { attrs } : {}),
  content: [{ type: 'text', text }],
});

/** Hand-written documents with the attributes the core reads. */
export const SHAPED_DOCUMENTS: unknown[] = [
  {
    type: 'doc',
    attrs: { wordTarget: 5000 },
    content: [
      paragraph('Typed during the lecture.', {
        audioAnchor: { recordingId: 'rec_01', offsetMs: 125_000 },
        slideAnchor: { attachmentId: 'deck_1', page: 14 },
      }),
      { type: 'heading', attrs: { level: 2, audioAnchor: 'rec_01@9000' } },
      {
        type: 'paragraph',
        content: [
          {
            type: 'wikiLink',
            attrs: { noteId: 'n_week4', title: 'Week 4', label: 'damping' },
          },
          { type: 'text', text: ' and ', marks: [{ type: 'bold', attrs: {} }] },
          {
            type: 'text',
            text: 'a link',
            marks: [
              { type: 'link', attrs: { href: 'https://example.com', target: null } },
            ],
          },
        ],
      },
      {
        type: 'mindMap',
        attrs: {
          title: 'Carnot',
          data: {
            root: 'a',
            nodes: [
              { id: 'a', label: 'Cycle' },
              { id: 'b', label: 'Entropie', parent: 'a' },
            ],
          },
          svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>Cycle</text></svg>',
          collapsed: [],
        },
      },
      {
        type: 'drawing',
        attrs: {
          title: 'Sketch',
          data: {
            elements: [
              {
                id: 'x',
                points: [
                  [0, 0],
                  [1.5, -2.25],
                ],
              },
            ],
            appState: {},
            files: {},
          },
          svg: '<svg/>',
        },
      },
      { type: 'image', attrs: { src: 'nbasset://abc', alt: 'alt', caption: null } },
      { type: 'math', attrs: { latex: '\\frac{a}{b}' } },
    ],
  },
  // Numbers, nulls, nesting and unusual keys inside attributes pass through.
  {
    type: 'doc',
    content: [
      {
        type: 'x',
        attrs: {
          n: [0, -1, 1.5, 1e300, -2.5e-10, Number.MAX_SAFE_INTEGER, 1e21, 2 ** 64],
          nil: null,
          deep: { a: { b: { c: [[[]]] } } },
          '': 'empty key',
          'clé é': 'accents',
        },
      },
    ],
  },
  { type: 'doc' },
  { type: 'doc', content: [], extra: 'dropped', attrs: {} },
  { type: 'doc', content: [{ type: 'paragraph', unknown: 1, content: [] }] },
  // Nested two hundred nodes deep (four hundred JSON levels).
  (() => {
    let node: Record<string, unknown> = { type: 'text', text: 'deep' };
    for (let i = 0; i < 199; i += 1) node = { type: 'listItem', content: [node] };
    return { type: 'doc', content: [node] };
  })(),
];

/** Values both sides must refuse. */
export const MALFORMED_DOCUMENTS: unknown[] = [
  null,
  [],
  'doc',
  {},
  { type: 'note' },
  { type: 'doc', content: {} },
  { type: 'doc', content: null },
  { type: 'doc', attrs: null },
  { type: 'doc', attrs: [] },
  { type: 'doc', content: [null] },
  { type: 'doc', content: [{}] },
  { type: 'doc', content: [{ type: '' }] },
  { type: 'doc', content: [{ type: 1 }] },
  { type: 'doc', content: [{ type: 'p', attrs: 'x' }] },
  { type: 'doc', content: [{ type: 'p', content: [{ text: 'x' }] }] },
  { type: 'doc', content: [{ type: 'p', text: 5 }] },
  { type: 'doc', content: [{ type: 'p', text: null }] },
  { type: 'doc', content: [{ type: 'p', marks: {} }] },
  { type: 'doc', content: [{ type: 'p', marks: [{}] }] },
  { type: 'doc', content: [{ type: 'p', marks: [{ type: 'b', attrs: [] }] }] },
  {
    type: 'doc',
    content: [{ type: 'p', content: [{ type: 'ok' }, { type: 'p', marks: [null] }] }],
  },
];

/** Every real document the corpus can produce. */
export function realDocuments(): unknown[] {
  return [
    markdownToDoc(RICH_MARKDOWN),
    markdownToDoc(RICH_MARKDOWN, { wikiLinks: 'obsidian' }),
    (wireNote as { doc: unknown }).doc,
    ...agentEvaluationLibrary().notes.map((note) => note.doc),
  ];
}
