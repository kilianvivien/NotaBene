import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils/cn';
import { GlassIconButton } from './GlassIconButton';
import { GlassPanel } from './GlassPanel';

/** Must match `--nb-t-fast`, which is how long the exit animation runs. The
 * panel has to stay mounted for exactly as long as it is still on screen. */
const EXIT_MS = 160;

const FOCUSABLE =
  ':is(button, input, select, textarea, a[href], [tabindex]):not(:disabled):not([tabindex="-1"]):not([type="hidden"])';

interface ModalOverlayProps {
  open: boolean;
  onClose(): void;
  label: string;
  children: ReactNode;
  className?: string;
  /** `top` sits a form where the eye expects it, a little below the title
   * bar; `center` is for a screen that is the only thing to look at. */
  placement?: 'top' | 'center';
  /** Draw the ✕ in the top-right corner. For sheets with their own layout —
   * Settings, Help, Welcome; `Dialog` puts its ✕ on its title line instead. */
  closeButton?: boolean;
  /** While something must finish first; `onClose` should refuse too. */
  closeDisabled?: boolean;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function focusedElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement ? document.activeElement : null;
}

export function ModalOverlay({
  open,
  onClose,
  label,
  children,
  className,
  placement = 'top',
  closeButton = false,
  closeDisabled = false,
}: ModalOverlayProps) {
  const { t } = useTranslation();
  // Closing is a state, not an event: the panel outlives `open` by one
  // animation, so it can be seen leaving rather than simply ceasing to exist.
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  // Read before the panel exists: a field with `autoFocus` has already taken
  // focus by the time an effect could ask who had it.
  const previousFocus = useRef(open ? focusedElement() : null);

  /**
   * Escape and the focus trap read the *current* `onClose`, but the effect
   * below must not re-run when its identity changes.
   *
   * A caller that closes over anything — `DefineDialog`'s `close`, which
   * cancels the run first — hands us a new function on every render. Keying the
   * effect on it made the cleanup fire on every render too, and that cleanup
   * restores focus to whatever was focused when the modal opened. Opened from
   * the editor, that is ProseMirror: focusing it dispatches a selection
   * transaction, the editor re-renders on transactions, the dialog re-renders
   * with it, and the effect runs again — an update loop React ends with
   * "maximum update depth exceeded".
   */
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (open) {
      if (!mounted) previousFocus.current = focusedElement();
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;

    // Nobody who asked for less motion should sit through an animation they
    // are not going to see.
    if (prefersReducedMotion()) {
      setMounted(false);
      return;
    }

    setClosing(true);
    const timer = setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, EXIT_MS);
    return () => clearTimeout(timer);
  }, [open, mounted]);

  // Before the panel is drawn: once it can be seen, Escape must close it and
  // typing must not reach the note behind.
  useLayoutEffect(() => {
    // `mounted` and not just `open`: the panel is rendered by the *next* commit,
    // so on the render where `open` first turns true `overlay.current` is still
    // null and there is nothing here to focus. Keying on `mounted` runs this
    // once the panel is in the DOM, which is the only moment the query below
    // can find anything.
    if (!mounted) return;
    const focused = focusedElement();
    if (!open) {
      // Here and not only in the cleanup, whose focus React undoes: it puts
      // focus back where it was while the closing panel is still in the page.
      // Another dialog may have taken over meanwhile, and keeps it.
      if (!focused || focused === document.body || overlay.current?.contains(focused))
        previousFocus.current?.focus();
      return;
    }
    if (!overlay.current?.contains(focused)) previousFocus.current = focused;
    // Synchronously, now that the panel is in the DOM. It used to wait for an
    // animation frame, which does not run at all in a hidden or background tab
    // — the dialog opened there with focus still in whatever the student was
    // typing in, so their next keystrokes went into the note.
    //
    // "First focusable" is the wrong default when the first thing in the DOM
    // is a status readout. Every AI dialog opened with its provider pill
    // focused, so Return went to Settings instead of to what the dialog is
    // for. A region can decline the honour with `data-modal-focus="skip"`,
    // and anything that wants it can claim it outright.
    const claimed = overlay.current?.querySelector<HTMLElement>('[data-autofocus]');
    const first = [
      ...(overlay.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []),
    ].find((element) => !element.closest('[data-modal-focus="skip"]'));
    (
      claimed ??
      first ??
      overlay.current?.querySelector<HTMLElement>('[role="dialog"]')
    )?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      // Settings can be opened from another dialog. Only the uppermost
      // modal owns Escape and the focus trap.
      if (
        document
          .querySelectorAll('[data-nb-modal]')
          .item(document.querySelectorAll('[data-nb-modal]').length - 1) !==
        overlay.current
      )
        return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      // The trap keeps every focusable in the cycle, including the ones the
      // opening focus skips: declining to be focused *first* is not the same as
      // being unreachable.
      const focusable = [
        ...(overlay.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []),
      ];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        last?.focus();
        event.preventDefault();
      } else if (!event.shiftKey && document.activeElement === last) {
        first?.focus();
        event.preventDefault();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previousFocus.current?.focus();
    };
  }, [open, mounted]);

  if (!mounted) return null;

  // Viewers portal to the body at z-index 200. Dialogs must share that
  // stacking context and sit above them, including when opened by a menu.
  return createPortal(
    <div
      ref={overlay}
      data-nb-modal
      className={cn(
        'fixed inset-0 z-[300] flex items-start justify-center overflow-y-auto px-5 pb-5',
        placement === 'top' ? 'pt-[12vh]' : 'pt-5',
        closing ? 'scrim-anim-out' : 'scrim-anim',
      )}
      style={{ background: 'var(--nb-scrim)' }}
      onMouseDown={(event) => {
        // A panel already on its way out should not answer clicks; the one
        // that matters is whatever is underneath it.
        if (closing) return;
        // Only a click on the scrim itself dismisses — not a drag that ended
        // out here after starting inside the panel.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <GlassPanel
        variant="strong"
        animate={!closing}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        className={cn(
          'nb-sheet relative w-full max-w-[680px] shrink-0 overflow-hidden',
          // Auto margins rather than `items-center`: they centre while there
          // is room and fall back to top-aligned scrolling when there is not,
          // where `items-center` would push the top out of reach.
          placement === 'center' && 'my-auto',
          closing && 'panel-anim-out',
          className,
        )}
      >
        {children}
        {closeButton && (
          // Last in the DOM so the opening focus reaches the sheet's own
          // content first; skipped by it outright so Return cannot close a
          // sheet the student has only just opened.
          <div className="absolute right-4 top-4 z-10" data-modal-focus="skip">
            <GlassIconButton
              label={t('common.close')}
              className="nb-button size-7"
              disabled={closeDisabled}
              onClick={onClose}
            >
              <X size={15} aria-hidden />
            </GlassIconButton>
          </div>
        )}
      </GlassPanel>
    </div>,
    document.body,
  );
}
