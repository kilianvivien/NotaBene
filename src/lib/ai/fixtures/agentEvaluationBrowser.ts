/**
 * What the agent evaluation needs from a browser and jsdom does not have:
 * decoding a picture, and Excalidraw. Both suites mock the same two modules
 * with these, so the free one runs the path the paid one does and a case that
 * cannot pass here fails before anybody pays for it.
 *
 * Only the platform is stood in for. The vision request, its parsing, the
 * plan's schema and the insertion into the note are the app's own.
 */
import type { AiImage } from '../protocols';

/** jsdom's `Blob` has no `arrayBuffer()`. */
function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('image_decode_failed'));
    reader.readAsDataURL(blob);
  });
}

/** `@/lib/images/vision`: the bytes as stored. The app re-encodes to bound a
 * photograph's size; the corpus's one picture is a small PNG already. */
export const vision = {
  imageForVision: async (blob: Blob): Promise<AiImage> => {
    const data = await base64(blob);
    // The PNG signature. Anything else would be sent under the wrong type.
    if (!data.startsWith('iVBORw0KGgo')) throw new Error('image_decode_failed');
    return { mimeType: 'image/png', data };
  },
};

/** `@excalidraw/excalidraw`: the elements as planned, unrendered. */
export const excalidraw = {
  convertToExcalidrawElements: <T>(elements: T[]): T[] => elements,
  exportToSvg: async () => document.createElementNS('http://www.w3.org/2000/svg', 'svg'),
};
