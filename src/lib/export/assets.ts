import type { AssetAdapter } from '@/lib/adapters/assets/AssetAdapter';
import type { DocNode, Note } from '@/lib/schema';

export async function loadExportAssets(notes: Note[], assets: AssetAdapter) {
  const ids = new Set<string>();
  const collect = (nodes: DocNode[]) => {
    for (const node of nodes) {
      if (node.type === 'image' && typeof node.attrs?.assetId === 'string') {
        ids.add(node.attrs.assetId);
      }
      collect(node.content ?? []);
    }
  };
  for (const note of notes) collect(note.doc.content);

  const blobs = new Map<string, Blob>();
  for (const id of ids) {
    const blob = await assets.get(id);
    if (blob) blobs.set(id, blob);
  }
  return blobs;
}
