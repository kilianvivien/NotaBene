/** Reserve every affected note at once so a group undo cannot deadlock with
 * another group or interleave with an editor save on one of its members. */
const pending = new Map<string, Promise<unknown>>();

export async function withNoteWrites<T>(
  noteIds: string[],
  write: () => Promise<T>,
): Promise<T> {
  const previous = noteIds.map((id) => pending.get(id)).filter((p) => p !== undefined);
  const current = Promise.allSettled(previous).then(write);
  for (const id of noteIds) pending.set(id, current);
  try {
    return await current;
  } finally {
    for (const id of noteIds) if (pending.get(id) === current) pending.delete(id);
  }
}

export function withNoteWrite<T>(noteId: string, write: () => Promise<T>): Promise<T> {
  return withNoteWrites([noteId], write);
}
