/**
 * What the agent may reach, and the control that says so. Both agents use it,
 * so that *This note* means the same to either.
 */
import { useTranslation } from 'react-i18next';
import { GlassPopupButton } from '@/components/glass';
import type { AskScope } from '@/lib/ai';
import type { AgentScope } from '@/lib/schema';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useUiStore } from '@/lib/state/uiStore';
import { SCOPE_ICONS } from './scopeIcons';

export function useAgentScope(
  noteId: string | null,
  { disabled, onChange }: { disabled?: boolean; onChange?(scope: AskScope): void } = {},
) {
  const { t } = useTranslation();
  const courseId = useEditorStore((state) => state.note?.courseId ?? null);
  const selection = useUiStore((state) => state.multiSelection);
  const scope = useAiStore((state) => state.askScope);
  const setScope = useAiStore((state) => state.setAskScope);
  const selected = selection.length > 1 ? selection : null;

  /**
   * What the run will *actually* be scoped to.
   *
   * The scope control is shared with Ask, where "this note" always means
   * something because Ask cannot open without a note. The agent can — the
   * shortcut works from an empty editor — and a popup reading "This note" over
   * a run the executor would widen to the whole library is the one lie this
   * surface must not tell. Both the control and the request read this.
   */
  // `linked` is Ask's alone — a reading scope. For a run that edits, it means
  // the note it started from.
  const asked: AskScope = scope === 'linked' ? 'note' : scope;
  const effective: AskScope =
    (asked === 'note' && !noteId && !selected) || (asked === 'course' && !courseId)
      ? 'library'
      : asked;

  // The scope belongs to the job being written, so it sits in the composer.
  const control = (
    <GlassPopupButton<AskScope>
      label={t('agent.scope')}
      value={effective}
      onChange={(next) => {
        setScope(next);
        onChange?.(next);
      }}
      disabled={disabled}
      icon={SCOPE_ICONS[effective]}
      className="shrink"
      options={[
        {
          value: 'note',
          // "This note" widens to the bulk selection when there is one, the
          // way every other action in the app already does.
          label: selected
            ? t('agent.scopeSelection', { count: selected.length })
            : t('ai.askScopeNote'),
          disabled: !noteId && !selected,
        },
        {
          value: 'course',
          label: t('ai.askScopeCourse'),
          disabled: !courseId,
          title: courseId ? undefined : t('ai.askScopeCourseDisabled'),
        },
        { value: 'library', label: t('ai.askScopeLibrary') },
      ]}
    />
  );

  return { scope: agentScope(effective, noteId, selected, courseId), control };
}

/** Which notes the run may touch. The three-way Ask scope maps onto the agent's
 * own scopes; a bulk selection takes over "this note" because that is what the
 * student has in front of them. */
function agentScope(
  scope: AskScope,
  noteId: string | null,
  selected: string[] | null,
  courseId: string | null,
): AgentScope {
  if (scope === 'library') return { kind: 'library' };
  if (scope === 'course' && courseId) return { kind: 'course', courseId };
  const noteIds = selected ?? (noteId ? [noteId] : []);
  return noteIds.length ? { kind: 'selection', noteIds } : { kind: 'library' };
}
