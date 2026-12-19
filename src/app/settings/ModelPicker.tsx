/**
 * The model column of a feature row: a pop-up of the models the provider
 * offers, not a text field waiting for a slug.
 *
 * A student should not need to know that Mistral calls its model
 * `mistral-5-0-flash`. The list is the provider's catalogue plus whatever the
 * local runtime reports and any id typed before, so picking is the normal path
 * and typing is the exception — kept behind "Other model…" for a model
 * released after this build.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronsUpDown, Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ContextMenu,
  type ContextMenuEntry,
  type ContextPoint,
} from '@/components/glass';
import { modelDisplayName, type ProviderDefinition } from '@/lib/ai/providers';
import { cn } from '@/lib/utils/cn';

export function ModelPicker({
  provider,
  models,
  recommended,
  loaded,
  value,
  resolvedName,
  fromRuntime,
  disabled,
  onChange,
}: {
  /** The provider the row points at — the one whose catalogue is listed. */
  provider: ProviderDefinition | undefined;
  models: string[];
  recommended: readonly string[];
  loaded: readonly string[];
  /** The pinned model id; empty means "Automatic". */
  value: string;
  /** What runs when nothing is pinned, shown beside "Automatic". */
  resolvedName: string;
  fromRuntime: boolean;
  disabled: boolean;
  onChange(model: string): void;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [point, setPoint] = useState<ContextPoint | null>(null);
  const [anchorTop, setAnchorTop] = useState<number | undefined>(undefined);
  // The menu closes on the window's capture-phase pointerdown, before the
  // trigger hears it — and React may re-render in between. The time of that
  // close is what stops the same click reopening it.
  const closedAt = useRef(Number.NEGATIVE_INFINITY);
  const [typing, setTyping] = useState(false);
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (typing) field.current?.focus();
  }, [typing]);

  const name = (model: string) => (provider ? modelDisplayName(provider, model) : model);
  const label = value ? name(value) : resolvedName || t('ai.modelPlaceholder');

  function toggle() {
    if (point) {
      setPoint(null);
      return;
    }
    if (performance.now() - closedAt.current < 300) return;
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    setAnchorTop(rect.top);
    setPoint({ x: rect.left, y: rect.bottom + 4 });
  }

  function commit() {
    const next = draft.trim();
    setTyping(false);
    if (next && next !== value) onChange(next);
  }

  if (typing)
    return (
      <input
        ref={field}
        spellCheck={false}
        aria-label={t('ai.model')}
        value={draft}
        placeholder={t('ai.modelPlaceholder')}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
          if (event.key === 'Escape') {
            event.stopPropagation();
            setTyping(false);
          }
        }}
        className="h-7 min-w-0 rounded-full border border-[var(--nb-accent)] bg-[var(--nb-control-surface)] px-2.5 text-[12px] outline-none"
      />
    );

  const detail = (model: string) =>
    loaded.includes(model)
      ? t('ai.modelLoaded')
      : recommended.includes(model)
        ? t('ai.modelRecommended')
        : name(model) !== model
          ? model
          : undefined;

  const items: ContextMenuEntry[] = [
    {
      id: 'model-automatic',
      label: t('ai.modelAutomatic'),
      detail: resolvedName || undefined,
      selected: !value,
      onSelect: () => onChange(''),
    },
    null,
    ...models.map((model) => ({
      id: `model-${model}`,
      label: name(model),
      detail: detail(model),
      title: model,
      selected: model === value,
      onSelect: () => onChange(model),
    })),
    null,
    {
      id: 'model-other',
      label: t('ai.modelOther'),
      // A pop-up's rows all reserve the check column; this one stays empty.
      selected: false,
      onSelect: () => {
        // Close explicitly: the field replaces the trigger, unmounting the
        // menu before its own close runs.
        setPoint(null);
        setDraft(value);
        setTyping(true);
      },
    },
  ];

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={t('ai.model')}
        aria-haspopup="menu"
        aria-expanded={point !== null}
        title={
          fromRuntime ? t('ai.detectedHint', { model: resolvedName }) : value || label
        }
        disabled={disabled}
        onClick={toggle}
        className={cn(
          'flex h-7 min-w-0 items-center gap-1.5 rounded-full border border-[var(--nb-control-border)]',
          'bg-[var(--nb-control-surface)] pr-2 pl-2.5 text-left text-[12px]',
          'transition-colors duration-[var(--nb-t-fast)] hover:border-[var(--nb-text-3)]',
          'disabled:pointer-events-none disabled:opacity-40',
          point && 'border-[var(--nb-accent)]',
          // A detected id is a real answer, not an unfilled field.
          fromRuntime &&
            'border-[color-mix(in_srgb,var(--nb-success)_40%,var(--nb-control-border))]',
        )}
      >
        {!value && (
          <Sparkles
            size={11}
            aria-hidden
            className={cn(
              'shrink-0',
              fromRuntime ? 'text-[var(--nb-success)]' : 'text-nb-text-3',
            )}
          />
        )}
        <span
          className={cn(
            'min-w-0 flex-1 truncate',
            !value && (fromRuntime ? 'text-[var(--nb-success)]' : 'text-nb-text-2'),
          )}
        >
          {label}
        </span>
        <ChevronsUpDown size={11} aria-hidden className="shrink-0 text-nb-text-3" />
      </button>
      {point &&
        // Out of the sheet: its glass panel's backdrop-filter would become the
        // containing block of the menu's `position: fixed`, and the wrapper
        // lifts the menu above the sheet's z-index 300 stacking context.
        createPortal(
          <div className="relative z-[400]">
            <ContextMenu
              point={point}
              dropdown
              anchorTop={anchorTop}
              header={provider?.label ?? t('ai.model')}
              items={items}
              onClose={() => {
                closedAt.current = performance.now();
                setPoint(null);
                trigger.current?.focus({ preventScroll: true });
              }}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
