/**
 * "Did you mean": the words of a search worth asking about, and the search
 * with the library's spelling put in. Filters, quoted phrases and exclusions
 * are left exactly as typed; they say what they mean.
 */
const WORD = /[\p{L}\p{N}]+/gu;
const MIN_CHARS = 4;

/** `raw` cut so that every odd piece is a run of plain words. */
function plainPieces(raw: string): string[] {
  // `key:"two words"`, a phrase (an unfinished one runs to the end), a filter
  // or an exclusion, and the OR operator, are single tokens nobody touches.
  return raw.split(/((?:^|(?<=\s))(?!-|[\p{L}]+:|OR(?:\s|$))[^\s"]+(?=\s|$))/u);
}

/** Every open quote swallows what follows it, plain words included. */
function pieces(raw: string): string[] {
  const parts: string[] = [];
  const quoted = /-?(?:[\p{L}]+:)?"[^"]*(?:"|$)/gu;
  let end = 0;
  for (const match of raw.matchAll(quoted)) {
    parts.push(...plainPieces(raw.slice(end, match.index)));
    // Keep the odd/even rhythm: a quote is an even (untouched) piece.
    parts.push(parts.pop() + match[0]);
    parts.push('');
    end = match.index + match[0].length;
  }
  return [...parts, ...plainPieces(raw.slice(end))];
}

export function wordsToCheck(raw: string): string[] {
  const words = pieces(raw)
    .filter((_, index) => index % 2 === 1)
    .flatMap((piece) => piece.match(WORD) ?? [])
    .filter((word) => [...word].length >= MIN_CHARS);
  return [...new Set(words)].slice(0, 8);
}

/** The search with each corrected word swapped in, or `null` when none was. */
export function withSuggestions(
  raw: string,
  corrections: ReadonlyMap<string, string>,
): string | null {
  const text = pieces(raw)
    .map((piece, index) =>
      index % 2 === 1
        ? piece.replace(WORD, (word) => corrections.get(word) ?? word)
        : piece,
    )
    .join('');
  return text === raw ? null : text;
}
