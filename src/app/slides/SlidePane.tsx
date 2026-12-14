/**
 * One page of a PDF beside the note (plan §4 item 6), in the inspector's place.
 *
 * Not a reader: that takes the whole window, because reading a handout needs
 * it. This is the glance up at the slide while typing, so there is nothing in
 * it but the page and the way to the next one, and nothing in it takes the
 * caret. Zoom, search and highlights stay in the reader, one button away.
 */
import { ChevronLeft, ChevronRight, Maximize2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import './slides.css';
import { GlassIconButton, GlassSelect } from '@/components/glass';
import { loadAssetPdf, MissingPdfError } from '@/lib/pdf/assetDocument';
import { useSlidesStore } from '@/lib/state/slidesStore';
import { useUiStore, type SlideView } from '@/lib/state/uiStore';

/** As in the reader: WebKit gives up on a canvas well above this. */
const MAX_CANVAS_PIXELS = 12e6;

/** A press on the pane must not take the caret out of the note. */
const keepCaret = (event: MouseEvent) => event.preventDefault();

export function SlidePane({ slides }: { slides: SlideView }) {
  const { t } = useTranslation();
  const decks = useSlidesStore((state) =>
    state.noteId === slides.noteId ? state.decks : null,
  );
  const deck = decks?.find((entry) => entry.id === slides.attachmentId);
  const gone = useSlidesStore(
    (state) =>
      state.loaded &&
      state.noteId === slides.noteId &&
      !state.decks.some((entry) => entry.id === slides.attachmentId),
  );
  const assetId = deck?.assetId;
  const deckId = deck?.id;
  const { openSlides, turnSlide, closeSlides, openPdfReader } = useUiStore.getState();
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [width, setWidth] = useState(0);
  const [drawn, setDrawn] = useState<number | null>(null);
  const [error, setError] = useState('');
  const { page, pages } = slides;

  // Given back by concentration mode, or by coming back to the note, after its
  // PDF was removed: nothing would ever load.
  useEffect(() => {
    if (gone) useUiStore.getState().closeSlides();
  }, [gone]);

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => setWidth(stage.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setPdf(null);
    setDrawn(null);
    setError('');
    if (!assetId || !deckId) return;
    const controller = new AbortController();
    let task: PDFDocumentLoadingTask | null = null;
    function failed(cause: unknown) {
      if (!controller.signal.aborted) {
        setError(
          t(cause instanceof MissingPdfError ? 'pdf.missingFile' : 'pdf.openFailed'),
        );
      }
    }
    void (async () => {
      try {
        task = await loadAssetPdf(assetId, controller.signal, (cause) => {
          failed(cause);
          controller.abort();
          setPdf(null);
          void task?.destroy().catch(() => {});
        });
        if (controller.signal.aborted) {
          await task.destroy();
          return;
        }
        const loaded = await task.promise;
        if (controller.signal.aborted) return;
        setPdf(loaded);
        useUiStore.getState().setSlideCount(deckId, loaded.numPages);
      } catch (cause) {
        failed(cause);
      }
    })();
    return () => {
      controller.abort();
      void task?.destroy().catch(() => {});
    };
  }, [assetId, deckId, t]);

  useEffect(() => {
    if (!pdf || !width || page > pdf.numPages) return;
    let disposed = false;
    let render: RenderTask | null = null;
    void (async () => {
      try {
        const source = await pdf.getPage(page);
        if (disposed) return;
        const natural = source.getViewport({ scale: 1 });
        const viewport = source.getViewport({ scale: width / natural.width });
        const density = Math.min(
          window.devicePixelRatio || 1,
          Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)),
        );
        // Drawn out of sight first: the slide on screen stays there until the
        // next one is ready, instead of flashing blank at every turn.
        const buffer = document.createElement('canvas');
        buffer.width = Math.max(1, Math.floor(viewport.width * density));
        buffer.height = Math.max(1, Math.floor(viewport.height * density));
        render = source.render({
          canvas: buffer,
          viewport,
          transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
        });
        await render.promise;
        const canvas = canvasRef.current;
        if (disposed || !canvas) return;
        canvas.width = buffer.width;
        canvas.height = buffer.height;
        canvas.getContext('2d')?.drawImage(buffer, 0, 0);
        buffer.width = 0;
        buffer.height = 0;
        setError('');
        setDrawn(page);
        stageRef.current?.scrollTo({ top: 0 });
      } catch (cause) {
        if (
          !disposed &&
          (cause as { name?: string }).name !== 'RenderingCancelledException'
        ) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    })();
    return () => {
      disposed = true;
      render?.cancel();
    };
  }, [pdf, page, width]);

  return (
    <aside className="nb-slides" aria-label={t('slides.title')}>
      <header>
        {decks && decks.length > 1 ? (
          <GlassSelect
            label={t('slides.choose')}
            variant="plain"
            size="sm"
            className="min-w-0 flex-1"
            value={slides.attachmentId}
            onChange={(event) => {
              const next = decks.find((entry) => entry.id === event.target.value);
              if (next) openSlides(next);
            }}
          >
            {decks.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </GlassSelect>
        ) : (
          <h2 title={deck?.name}>{deck?.name}</h2>
        )}
        <GlassIconButton
          label={t('slides.reader')}
          disabled={!deck}
          onMouseDown={keepCaret}
          onClick={() => deck && openPdfReader(deck, page)}
        >
          <Maximize2 size={14} />
        </GlassIconButton>
        <GlassIconButton
          label={t('slides.close')}
          onMouseDown={keepCaret}
          onClick={closeSlides}
        >
          <X size={14} />
        </GlassIconButton>
      </header>

      <div className="nb-slides-stage" ref={stageRef} onMouseDown={keepCaret}>
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={t('slides.page', { page: drawn ?? page, count: pages ?? page })}
          hidden={drawn === null}
        />
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          drawn === null && <p>{t('pdf.loading')}</p>
        )}
      </div>

      <footer>
        <GlassIconButton
          label={t('menu.previousSlide')}
          disabled={!pages || page <= 1}
          onMouseDown={keepCaret}
          onClick={() => turnSlide(page - 1)}
        >
          <ChevronLeft size={15} />
        </GlassIconButton>
        <PageField page={page} pages={pages} onGo={turnSlide} />
        <GlassIconButton
          label={t('menu.nextSlide')}
          disabled={!pages || page >= pages}
          onMouseDown={keepCaret}
          onClick={() => turnSlide(page + 1)}
        >
          <ChevronRight size={15} />
        </GlassIconButton>
      </footer>

      {pdf && pdf.numPages > 1 && (
        <SlideThumbnails pdf={pdf} page={page} onTurn={turnSlide} />
      )}
    </aside>
  );
}

