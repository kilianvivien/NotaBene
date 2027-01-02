/**
 * Pictures as the PDF library can read them: PNG or JPEG, and nothing else.
 *
 * NotaBene keeps small and imported pictures as they came, so a note can hold
 * a WebP, a GIF or a HEIC. One of them used to stop the export of a whole
 * course.
 */
function drawable(head: Uint8Array): boolean {
  const starts = (...bytes: number[]) => bytes.every((byte, at) => head[at] === byte);
  return starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff);
}

/** Through an `<img>`, which also reads what `createImageBitmap` refuses: an
 * SVG, and in WebKit some of the rest. */
async function asPng(blob: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    // An SVG may name no size of its own.
    canvas.width = image.naturalWidth || 1200;
    canvas.height = image.naturalHeight || 900;
    canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** `null` when this Mac cannot read the picture either: the PDF then shows its
 * caption in its place, as it does for a picture whose file is missing. */
export async function pdfImage(
  blob: Blob,
  convert: (blob: Blob) => Promise<Blob | null> = asPng,
): Promise<Blob | null> {
  const head = new Uint8Array(await new Response(blob.slice(0, 4)).arrayBuffer());
  return drawable(head) ? blob : convert(blob);
}
