import { loadPdfjs } from './loadPdfjs';

/** The text of the named pages. A page the document does not have is left out,
 * and so is one with no text: a scanned slide has nothing to say here. */
export async function pdfPageTexts(
  bytes: Blob,
  pages: Iterable<number>,
  signal?: AbortSignal,
): Promise<Map<number, string>> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({ data: new Uint8Array(await bytes.arrayBuffer()) });
  const texts = new Map<number, string>();
  try {
    const document = await task.promise;
    for (const page of new Set(pages)) {
      if (signal?.aborted) break;
      if (page < 1 || page > document.numPages) continue;
      const content = await (await document.getPage(page)).getTextContent();
      const text = content.items
        .map((item) => ('str' in item ? item.str : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) texts.set(page, text);
    }
    return texts;
  } finally {
    await task.destroy();
  }
}
