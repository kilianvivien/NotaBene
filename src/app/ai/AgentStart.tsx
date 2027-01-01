/** What the agent can be given to do, before anything was asked. Both agents
 * offer the same list. */
import { CornerDownRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AgentSkillId } from '@/lib/ai/agentSkills';
import { cn } from '@/lib/utils/cn';
import { SkillCards } from './AgentSkills';
import { Eyebrow, PanelIntro } from './AiPanelParts';

/** What is worth offering, per view. A student looking at their to-do list is
 * not there to file notes into courses, and an example of work they did not
 * come to do reads as a feature that does not know where it is. The skills
 * (plan §5 item 6) took the place of the typed "tidy" starter. */
const SKILLS = ['afterLecture', 'prepareExam', 'tidyCourse'] as const;
const TASK_SKILLS = ['prepareExam'] as const;
const SUGGESTIONS = ['recap', 'tag'] as const;
const TASK_SUGGESTIONS = ['plan', 'catchUp', 'fromNotes'] as const;

export function AgentStart({
  disabled,
  taskContext,
  noteId,
  onPickSkill,
  onPick,
}: {
  disabled: boolean;
  /** The Tasks view, where the work in front of the student is a deadline. */
  taskContext: boolean;
  noteId: string | null;
  onPickSkill(skill: AgentSkillId): void;
  onPick(instruction: string): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-3.5 px-0.5 pt-1">
      <PanelIntro title={t('agent.emptyTitle')} />

      <section>
        <Eyebrow>{t('agent.skills.heading')}</Eyebrow>
        <div className="mt-1.5">
          <SkillCards
            skills={taskContext ? TASK_SKILLS : SKILLS}
            noteId={noteId}
            disabled={disabled}
            onPick={onPickSkill}
          />
        </div>
      </section>

      <section>
        <Eyebrow>{t('agent.skills.orType')}</Eyebrow>
        <ul className="mt-1 flex flex-col">
          {(taskContext ? TASK_SUGGESTIONS : SUGGESTIONS).map((key) => {
            const suggestion = t(`agent.suggestion_${key}`);
            return (
              <li key={key}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => onPick(suggestion)}
                  className={cn(
                    'flex w-full items-start gap-1.5 rounded-nb-xs px-1.5 py-1 text-left',
                    'text-[11.5px] leading-snug text-nb-text-2',
                    'transition-colors duration-[var(--nb-t-fast)]',
                    'hover:bg-[var(--nb-hover)] hover:text-nb-text',
                    'disabled:pointer-events-none disabled:opacity-50',
                  )}
                >
                  <CornerDownRight
                    size={11}
                    aria-hidden
                    className="mt-[2px] shrink-0 text-nb-text-3"
                  />
                  {suggestion}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
