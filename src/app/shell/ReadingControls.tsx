/**
 * The focus dock: everything concentration mode keeps within reach, in one
 * glass capsule at the foot of the page.
 *
 * The mode is about the text, so the dock carries only what serves writing it:
 * how the sitting is going (words and time, and the note's target when it has
 * one), how the page reads (text size and column width, the same four glyphs a
 * browser's reading mode has), how much of it is lit (line focus), where you
 * are in it (the outline), and the way out. Formatting is not here — the
 * toolbar comes back on its own whenever there is a selection to format — and
 * neither is anything about the library, which is a reach to the title bar.
 *
 * It rides the same reveal as the bars: reach for either edge and it comes
 * with them, Tab into it and it stays. Nothing is on the page while you type.
 */
import {
  AArrowDown,
  AArrowUp,
  ChevronsLeftRight,
  ChevronsRightLeft,
  ListTree,
  Pilcrow,
} from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { runAppCommand } from '@/lib/commands';
import { useEditorStore } from '@/lib/state/editorStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import { docStats } from '@/lib/notes/docText';
import { useSettledDoc } from './useSettledDoc';
import { writingProgress } from '@/lib/longForm/outline';
import type { AppSettings } from '@/lib/adapters';
import { EDITOR_FONT_SIZES, EDITOR_MEASURES, MEASURE_STEP } from './readingScale';
import { useElapsed } from './useElapsed';

function clamp(value: number, { min, max }: { min: number; max: number }): number {
  return Math.min(Math.max(value, min), max);
}

export function ReadingControls() {
  const { t } = useTranslation();
  const focusMode = useUiStore((state) => state.focusMode);
  const session = useUiStore((state) => state.focusSession);
  const mapVisible = useUiStore((state) => state.documentMapVisible);
  const note = useEditorStore((state) => state.note);
  const settings = useSettingsStore((state) => state.settings);
  const update = useSettingsStore((state) => state.update);
  const elapsed = useElapsed(focusMode ? (session?.startedAt ?? null) : null);

  const doc = useSettledDoc(focusMode ? note : null);
  const counting = session !== null;
  const stats = useMemo(() => (counting && doc ? docStats(doc) : null), [counting, doc]);
  const target = useMemo(() => doc && writingProgress(doc), [doc]);

  if (!focusMode) return null;

  const { editorFontSize: fontSize, editorMeasure: measure, focus } = settings;
  const set = (patch: Partial<AppSettings>) => void update(patch);
  const lineFocus = focus.lineFocus === 'paragraph';

  return (
    <div className="nb-focus-dock-wrap">
      <div
        className="nb-popover nb-focus-dock"
        role="toolbar"
        aria-label={t('focusDock.label')}
      >
        {(stats || target) && (
          <div className="nb-focus-dock-figures" role="status">
            {stats && session && (
              <>
                <span>
                  {t('editor.sessionWords', {
                    count: Math.max(0, stats.words - session.startWords),
                  })}
                </span>
                <span aria-hidden className="nb-focus-dock-dot">
                  ·
                </span>
                <span>{t('editor.sessionTime', { time: elapsed })}</span>
              </>
            )}
            {target && (
              <span
                className="nb-focus-dock-target"
                title={t(`longForm.${target.source}Progress`)}
              >
                {t('longForm.progress', { words: target.words, target: target.target })}
                <span className="nb-focus-dock-meter" aria-hidden>
                  <span
                    style={{
                      width: `${Math.min(100, (target.words / target.target) * 100)}%`,
                    }}
                  />
                </span>
              </span>
            )}
          </div>
        )}

        <div
          className="nb-focus-dock-group"
          role="group"
          aria-label={t('reading.controls')}
        >
          <Tool
            label={t('reading.textSmaller')}
            disabled={fontSize <= EDITOR_FONT_SIZES.min}
            onClick={() =>
              set({ editorFontSize: clamp(fontSize - 1, EDITOR_FONT_SIZES) })
            }
          >
            <AArrowDown size={15} aria-hidden />
          </Tool>
          <Tool
            label={t('reading.textLarger')}
            disabled={fontSize >= EDITOR_FONT_SIZES.max}
            onClick={() =>
              set({ editorFontSize: clamp(fontSize + 1, EDITOR_FONT_SIZES) })
            }
          >
            <AArrowUp size={15} aria-hidden />
          </Tool>
          <Tool
            label={t('reading.widthNarrower')}
            disabled={measure <= EDITOR_MEASURES.min}
            onClick={() =>
              set({ editorMeasure: clamp(measure - MEASURE_STEP, EDITOR_MEASURES) })
            }
          >
            <ChevronsRightLeft size={15} aria-hidden />
          </Tool>
          <Tool
            label={t('reading.widthWider')}
            disabled={measure >= EDITOR_MEASURES.max}
            onClick={() =>
              set({ editorMeasure: clamp(measure + MEASURE_STEP, EDITOR_MEASURES) })
            }
          >
            <ChevronsLeftRight size={15} aria-hidden />
          </Tool>
        </div>

        <div className="nb-focus-dock-group">
          <Tool
            label={t('focusDock.lineFocus')}
            pressed={lineFocus}
            onClick={() =>
              set({ focus: { ...focus, lineFocus: lineFocus ? 'off' : 'paragraph' } })
            }
          >
            <Pilcrow size={15} aria-hidden />
          </Tool>
          <Tool
            label={t('focusDock.outline')}
            pressed={mapVisible}
            onClick={() => void runAppCommand('view.documentMap')}
          >
            <ListTree size={15} aria-hidden />
          </Tool>
        </div>

        <button
          type="button"
          className="nb-focus-dock-done"
          title={t('focusDock.doneHint')}
          onClick={() => void runAppCommand('view.focusMode')}
        >
          {t('focusDock.done')}
        </button>
      </div>
    </div>
  );
}

interface ToolProps {
  label: string;
  disabled?: boolean;
  pressed?: boolean;
  onClick(): void;
  children: ReactNode;
}

function Tool({ label, disabled, pressed, onClick, children }: ToolProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
