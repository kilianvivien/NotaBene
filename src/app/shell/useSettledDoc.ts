import { useEffect, useRef, useState } from 'react';
import type { Note, NoteDoc } from '@/lib/schema';

const EVERY_MS = 1000;

/**
 * The open note's document, at most one second behind the typing.
 *
 * For figures about the whole note, such as its word count. Counting a long
 * note again on every keystroke was the largest single cost of typing in one
 * (6 ms a key at 30,000 words). Another note is shown at once.
 */
export function useSettledDoc(note: Note | null): NoteDoc | null {
  const [shown, setShown] = useState(note);
  const latest = useRef(note);
  useEffect(() => {
    latest.current = note;
  }, [note]);
  const id = note?.id;
  if (shown?.id !== id) setShown(note);
  const behind = shown?.id === id && shown?.doc !== note?.doc;

  // `behind` stays true through a burst, so the next key does not restart this.
  useEffect(() => {
    if (!behind) return;
    const timer = window.setTimeout(() => setShown(latest.current), EVERY_MS);
    return () => window.clearTimeout(timer);
  }, [behind, id]);

  return (shown?.id === id ? shown : note)?.doc ?? null;
}
