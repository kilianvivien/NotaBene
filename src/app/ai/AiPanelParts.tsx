/**
 * The pieces the AI tab's two halves share, so Ask and the agent read as one
 * surface with two modes rather than two features that happen to sit in the
 * same tab: the mode tabs, the intro and its four-step strip, section
 * eyebrows, starter cards, the waiting line, and the composer.
 *
 * Each half still decides what it says. What is shared is how it says it —
 * the same title row, the same card for "something you can start", the same
 * composer with what it may read on the left and where it is sent on the right.
 */
import { Bot, Loader2, Send, Sparkles, type LucideIcon } from 'lucide-react';
import { useEffect, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton } from '@/components/glass';
import type { AiFeature } from '@/lib/ai';
import { cn } from '@/lib/utils/cn';
import { AiDisclosureButton } from './AiDisclosure';
import { AiStatusPill } from './AiStatusPill';

/** Enough for four or five lines; past that the thread or the run matters more. */
const COMPOSER_MAX_HEIGHT = 108;

/**
 * Ask or Agent. Two pressed-state buttons rather than a radio group: the
 * inspector's own tab is already a radio called "Ask", and two radios with one
 * name in one pane is a VoiceOver rotor nobody can use. It replaced an "Agent"
 * switch, which made the agent look like a setting of Ask rather than its
 * sibling.
 */
