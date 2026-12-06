/**
 * KaTeX, loaded the first time an equation is shown (plan §6 item 5).
 *
 * It was the largest library in the startup bundle, and most notes have no
 * equation in them. The stylesheet comes with it: without it the renderer's
 * MathML and HTML branches both show, and an equation reads as its own source
 * twice.
 */
type Katex = typeof import('katex').default;

let loaded: Katex | null = null;
let loading: Promise<Katex> | null = null;

/** KaTeX if it has already arrived, so a second equation renders at once. */
export function katexIfLoaded(): Katex | null {
  return loaded;
}

export function loadKatex(): Promise<Katex> {
  loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(
    ([module]) => (loaded = module.default),
  );
  return loading;
}

/** Render `latex` into `element` now if KaTeX is here, or as source text until
 * it is, then for real. `stillWanted` guards a render that arrives after the
 * element moved on to other source. */
export function renderLatex(
  element: HTMLElement,
  latex: string,
  displayMode: boolean,
  stillWanted: () => boolean = () => true,
): void {
  const draw = (katex: Katex) => {
    try {
      katex.render(latex, element, { displayMode, throwOnError: false, strict: false });
    } catch {
      element.textContent = latex;
    }
  };
  const katex = katexIfLoaded();
  if (katex) {
    draw(katex);
    return;
  }
  element.textContent = latex;
  void loadKatex()
    .then((ready) => {
      if (stillWanted()) draw(ready);
    })
    .catch(() => undefined);
}
