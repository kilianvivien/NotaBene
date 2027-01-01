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
import { Bot, Loader2, Send, Sparkles, Square, type LucideIcon } from 'lucide-react';
import { useEffect, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton } from '@/components/glass';
import type { AiFeature } from '@/lib/ai';
import { cn } from '@/lib/utils/cn';
import { AiDisclosureButton } from './AiDisclosure';
import { AiStatusPill } from './AiStatusPill';
import { useAiAvailability } from './useAiAvailability';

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
      className={cn('nb-capsule inline-flex gap-0.5 p-0.5', className)}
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
              'inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-medium',
              'transition-colors duration-[var(--nb-t-fast)]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
              'disabled:cursor-not-allowed disabled:opacity-50',
              on
                ? 'bg-[var(--nb-accent-soft)] text-nb-text'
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
 * What a half of the tab is, before anything has happened in it: its title,
 * and nothing more. It carried four facts about how each half works — a
 * numbered grid, then a run of dotted items — and both were read once and
 * then skipped; the starter cards below already say what it can do, and the
 * composer's controls say what it will read.
 */
export function PanelIntro({ title }: { title: string }) {
  return <p className="text-[13px] font-semibold leading-snug">{title}</p>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="text-[12px] font-semibold text-nb-text-2">{children}</p>;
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
  compact,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  compact?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={compact ? description : undefined}
      onClick={onClick}
      className={cn(
        'flex gap-2 border px-3 py-2 text-left',
        compact
          ? 'max-w-full items-center rounded-full'
          : 'w-full items-start rounded-xl',
        'border-[var(--nb-divider)] bg-[var(--nb-control-surface)]',
        'transition-[background-color,border-color,transform] duration-[var(--nb-t-fast)]',
        'hover:border-[color-mix(in_srgb,var(--nb-accent)_45%,var(--nb-divider))] hover:bg-[var(--nb-hover)] active:scale-[0.99]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]',
        'disabled:pointer-events-none disabled:opacity-55',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'grid shrink-0 place-items-center text-[var(--nb-accent)]',
          !compact && 'size-7 rounded-full bg-[var(--nb-accent-soft)]',
        )}
      >
        <Icon size={14} />
      </span>
      <span className="min-w-0">
        <span className="block text-[12px] font-semibold leading-snug text-nb-text">
          {title}
        </span>
        <span
          className={
            compact ? 'sr-only' : 'mt-0.5 block text-[11px] leading-snug text-nb-text-2'
          }
        >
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
  queues = false,
  placeholder,
  label,
  submitLabel,
  stopLabel,
  scope,
  options,
  onChange,
  onSubmit,
  onStop,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Which of the student's providers answers. Left out for their own agent,
   * which uses none of them. */
  feature?: AiFeature;
  value: string;
  disabled: boolean;
  /** Working: the send button becomes the stop button. */
  busy?: boolean;
  /** What is sent while working waits its turn, so both buttons are there. */
  queues?: boolean;
  placeholder: string;
  label: string;
  submitLabel: string;
  stopLabel: string;
  scope?: ReactNode;
  /** Small icon controls that ride beside the scope, such as Ask's knowledge
   * switch. Like the scope, they only appear once something can be sent. */
  options?: ReactNode;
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

  // Unconfigured, nothing can be sent, so what it would read is not yet a
  // question: the footer's one line goes to the way in instead, and the scope
  // comes back with the provider. Two controls that each need their words whole
  // ("Cette note", "Connecter un fournisseur") never share 240px.
  const provider = useAiAvailability(feature ?? 'agent').available;
  const connected = !feature || provider;
  const stops = busy && !queues;
  const showScope = (scope !== undefined || !!options) && (connected || busy);

  return (
    <div
      className={cn(
        'rounded-[18px] border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2 pb-2 pt-1.5 shadow-[var(--nb-control-rim)]',
        'transition-[border-color,box-shadow] duration-[var(--nb-t-fast)]',
        'focus-within:border-[var(--nb-accent)] focus-within:shadow-[0_0_0_3px_var(--nb-accent-ring)]',
      )}
    >
      <textarea
        ref={inputRef}
        // One line until there is more to hold — the box grows as it is typed
        // into, so an empty composer does not spend a second line on nothing.
        rows={1}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        aria-label={label}
        // Enter-to-send is the contract every chat box already taught, so the
        // reminder is a tooltip rather than a permanent line in a 280px pane.
        title={t('ai.composerHint')}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Return also ends a composed accent, and WebKit reports that one
          // after the composition, as key 229.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            onSubmit();
          }
        }}
        className="block w-full resize-none bg-transparent px-1 py-1 text-[12.5px] leading-relaxed outline-none placeholder:text-nb-text-3 disabled:cursor-not-allowed"
      />
      <div className="mt-0.5 flex items-center gap-1.5">
        {showScope && (
          <div className="-ml-0.5 flex shrink-0 items-center gap-0.5">
            {scope}
            {options}
          </div>
        )}
        <div
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1',
            showScope ? 'justify-end' : 'justify-start',
          )}
        >
          {/* Connected, the provider is a detail you check, so it is the
              glyph with the model in its tooltip; unconnected it stays in
              words, because then it is the way in. */}
          {feature && (
            <>
              <AiStatusPill feature={feature} compact className="min-w-0" />
              <AiDisclosureButton />
            </>
          )}
        </div>
        {queues && busy && (
          <GlassButton
            size="sm"
            aria-label={stopLabel}
            title={stopLabel}
            onClick={onStop}
            className="size-7 shrink-0 rounded-full px-0"
          >
            <Square size={10} fill="currentColor" aria-hidden />
          </GlassButton>
        )}
        <GlassButton
          size="sm"
          variant={stops ? 'default' : 'accent'}
          aria-label={stops ? stopLabel : submitLabel}
          title={stops ? stopLabel : submitLabel}
          disabled={!stops && (!value.trim() || disabled)}
          onClick={() => (stops ? onStop() : onSubmit())}
          className="size-7 shrink-0 rounded-full px-0 transition-[background-color,opacity,transform] active:scale-95"
        >
          {stops ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
        </GlassButton>
      </div>
    </div>
  );
}
