import { parseAudioAnchor } from '@/lib/recording/anchors';
import type { DocNode, NoteDoc } from '@/lib/schema';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLecturePlaybackStore } from '@/lib/state/lecturePlaybackStore';
import { useSlidesStore, visibleSlide } from '@/lib/state/slidesStore';
import { useUiStore } from '@/lib/state/uiStore';
import { parseSlideAnchor, type SlideAnchor } from './anchors';

function timeline(doc: NoteDoc, recording: string) {
  const cues: { at: number; slide: SlideAnchor | null }[] = [];
  function visit(nodes: DocNode[]) {
    for (const node of nodes) {
      const audio = parseAudioAnchor(node.attrs?.audioAnchor);
      if (audio?.recordingId === recording)
        cues.push({
          at: audio.offsetMs,
          slide: parseSlideAnchor(node.attrs?.slideAnchor),
        });
      if (node.content) visit(node.content);
    }
  }
  visit(doc.content);
  return cues.sort((a, b) => a.at - b.at);
}

/** Subscribe once for the shell. Never open a hidden pane or touch the editor. */
export function followLectureSlides() {
  let manual = false;
  let following = false;
  let source: NoteDoc | undefined;
  let recording: string | null = null;
  let cues: ReturnType<typeof timeline> = [];
  const stopUi = useUiStore.subscribe(({ slides }, previous) => {
    const before = previous.slides;
    if (following || !before || !slides || !useLecturePlaybackStore.getState().playing)
      return;
    if (
      before.attachmentId !== slides.attachmentId ||
      (before.pages === slides.pages && before.page !== slides.page)
    )
      manual = true;
  });
  const stopPlayer = useLecturePlaybackStore.subscribe((player, before) => {
    if (!player.playing || !player.currentId) return;
    if (!before.playing || before.currentId !== player.currentId) manual = false;
    const pane = visibleSlide();
    if (manual || !pane || pane.noteId !== player.noteId) return;
    const doc = useEditorStore.getState().note?.doc;
    if (!doc) return;
    if (source !== doc || recording !== player.currentId) {
      source = doc;
      recording = player.currentId;
      cues = timeline(doc, recording);
    }
    let low = 0,
      high = cues.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (cues[mid]!.at <= player.positionMs) low = mid + 1;
      else high = mid;
    }
    const slide = cues[low - 1]?.slide;
    if (
      !slide ||
      (slide.attachmentId === pane.attachmentId &&
        pane.page === Math.min(slide.page, pane.pages ?? Infinity))
    )
      return;
    const deck = useSlidesStore
      .getState()
      .decks.find((d) => d.noteId === pane.noteId && d.id === slide.attachmentId);
    if (!deck) return;
    following = true;
    try {
      useUiStore.getState().openSlides(deck, slide.page);
    } finally {
      following = false;
    }
  });
  return () => {
    stopUi();
    stopPlayer();
  };
}
