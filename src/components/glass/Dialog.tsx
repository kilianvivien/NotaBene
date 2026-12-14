/**
 * The shape every dialog in NotaBene has.
 *
 * Two problems this exists to stop recurring, both visible in the export sheet
 * before it:
 *
 * 1. **The panel was one width and the form was another.** `ModalOverlay` fixed
 *    the panel at 680px while each dialog set its own `w-[460px]` inside it, so
 *    a four-row form sat in a panel with 220px of empty space along one edge.
 *    Here the size is a property of the dialog and the body fills it.
 * 2. **The footer floated.** Actions now sit on a divided footer, and a long
 *    body scrolls under it rather than pushing the buttons off screen.
 *
 * Rows inside the body come from `FieldRow`, which Settings uses too.
 *
 * Dismissal is the ✕ at the end of the title line — a round glass button, as
 * Tahoe draws it — plus Escape and the scrim. The title runs straight into
 * the body with no rule between them; the footer keeps its hairline because a
 * long body scrolls under it. A footer therefore holds only what the
 * dialog is *for* — no Cancel or Close button repeating the ✕.
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { GlassIconButton } from './GlassIconButton';
import { GlassScrollArea } from './GlassScrollArea';
import { ModalOverlay } from './ModalOverlay';

/** Panel widths. `sm` is a single field, `md` a short form, `lg` anything with
 * a list or a preview in it, `xl` a side-by-side — the rewrite diff is the one
 * thing here that has to show a before and an after on the same line.
 *
 * They are `max-w` and not `w` on purpose: the overlay caps at 680px in the
 * same Tailwind group, so a plain width is silently clamped and the dialog
 * renders narrower than the layout it was written for. */
const WIDTHS = {
  sm: 'max-w-[420px]',
  md: 'max-w-[520px]',
  lg: 'max-w-[680px]',
  xl: 'max-w-[900px]',
} as const;

export interface DialogProps {
  open: boolean;
  onClose(): void;
  title: string;
  /** One line under the title. Use it for the thing the user needs to know
   * before touching a control, not for a restatement of the title. */
  description?: string;
  size?: keyof typeof WIDTHS;
  /** Trailing element on the title line — an AI status pill, typically. */
  headerAction?: ReactNode;
  footer?: ReactNode;
  /** Label for the ✕ when closing also stops something — "Stop and close"
   * while a model is running. Defaults to "Close". */
  closeLabel?: string;
  /** While something must finish before the dialog may go — an import
   * writing notes. The dialog's own `onClose` refuses too; this says so. */
  closeDisabled?: boolean;
  children: ReactNode;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  size = 'md',
  headerAction,
  footer,
  closeLabel,
  closeDisabled = false,
  children,
}: DialogProps) {
  const { t } = useTranslation();
  return (
    <ModalOverlay open={open} onClose={onClose} label={title} className={WIDTHS[size]}>
      <div className="flex max-h-[min(720px,84vh)] flex-col">
        <header className="flex shrink-0 items-start gap-3 px-6 pb-1 pt-6">
          <div className="min-w-0 flex-1">
            <h2 className="text-[18px] font-semibold leading-tight">{title}</h2>
            {description && (
              <p className="mt-1.5 max-w-[68ch] text-[12.5px] leading-snug text-nb-text-2">
                {description}
              </p>
            )}
          </div>
          {/* A status readout, not a control the dialog is for. It stays
              reachable by Tab; it just stops being what Return activates the
              moment the dialog opens. */}
          <div
            className="-mr-2 -mt-1 flex shrink-0 items-center gap-1"
            data-modal-focus="skip"
          >
            {headerAction}
            {/* Skipped by the opening focus with the status pill: Return must
                not close a dialog the student has only just opened. */}
            <GlassIconButton
              label={closeLabel ?? t('common.close')}
              className="nb-button size-7"
              disabled={closeDisabled}
              onClick={onClose}
            >
              <X size={15} aria-hidden />
            </GlassIconButton>
          </div>
        </header>

        <GlassScrollArea className="px-6 pb-5 pt-4">{children}</GlassScrollArea>

        {footer && (
          <footer className="nb-sheet-footer flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-[var(--nb-divider)] px-6 py-4">
            {footer}
          </footer>
        )}
      </div>
    </ModalOverlay>
  );
}
