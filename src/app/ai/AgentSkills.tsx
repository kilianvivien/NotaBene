/**
 * The agent's skills (plan §5 item 6), as the panel offers them: a card per
 * skill that says what it does, and — once picked — what it will do, the one
 * or two answers it needs, and Start.
 *
 * Asking happens here, before anything is sent: a skill's plan is fixed, so a
 * question the model would ask mid-run (which course? when is the exam?) is
 * one the student can answer in a field instead.
 */
import { ArrowLeft, Loader2, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton, GlassDateField, GlassSelect } from '@/components/glass';
import {
  examDayLabel,
  skillPlan,
  type AgentSkillId,
  SKILL_NEEDS,
} from '@/lib/ai/agentSkills';
import { planNeedsReview } from '@/lib/commands/agentCommands';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { localDay } from '@/lib/utils/calendar';
import { Eyebrow, StarterCard } from './AiPanelParts';
import { SKILL_ICONS } from './skillIcons';

export interface SkillStart {
  skill: AgentSkillId;
  noteId?: string;
  courseId?: string;
  examDate?: string;
}

/** The skill cards. A skill that cannot start here says why, in place. */
export function SkillCards({
  skills,
  noteId,
  disabled,
  onPick,
}: {
  skills: readonly AgentSkillId[];
  noteId: string | null;
  disabled: boolean;
  onPick(skill: AgentSkillId): void;
}) {
  const { t } = useTranslation();
  return (
    <ul className="flex flex-col gap-1.5" aria-label={t('agent.skills.heading')}>
      {skills.map((skill) => {
        const needsNote = SKILL_NEEDS[skill].includes('note') && !noteId;
        return (
          <li key={skill}>
            <StarterCard
              icon={SKILL_ICONS[skill]}
              title={t(`agent.skills.${skill}.name`)}
              description={
                needsNote
                  ? t(`agent.skills.${skill}.needsNote`)
                  : t(`agent.skills.${skill}.description`)
              }
              disabled={disabled || needsNote}
              onClick={() => onPick(skill)}
            />
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A picked skill, before it starts: its steps as the plan will state them,
 * the inputs it needs, and whether the student will see the plan first.
 */
export function SkillSetup({
  skill,
  noteId,
  noteTitle,
  courseId: initialCourseId,
  disabled,
  starting,
  ownAgent,
  onBack,
  onStart,
}: {
  skill: AgentSkillId;
  noteId: string | null;
  noteTitle: string;
  courseId: string | null;
  disabled: boolean;
  starting: boolean;
  /** The name of the student's own agent, which has no plan to review. */
  ownAgent?: string;
  onBack(): void;
  onStart(start: SkillStart): void;
}) {
  const { t, i18n } = useTranslation();
  const courses = useLibraryStore((state) => state.courses);
  const reviewSetting = useSettingsStore((state) => state.settings.agentReview);
  const needs = SKILL_NEEDS[skill];
  const [courseId, setCourseId] = useState<string>(
    initialCourseId ?? (courses.length === 1 ? courses[0]!.id : ''),
  );
  const [examDate, setExamDate] = useState<string | null>(null);
  const Icon = SKILL_ICONS[skill];
  const course = courses.find((entry) => entry.id === courseId);
  const today = localDay(new Date());
  const examDay = examDate ? localDay(new Date(examDate)) : undefined;

  // The plan exactly as the run will word it, and the rule that decides
  // whether the student sees it before it runs.
  const plan = useMemo(
    () =>
      skillPlan(
        skill,
        {
          note: noteId ? { id: noteId, title: noteTitle } : undefined,
          course: course ? { id: course.id, name: course.name } : { id: '', name: '…' },
          examDate: examDay,
          examLabel: examDay ? examDayLabel(examDay, i18n.language) : undefined,
          today,
        },
        (key, values) => t(key, values),
      ),
    [skill, noteId, noteTitle, course, examDay, today, t, i18n.language],
  );
  const steps = plan.steps;
  const reviewed =
    !ownAgent && planNeedsReview({ ...plan, noteReferences: [] }, reviewSetting);
  const ready =
    (!needs.includes('course') || !!course) &&
    (!needs.includes('examDate') || (!!examDay && examDay > today)) &&
    (!needs.includes('note') || !!noteId);

  // Land on the first thing to answer — the course, else Start — so picking a
  // skill from the keyboard carries straight on. Escape is Back.
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    sectionRef.current
      ?.querySelector<HTMLElement>('select, [aria-haspopup="dialog"], [data-skill-start]')
      ?.focus();
  }, []);

  return (
    <section
      ref={sectionRef}
      aria-label={t(`agent.skills.${skill}.name`)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
      className="rounded-nb-sm border border-[var(--nb-divider)] bg-[var(--nb-paper)] px-3 pb-3 pt-2"
    >
      <button
        type="button"
        onClick={onBack}
        className="-ml-1 inline-flex items-center gap-1 rounded-full px-1 py-0.5 text-[11px] text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text-2"
      >
        <ArrowLeft size={11} aria-hidden />
        {t('agent.skills.back')}
      </button>

      <div className="mt-1.5 flex items-start gap-2.5">
        <span
          aria-hidden
          className="grid size-8 shrink-0 place-items-center rounded-nb-xs bg-[var(--nb-accent-soft)] text-[var(--nb-accent)]"
        >
          <Icon size={15} />
        </span>
        <div className="min-w-0">
          <h3 className="text-[13px] font-semibold leading-snug">
            {t(`agent.skills.${skill}.name`)}
          </h3>
          <p className="mt-0.5 text-[11px] leading-snug text-nb-text-3">
            {skill === 'afterLecture'
              ? `“${noteTitle}”`
              : t(`agent.skills.${skill}.description`)}
          </p>
        </div>
      </div>

      {(needs.includes('course') || needs.includes('examDate')) && (
        <div className="mt-3 flex flex-col gap-2">
          {needs.includes('course') && (
            <label className="flex flex-col gap-1 text-[11px] font-medium text-nb-text-2">
              {t('agent.skills.course')}
              <GlassSelect
                label={t('agent.skills.course')}
                size="sm"
                value={courseId}
                disabled={!courses.length}
                onChange={(event) => setCourseId(event.target.value)}
              >
                <option value="" disabled>
                  {courses.length
                    ? t('agent.skills.chooseCourse')
                    : t('agent.skills.noCourses')}
                </option>
                {courses.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </GlassSelect>
            </label>
          )}
          {needs.includes('examDate') && (
            <div className="flex flex-col gap-1 text-[11px] font-medium text-nb-text-2">
              <span>{t('agent.skills.examDate')}</span>
              <GlassDateField
                label={t('agent.skills.examDate')}
                size="sm"
                value={examDate}
                showQuickChips={false}
                onChange={setExamDate}
              />
              {examDay && examDay <= today && (
                <span className="font-normal text-[var(--nb-danger)]">
                  {t('agent.skills.missing.examPast')}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      <div className="mt-3">
        <Eyebrow>{t('agent.skills.willDo')}</Eyebrow>
      </div>
      <ol className="mt-1 space-y-1">
        {steps.map((step, index) => (
          <li
            key={index}
            className="flex gap-1.5 text-[11.5px] leading-relaxed text-nb-text-2"
          >
            <span className="mt-[3px] grid size-[15px] shrink-0 place-items-center rounded-full bg-[var(--nb-hover)] text-[9px] text-nb-text-3">
              {index + 1}
            </span>
            <span className="min-w-0">{step.description}</span>
          </li>
        ))}
      </ol>

      <p className="mt-2.5 rounded-nb-xs bg-[var(--nb-inset-surface)] px-2 py-1.5 text-[10.5px] leading-relaxed text-nb-text-3">
        {ownAgent
          ? t('ownAgent.chat.skillHint', { name: ownAgent })
          : t(reviewed ? 'agent.skills.reviewFirst' : 'agent.skills.runsAtOnce')}
      </p>

      <GlassButton
        size="sm"
        variant="accent"
        data-skill-start
        aria-label={t('agent.skills.startNamed', {
          name: t(`agent.skills.${skill}.name`),
        })}
        disabled={disabled || starting || !ready}
        onClick={() =>
          onStart({
            skill,
            noteId: needs.includes('note') ? (noteId ?? undefined) : undefined,
            courseId: needs.includes('course') ? courseId : undefined,
            examDate: examDay,
          })
        }
        className="mt-2.5 w-full justify-center"
      >
        {starting ? (
          <Loader2 size={11} className="animate-spin" />
        ) : (
          <Sparkles size={11} aria-hidden />
        )}
        {t(reviewed ? 'agent.skills.startReview' : 'agent.skills.start')}
      </GlassButton>
    </section>
  );
}