/** How wide a thumbnail is drawn, in CSS pixels; three to a row in the pane. */
const THUMB_WIDTH = 84;

/**
 * Every page in small, under the slide (2.0, B2): the deck at a glance, and a
 * click away. Each thumbnail is drawn only once it scrolls into view, one at
 * a time, so a 120-page handout costs what is on screen and no more.
 */
function SlideThumbnails({
  pdf,
  page,
  onTurn,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  onTurn(page: number): void;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLOListElement>(null);
  const count = pdf.numPages;

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let disposed = false;
    let queue = Promise.resolve();
    const drawn = new Set<number>();
    const draw = (canvas: HTMLCanvasElement, number: number) => {
      queue = queue.then(async () => {
        if (disposed) return;
        try {
          const source = await pdf.getPage(number);
          if (disposed) return;
          const natural = source.getViewport({ scale: 1 });
          const viewport = source.getViewport({ scale: THUMB_WIDTH / natural.width });
          const density = Math.min(window.devicePixelRatio || 1, 2);
          canvas.width = Math.max(1, Math.floor(viewport.width * density));
          canvas.height = Math.max(1, Math.floor(viewport.height * density));
          await source.render({
            canvas,
            viewport,
            transform: density === 1 ? undefined : [density, 0, 0, density, 0, 0],
          }).promise;
          canvas.dataset.drawn = 'true';
        } catch {
          // A thumbnail that will not draw stays a blank card; the page
          // itself is still one click away.
        }
      });
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const canvas = entry.target as HTMLCanvasElement;
          const number = Number(canvas.dataset.page);
          if (drawn.has(number)) continue;
          drawn.add(number);
          observer.unobserve(canvas);
          draw(canvas, number);
        }
      },
      { root: list, rootMargin: '120px 0px' },
    );
    list.querySelectorAll('canvas').forEach((canvas) => observer.observe(canvas));
    return () => {
      disposed = true;
      observer.disconnect();
    };
  }, [pdf, count]);

  // Keep the current page's thumbnail in view as the slides turn.
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-thumb='${page}']`)
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [page]);

  return (
    <ol ref={listRef} className="nb-slides-thumbs" aria-label={t('slides.title')}>
      {Array.from({ length: count }, (_, index) => {
        const number = index + 1;
        return (
          <li key={number}>
            <button
              type="button"
              data-thumb={number}
              aria-current={number === page ? 'page' : undefined}
              aria-label={t('slides.page', { page: number, count })}
              onMouseDown={keepCaret}
              onClick={() => onTurn(number)}
            >
              <canvas data-page={number} aria-hidden />
              <span aria-hidden>{number}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** Typed rather than only turned: a student who arrives at slide 38 should not
 * have to press a button thirty-seven times. */
function PageField({
  page,
  pages,
  onGo,
}: {
  page: number;
  pages: number | null;
  onGo(page: number): void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const go = () => {
    const wanted = Number.parseInt(draft ?? '', 10);
    if (Number.isFinite(wanted)) onGo(wanted);
    setDraft(null);
  };
  return (
    <span className="nb-slides-page">
      <input
        inputMode="numeric"
        aria-label={t('slides.goTo')}
        value={draft ?? String(page)}
        disabled={!pages}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value.replace(/\D/g, '').slice(0, 5))}
        onBlur={go}
        onKeyDown={(event) => {
          if (event.key === 'Enter') go();
          if (event.key === 'Escape') {
            event.stopPropagation();
            setDraft(null);
          }
        }}
      />
      <span aria-hidden>/ {pages ?? '–'}</span>
    </span>
  );
}