export function AiModeTabs({
  agent,
  disabled,
  onChange,
  className,
}: {
  agent: boolean;
  disabled?: boolean;
  onChange(agent: boolean): void;
  className?: string;
}) {
  const { t } = useTranslation();
  const modes: { agent: boolean; icon: LucideIcon; label: string; hint: string }[] = [
    { agent: false, icon: Sparkles, label: t('ai.modeAsk'), hint: t('ai.modeAskHint') },
    { agent: true, icon: Bot, label: t('ai.agentSwitch'), hint: t('ai.agentSwitchHint') },
  ];
  return (
    <div
      role="group"
      aria-label={t('ai.modeLabel')}
      className={cn(
        'glass-thin inline-flex gap-0.5 rounded-nb-sm border-[0.5px] border-[var(--nb-glass-border)] p-0.5',
        className,
      )}
    >
      {modes.map((mode) => {
        const Icon = mode.icon;
        const on = mode.agent === agent;
        return (
          <button
            key={String(mode.agent)}
            type="button"
            aria-pressed={on}
            title={mode.hint}
            disabled={disabled && !on}
            onClick={() => !on && onChange(mode.agent)}
            className={cn(
              'inline-flex h-6 items-center gap-1.5 rounded-[7px] px-2.5 text-[11.5px] font-medium',
              'transition-colors duration-[var(--nb-t-fast)]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
              'disabled:cursor-not-allowed disabled:opacity-50',
              on
                ? 'bg-[var(--nb-glass-strong)] text-nb-text shadow-sm'
                : 'text-nb-text-3 hover:text-nb-text',
            )}
          >
            <Icon
              size={12}
              aria-hidden
              className={on ? 'text-[var(--nb-accent)]' : undefined}
            />
            {mode.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * What a half of the tab is, before anything has happened in it: an icon, a
 * title, and four short facts in a two-by-two grid — how the agent works, or
 * how Ask answers. Four facts and not a paragraph, because a paragraph in a
 * 280px pane is the part everyone skips.
 */
export function PanelIntro({
  icon: Icon,
  title,
  facts,
}: {
  icon: LucideIcon;
  title: string;
  facts: string[];
}) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="grid size-7 shrink-0 place-items-center rounded-full bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]"
        >
          <Icon size={14} />
        </span>
        <p className="text-[13px] font-semibold">{title}</p>
      </div>
      <ol
        aria-label={title}
        className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[10.5px] leading-snug text-nb-text-3"
      >
        {facts.map((fact, index) => (
          <li key={index} className="flex min-w-0 items-start gap-1.5">
            <span
              aria-hidden
              className="mt-px grid size-[14px] shrink-0 place-items-center rounded-full bg-[var(--nb-inset-surface)] text-[8.5px] font-semibold text-nb-text-3"
            >
              {index + 1}
            </span>
            {/* Wraps rather than truncates: French runs a third longer. */}
            <span className="min-w-0">{fact}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="text-[9.5px] font-medium uppercase tracking-[0.06em] text-nb-text-3">
      {children}
    </p>
  );
}

/**
 * Something the student can start: an icon tile, a name, and one line saying
 * what it does. The agent's skills and Ask's starter questions are both this
 * card — the `ChoiceGroup` convention, a card that says what it does.
 */
export function StarterCard({
  icon: Icon,
  title,
  description,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'group flex w-full items-start gap-2.5 rounded-nb-sm border px-2.5 py-2 text-left',
        'border-[var(--nb-divider)] bg-[var(--nb-paper)]',
        'transition-colors duration-[var(--nb-t-fast)]',
        'hover:border-[var(--nb-accent)] hover:bg-[var(--nb-hover)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
        'disabled:pointer-events-none disabled:opacity-55',
      )}
    >
      <span
        aria-hidden
        className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-nb-xs bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]"
      >
        <Icon size={14} />
      </span>
      <span className="min-w-0">
        <span className="block text-[12px] font-semibold leading-snug text-nb-text">
          {title}
        </span>
        <span className="mt-0.5 block text-[11px] leading-snug text-nb-text-3">
          {description}
        </span>
      </span>
    </button>
  );
}

/** "Still working", in the same words-and-spinner shape in both halves. */
export function WaitingLine({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-[11px] text-nb-text-3">
      <Loader2
        size={11}
        aria-hidden
        className="shrink-0 animate-spin text-[var(--nb-accent)]"
      />
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * The box at the foot of both halves. What it may read sits on the left of
 * its footer, where the agent's scope moved in 1.6 — the scope governs the
 * thing being written, so it belongs beside it — and where it is sent sits on
 * the right, next to the button that sends it.
 */
export function AiComposer({
  inputRef,
  feature,
  value,
  disabled,
  busy = false,
  placeholder,
  label,
  submitLabel,
  stopLabel,
  scope,
  onChange,
  onSubmit,
  onStop,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  feature: AiFeature;
  value: string;
  disabled: boolean;
  /** Working: the send button becomes the stop button. */
  busy?: boolean;
  placeholder: string;
  label: string;
  submitLabel: string;
  stopLabel: string;
  scope?: ReactNode;
  onChange(value: string): void;
  onSubmit(): void;
  onStop(): void;
}) {
  const { t } = useTranslation();

  // Grow with what is typed instead of scrolling a two-line box — a pasted
  // exam prompt is one of the things these boxes are for.
  useEffect(() => {
    const field = inputRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${Math.min(field.scrollHeight, COMPOSER_MAX_HEIGHT)}px`;
  }, [inputRef, value]);

  return (
    <div
      className={cn(
        'rounded-nb-sm border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] p-1.5',
        'transition-colors duration-[var(--nb-t-fast)]',
        'focus-within:border-[var(--nb-accent)]',
        disabled && !busy && 'opacity-60',
      )}
    >
      <textarea
        ref={inputRef}
        rows={2}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        // Enter-to-send is the contract every chat box already taught, so the
        // reminder is a tooltip rather than a permanent line in a 280px pane.
        title={t('ai.composerHint')}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            onSubmit();
          }
        }}
        className="block w-full resize-none bg-transparent px-1 py-0.5 text-[12.5px] leading-relaxed outline-none placeholder:text-nb-text-3"
      />
      <div className="mt-1 flex items-center justify-end gap-1.5">
        {scope && <div className="-ml-0.5 mr-auto flex min-w-0">{scope}</div>}
        <AiStatusPill feature={feature} modelOnly className="min-w-0" />
        <AiDisclosureButton />
        <GlassButton
          size="sm"
          variant={busy ? 'default' : 'accent'}
          aria-label={busy ? stopLabel : submitLabel}
          title={busy ? stopLabel : submitLabel}
          disabled={!busy && (!value.trim() || disabled)}
          onClick={() => (busy ? onStop() : onSubmit())}
          className="size-7 shrink-0 rounded-full px-0"
        >
          {busy ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
        </GlassButton>
      </div>
    </div>
  );
}
