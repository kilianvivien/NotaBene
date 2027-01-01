/** What is selected in the open note, for whoever needs it once the caret has
 * moved to another field. The editor on screen is the one that answers. */
let read: (() => string | null) | null = null;

export function registerSelectedText(reader: () => string | null): () => void {
  read = reader;
  return () => {
    if (read === reader) read = null;
  };
}

export const selectedText = (): string | null => read?.() ?? null;
