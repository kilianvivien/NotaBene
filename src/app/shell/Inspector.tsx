import {
  ArrowRight,
  ChevronRight,
  FileText,
  History,
  Info,
  ListChecks,
  ListTree,
  ListTodo,
  Link2,
  Paperclip,
  Plus,
  RotateCcw,
  Sparkles,
  Unlink,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { GlassButton, GlassSelect } from '@/components/glass';
import { useAttachmentStore } from '@/lib/state/attachmentStore';
import { AttachmentPanel } from '@/editor/attachments/AttachmentPanel';
import { library } from '@/lib/adapters';
import {
  ensureTagCommand,
  findRelatedCommand,
  linkMentionCommand,
  listUnlinkedMentionsCommand,
  restoreSnapshotCommand,
  updateNoteCommand,
} from '@/lib/commands';
import type { RelatedNote } from '@/lib/related/related';
import { notRelatedTo, refusePair } from '@/lib/refusals/refusals';
import { compareDocuments } from '@/lib/history/comparison';
import { docWords } from '@/lib/notes/docText';
import { tagLabel, tagQuery } from '@/lib/notes/tagLabel';
import {
  TAG_NAMESPACES,
  type Backlink,
  type Snapshot,
  type Tag as NoteTag,
  type UnlinkedMention,
} from '@/lib/schema';
import { useAiStore } from '@/lib/state/aiStore';
import { useEditorStore } from '@/lib/state/editorStore';
import { useLibraryAccessStore } from '@/lib/state/libraryAccessStore';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { useUiStore } from '@/lib/state/uiStore';
import { formatTimestamp } from '@/lib/utils/timestamp';
import { parseImportKey } from '@/lib/import/provenance';
import { NoteTasksPanel } from '@/app/tasks/NoteTasksPanel';
import { TaskInspector } from '@/app/tasks/TaskInspector';
import { useReviewStore } from '@/lib/state/reviewStore';
import { isDemo } from '@/lib/platform/demo';

type VisibleTab = 'info' | 'versions' | 'links' | 'tasks' | 'ai' | 'review';

// The assistant and the review: their code waits until the tab is opened.
const AskPanel = lazy(() =>
  import('@/app/ai/AskPanel').then((m) => ({ default: m.AskPanel })),
);
const AgentPanel = lazy(() =>
  import('@/app/ai/AgentPanel').then((m) => ({ default: m.AgentPanel })),
);
const ReviewPanel = lazy(() =>
  import('@/app/recording/ReviewPanel').then((m) => ({ default: m.ReviewPanel })),
);

/**
 * The pane on the right, about whatever the window is currently about.
 *
 * It follows the view rather than the editor. That distinction is the whole
 * reason this comment exists: the inspector used to read `editorStore.note`
 * unconditionally, so opening the Tasks view left it showing the note last
 * opened — or, on a fresh launch, telling a student who is looking at a task to
 * select a note. In the Tasks view the subject is the selected task, and the
 * split with the centre column is the same one notes get: the page is what the
 * thing is, this is everything about it.
 */
export function Inspector() {
  const { t } = useTranslation();
  // The id alone: each tab reads what it shows, and this frame has nothing to
  // redraw while the student types.
  const noteId = useEditorStore((state) => state.note?.id ?? null);
  // Trash's task half puts a task in the centre column, so the inspector beside
  // it must be the task's, not an empty note's.
  const showingTasks = useUiStore(
    (state) =>
      state.view.kind === 'tasks' ||
      (state.view.kind === 'trash' && state.trashTab === 'tasks'),
  );
  const tab = useUiStore((state) => state.inspectorTab);
  const setTab = useUiStore((state) => state.setInspectorTab);
  const tools = useRef<HTMLDivElement>(null);
  const [linksFirst, setLinksFirst] = useState(false);

  function navigate(value: VisibleTab, backlinks = false) {
    setLinksFirst(backlinks);
    setTab(value);
    tools.current?.querySelector<HTMLButtonElement>(`[data-pane="${value}"]`)?.focus();
  }

  const agentMode = useAiStore((state) => state.agentMode);
  // The Review tab exists only while the open note has a review to answer.
  const reviewing = useReviewStore(
    (state) => state.status !== 'idle' && noteId !== null && state.noteId === noteId,
  );
  const readOnly = useLibraryAccessStore((state) => state.status?.readOnly === true);
  const allTabs: { value: VisibleTab; label: string; icon: LucideIcon }[] = showingTasks
    ? [
        { value: 'info', label: t('tasks.title'), icon: ListTodo },
        { value: 'ai', label: t('agent.title'), icon: Sparkles },
      ]
    : [
        { value: 'info', label: t('inspector.info'), icon: Info },
        { value: 'versions', label: t('inspector.versions'), icon: History },
        { value: 'links', label: t('inspector.links'), icon: Paperclip },
        { value: 'tasks', label: t('tasks.title'), icon: ListTodo },
        { value: 'ai', label: t('ai.ask'), icon: Sparkles },
      ];
  const tabs = isDemo ? allTabs.filter((item) => item.value !== 'ai') : allTabs;
  if (reviewing && !showingTasks) {
    tabs.push({ value: 'review', label: t('review.title'), icon: ListChecks });
  }
  // A note-only pane can be left selected when switching to the Tasks view.
  const active = tabs.find((item) => item.value === tab) ?? tabs[0]!;
  const shownTab = active.value;

  return (
    <aside aria-label={t('inspector.details')} className="flex h-full w-full flex-col">
      <div
        ref={tools}
        role="radiogroup"
        aria-label={t('inspector.details')}
        className="nb-inspector-tools nb-capsule"
      >
        {tabs.map(({ value, label, icon: Icon }, index) => (
          <button
            key={value}
            type="button"
            role="radio"
            data-pane={value}
            aria-label={label}
            title={label}
            aria-checked={shownTab === value}
            tabIndex={shownTab === value ? 0 : -1}
            onClick={() => navigate(value)}
            onKeyDown={(event) => {
              const step =
                event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                  ? -1
                  : event.key === 'ArrowRight' || event.key === 'ArrowDown'
                    ? 1
                    : 0;
              if (!step || event.metaKey || event.altKey || event.ctrlKey) return;
              event.preventDefault();
              const next = (index + step + tabs.length) % tabs.length;
              navigate(tabs[next]!.value);
            }}
          >
            <Icon size={16} aria-hidden />
          </button>
        ))}
      </div>
      {/* Keyed on the tab, not the note: a tab change is a change of subject
          and eases in, while moving between notes on the same tab keeps the
          pane still under the student's eye. */}
      <div
        key={`${showingTasks ? 'task' : 'note'}-${shownTab}-${agentMode}`}
        className="nb-inspector-swap flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3 [overflow-wrap:anywhere]"
      >
        {shownTab !== 'ai' && (
          <h2 className="mb-2.5 px-1 text-[15px] font-semibold">{active.label}</h2>
        )}
        <Suspense fallback={<ReadSkeleton />}>
          {showingTasks ? (
            // The AI tab in this view *is* the agent, whatever mode the note side
            // was left in: Ask is about the note you are reading, and there is
            // none here. An explanation of what is unavailable is not a panel.
            shownTab === 'ai' ? (
              <AgentPanel noteId={null} agentOnly />
            ) : (
              <TaskInspector />
            )
          ) : /* The agent is the one panel that works without an open note: its
             scope can be the whole library, and the shortcut that opens this
             tab is reachable from an empty editor. */
          shownTab === 'ai' && agentMode ? (
            <AgentPanel noteId={noteId} />
          ) : !noteId ? (
            <PaneEmpty icon={FileText}>{t('editor.noSelection')}</PaneEmpty>
          ) : shownTab === 'ai' ? (
            <AskPanel noteId={noteId} />
          ) : shownTab === 'review' ? (
            <ReviewPanel readOnly={readOnly} />
          ) : shownTab === 'tasks' ? (
            <NoteTasksPanel noteId={noteId} />
          ) : shownTab === 'links' ? (
            <LinksPanel noteId={noteId} linksFirst={linksFirst} />
          ) : shownTab === 'versions' ? (
            <VersionsPanel key={noteId} noteId={noteId} />
          ) : (
            <InfoPanel key={noteId} navigate={navigate} />
          )}
        </Suspense>
      </div>
    </aside>
  );
}

/**
 * A whole tab with nothing in it yet. Centred with a quiet glyph, as a macOS
 * source list says it, rather than a stray caption pinned under the tabs.
 */
function PaneEmpty({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 pb-10 text-center">
      <span
        aria-hidden
        className="grid size-9 place-items-center rounded-full bg-[var(--nb-inset-surface)] text-nb-text-3"
      >
        <Icon size={16} />
      </span>
      <p className="text-[12px] leading-snug text-nb-text-3">{children}</p>
    </div>
  );
}

function VersionsPanel({ noteId }: { noteId: string }) {
  const { t, i18n } = useTranslation();
  const current = useEditorStore((state) => state.note);
  const [snapshots, setSnapshots] = useState<Omit<Snapshot, 'doc'>[] | null>(null);
  const [selected, setSelected] = useState<Snapshot | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let active = true;
    void library.listSnapshots(noteId).then((entries) => {
      if (active) {
        setSnapshots(entries);
        const requested = useUiStore.getState().requestedSnapshotId;
        const initial = entries.find((entry) => entry.id === requested) ?? entries[0];
        if (initial) {
          void library.getSnapshot(initial.id).then((snapshot) => {
            if (active) setSelected(snapshot);
          });
        } else {
          setSelected(null);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [noteId]);

  async function choose(id: string) {
    useUiStore.getState().requestVersionSnapshot(null);
    setSelected(await library.getSnapshot(id));
  }

  async function restore() {
    if (!selected) return;
    setRestoring(true);
    const result = await restoreSnapshotCommand(selected.id);
    if (result.ok) {
      await useEditorStore.getState().openNote(noteId);
      setSnapshots(await library.listSnapshots(noteId));
    }
    setRestoring(false);
  }

  if (!snapshots) return <ReadSkeleton />;
  if (!snapshots.length) {
    return <PaneEmpty icon={History}>{t('versions.empty')}</PaneEmpty>;
  }

  return (
    <div className="space-y-3">
      <GlassSelect
        label={t('inspector.versions')}
        size="sm"
        className="nb-capsule w-full px-2 [&_select]:rounded-full"
        variant="plain"
        value={selected?.id ?? ''}
        onChange={(event) => void choose(event.target.value)}
      >
        {snapshots.map((snapshot) => (
          <option key={snapshot.id} value={snapshot.id}>
            {new Date(snapshot.createdAt).toLocaleString(i18n.language)} ·{' '}
            {t(`versions.cause.${snapshot.cause}`)}
          </option>
        ))}
      </GlassSelect>
      {selected && current && (
        <VersionComparison
          savedTitle={selected.title}
          currentTitle={current.title}
          savedDoc={selected.doc}
          currentDoc={current.doc}
        />
      )}
      <GlassButton
        size="sm"
        variant="accent"
        disabled={!selected || restoring}
        onClick={() => void restore()}
      >
        <RotateCcw size={12} />
        {restoring ? t('versions.restoring') : t('versions.restore')}
      </GlassButton>
    </div>
  );
}

function VersionComparison({
  savedTitle,
  currentTitle,
  savedDoc,
  currentDoc,
}: {
  savedTitle: string;
  currentTitle: string;
  savedDoc: Snapshot['doc'];
  currentDoc: Snapshot['doc'];
}) {
  const { t } = useTranslation();
  const comparison = compareDocuments(savedDoc, currentDoc);
  const direction =
    comparison.delta.words > 0
      ? 'longer'
      : comparison.delta.words < 0
        ? 'shorter'
        : 'sameLength';
  const stats = [
    {
      label: t('versions.words'),
      saved: comparison.saved.words,
      current: comparison.current.words,
      delta: comparison.delta.words,
    },
    {
      label: t('versions.characters'),
      saved: comparison.saved.characters,
      current: comparison.current.characters,
      delta: comparison.delta.characters,
    },
    {
      label: t('versions.sections'),
      saved: comparison.saved.sections,
      current: comparison.current.sections,
      delta: comparison.delta.sections,
    },
  ];

  return (
    <section className="nb-inspector-group p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <p className="text-[12px] font-semibold text-nb-text-2">
          {t('versions.overview')}
        </p>
        <span
          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
            comparison.delta.words === 0
              ? 'bg-[var(--nb-hover)] text-nb-text-2'
              : comparison.delta.words > 0
                ? 'bg-[color-mix(in_srgb,var(--nb-success)_12%,transparent)] text-[var(--nb-success)]'
                : 'bg-[color-mix(in_srgb,var(--nb-warn)_12%,transparent)] text-[var(--nb-warn)]'
          }`}
        >
          {t(`versions.${direction}`, {
            percent: Math.abs(comparison.delta.wordPercent),
          })}
        </span>
      </div>

      <div className="mt-3 border-t border-[var(--nb-divider)] pt-2">
        <p className="text-[11px] text-nb-text-2">
          {savedTitle === currentTitle ? t('versions.title') : t('versions.titleChanged')}
        </p>
        {savedTitle === currentTitle ? (
          <p className="mt-1 text-[12px] font-semibold">{currentTitle}</p>
        ) : (
          <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5 text-[11px]">
            <span className="line-clamp-2 text-nb-text-3">{savedTitle}</span>
            <ArrowRight size={11} className="text-nb-text-3" aria-hidden />
            <span className="line-clamp-2 font-medium">{currentTitle}</span>
          </div>
        )}
      </div>

      <dl className="mt-3 divide-y divide-[var(--nb-divider)]">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-1.5 py-1.5 text-[11px]"
          >
            <dt className="text-nb-text-3">{stat.label}</dt>
            <dd className="tabular-nums text-nb-text-3">{stat.saved}</dd>
            <ArrowRight size={10} className="text-nb-text-3" aria-hidden />
            <dd className="min-w-[4.5rem] text-right tabular-nums">
              <span className="font-medium">{stat.current}</span>
              {stat.delta !== 0 && (
                <span
                  className={
                    stat.delta > 0
                      ? 'ml-1 text-[var(--nb-success)]'
                      : 'ml-1 text-[var(--nb-warn)]'
                  }
                >
                  {stat.delta > 0 ? '+' : ''}
                  {stat.delta}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-3">
        <h3 className="flex items-center gap-1.5 text-[11px] font-medium text-nb-text-2">
          <ListTree size={12} aria-hidden />
          {t('versions.outline')}
        </h3>
        {comparison.outline.length ? (
          <ul className="mt-1.5 max-h-40 space-y-0.5 overflow-y-auto">
            {comparison.outline.map((entry, index) => (
              <li
                key={`${entry.level}-${entry.text}-${index}`}
                className="flex items-start gap-1.5 rounded-nb-xs px-1.5 py-1 text-[11px]"
                style={{ paddingLeft: `${6 + (entry.level - 1) * 7}px` }}
              >
                <span
                  aria-label={t(`versions.${entry.status}`)}
                  className={
                    entry.status === 'added'
                      ? 'text-[var(--nb-success)]'
                      : entry.status === 'removed'
                        ? 'text-[var(--nb-warn)]'
                        : 'text-nb-text-3'
                  }
                >
                  {entry.status === 'added'
                    ? '+'
                    : entry.status === 'removed'
                      ? '−'
                      : '•'}
                </span>
                <span
                  className={
                    entry.status === 'removed'
                      ? 'line-through text-nb-text-3'
                      : 'text-nb-text-2'
                  }
                >
                  {entry.text}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-[11px] text-nb-text-3">{t('versions.noSections')}</p>
        )}
      </div>
    </section>
  );
}

function InfoPanel({
  navigate,
}: {
  navigate(tab: VisibleTab, backlinks?: boolean): void;
}) {
  const { t, i18n } = useTranslation();
  const note = useEditorStore((state) => state.note)!;
  const courses = useLibraryStore((state) => state.courses);
  const sectionsByCourse = useLibraryStore((state) => state.sections);
  const sections = note.courseId ? (sectionsByCourse[note.courseId] ?? []) : [];
  const refreshSections = useLibraryStore((state) => state.refreshSections);
  // CollapsiblePane stays mounted even when the inspector is hidden.
  const visible = useUiStore((state) => state.inspectorVisible);
  const revision = useAttachmentStore((state) => state.revision);
  // An autosave moves the note's date every few seconds but keeps a version
  // only now and then, so it does not by itself ask for the list again.
  const versions = useEditorStore((state) =>
    state.note?.updatedAt === state.lastSavedAt
      ? `${state.lastSnapshotAt} ${state.lastAgentChange?.after.updatedAt}`
      : state.note?.updatedAt,
  );
  const [versionCount, setVersionCount] = useState<number>();
  const [attachmentCount, setAttachmentCount] = useState<number>();
  const [backlinkCount, setBacklinkCount] = useState<number>();

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void library.listAttachments(note.id).then((files) => {
      if (active) setAttachmentCount(files.length);
    });
    return () => {
      active = false;
    };
  }, [visible, note.id, revision]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void library.listBacklinks(note.id).then((links) => {
      if (active) setBacklinkCount(links.length);
    });
    return () => {
      active = false;
    };
  }, [visible, note.id]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    void library.listSnapshots(note.id).then((snapshots) => {
      if (active) setVersionCount(snapshots.length);
    });
    return () => {
      active = false;
    };
  }, [visible, note.id, versions]);

  useEffect(() => {
    if (visible && note.courseId) void refreshSections(note.courseId);
  }, [visible, note.courseId, refreshSections]);

  const origin = parseImportKey(note.importKey);
  const importedOn = note.importedAt
    ? new Date(note.importedAt).toLocaleDateString(i18n.language, {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })
    : '';
  // "Physics/Week 4.md (Obsidian), 3 October 2026" — what makes a migrated
  // library read as a library rather than the output of a converter.
  const provenance = origin
    ? t(
        origin.source === 'document'
          ? 'inspector.importedFromDocument'
          : origin.path
            ? 'inspector.importedFrom'
            : 'inspector.importedFromSource',
        {
          path: origin.path,
          source: t([
            `importSource.source.${origin.source}`,
            'inspector.importedUnknownSource',
          ]),
          date: importedOn,
        },
      ).replace(/,\s*$/, '')
    : null;

  async function updateLocation(courseId: string | null, sectionId: string | null) {
    await useEditorStore.getState().flush();
    const result = await updateNoteCommand({ noteId: note.id, courseId, sectionId });
    if (result.ok) await useEditorStore.getState().openNote(note.id);
  }

  return (
    <div className="nb-details-panel">
      <div className="nb-inspector-group nb-location">
        <label>
          {t('inspector.course')}
          <GlassSelect
            label={t('inspector.course')}
            size="sm"
            variant="plain"
            value={note.courseId ?? ''}
            onChange={(event) => void updateLocation(event.target.value || null, null)}
          >
            <option value="">{t('sidebar.inbox')}</option>
            {courses.map((course) => (
              <option key={course.id} value={course.id}>
                {course.icon} {course.name}
              </option>
            ))}
          </GlassSelect>
        </label>
        {note.courseId && (
          <label>
            {t('inspector.section')}
            <GlassSelect
              label={t('inspector.section')}
              size="sm"
              variant="plain"
              value={note.sectionId ?? ''}
              onChange={(event) =>
                void updateLocation(note.courseId, event.target.value || null)
              }
            >
              <option value="">—</option>
              {sections.map((section) => (
                <option key={section.id} value={section.id}>
                  {section.name}
                </option>
              ))}
            </GlassSelect>
          </label>
        )}
      </div>
      <dl>
        <div>
          <dt>{t('inspector.created')}</dt>
          <dd>{formatTimestamp(note.createdAt, i18n.language)}</dd>
        </div>
        <div>
          <dt>{t('inspector.modified')}</dt>
          <dd>{formatTimestamp(note.updatedAt, i18n.language)}</dd>
        </div>
        <div>
          <dt>{t('inspector.wordCount')}</dt>
          <dd className="tabular-nums">{docWords(note.doc)}</dd>
        </div>
        {provenance && (
          <div>
            <dt>{t('inspector.imported')}</dt>
            <dd className="break-words" title={note.importKey ?? undefined}>
              {provenance}
            </dd>
          </div>
        )}
      </dl>
      <section>
        <PaneHeading>{t('inspector.tags')}</PaneHeading>
        <TagsPanel />
      </section>
      <div className="nb-inspector-group">
        <DetailLink
          icon={History}
          label={t('inspector.versions')}
          count={versionCount}
          onClick={() => navigate('versions')}
        />
        <DetailLink
          icon={Paperclip}
          label={t('inspector.attachmentsHeading')}
          count={attachmentCount}
          onClick={() => navigate('links')}
        />
        <DetailLink
          icon={Link2}
          label={t('inspector.backlinksHeading')}
          count={backlinkCount}
          onClick={() => navigate('links', true)}
        />
      </div>
    </div>
  );
}

function DetailLink({
  icon: Icon,
  label,
  count,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  count: number | undefined;
  onClick(): void;
}) {
  return (
    <button type="button" className="nb-detail-link" onClick={onClick}>
      <Icon size={14} className="text-[var(--nb-accent)]" aria-hidden />
      {label}
      <span className="ml-auto tabular-nums text-nb-text-2">{count ?? '—'}</span>
      <ChevronRight size={12} aria-hidden className="text-nb-text-3" />
    </button>
  );
}

function TagsPanel() {
  const { t } = useTranslation();
  const note = useEditorStore((state) => state.note)!;
  const tags = useLibraryStore((state) => state.tags);
  const [value, setValue] = useState('');
  const selected = tags.filter((tag) => note.tagIds.includes(tag.id));

  async function apply(tagIds: string[]) {
    await useEditorStore.getState().flush();
    const result = await updateNoteCommand({ noteId: note.id, tagIds });
    if (result.ok) await useEditorStore.getState().openNote(note.id);
  }

  async function addTag() {
    const raw = value.trim();
    if (!raw) return;
    const separator = raw.indexOf(':');
    const namespace = separator > 0 ? raw.slice(0, separator) : null;
    const name = separator > 0 ? raw.slice(separator + 1) : raw;
    const known = tags.find(
      (tag) =>
        tagQuery(tag).localeCompare(raw, undefined, { sensitivity: 'accent' }) === 0,
    );
    let tag = known;
    if (!tag) {
      const created = await ensureTagCommand({
        name,
        namespace:
          namespace && (TAG_NAMESPACES as readonly string[]).includes(namespace)
            ? (namespace as NoteTag['namespace'])
            : null,
      });
      if (!created.ok) return;
      tag = created.value;
    }
    if (!note.tagIds.includes(tag.id)) {
      await apply([...note.tagIds, tag.id]);
    }
    setValue('');
  }

  return (
    <div>
      <div className="flex gap-1">
        <input
          list="notabene-tag-options"
          aria-label={t('organization.addTag')}
          className="h-7 min-w-0 flex-1 rounded-full border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-3 text-[12px] outline-none transition-[border-color,box-shadow] duration-[var(--nb-t-fast)] placeholder:text-nb-text-3 focus:border-[var(--nb-accent)] focus:shadow-[0_0_0_3px_var(--nb-accent-ring)]"
          value={value}
          placeholder={t('organization.addTag')}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void addTag();
            }
          }}
        />
        <GlassButton
          size="sm"
          disabled={!value.trim()}
          className="size-7 px-0"
          aria-label={t('organization.addTag')}
          onClick={() => void addTag()}
        >
          <Plus size={12} />
        </GlassButton>
        {/* The value is the storage form, because that is what the field
            parses and what search understands; the label beside it is the
            readable one, so the list is not a column of `type:summary`. */}
        <datalist id="notabene-tag-options">
          {tags.map((tag) => (
            <option key={tag.id} value={tagQuery(tag)}>
              {tagLabel(tag, t).full}
            </option>
          ))}
        </datalist>
      </div>
      <div className={selected.length ? 'mt-2.5 flex flex-wrap gap-1.5' : 'hidden'}>
        {selected.map((tag) => {
          const label = tagLabel(tag, t);
          return (
            <span
              key={tag.id}
              title={label.full}
              className="nb-chip-in inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-full bg-[var(--nb-control-surface)] shadow-[var(--nb-control-rim)] py-0.5 pl-2 pr-0.5 text-[12px] text-nb-text-2"
            >
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: tag.color }}
              />
              {label.facet && (
                <span className="shrink-0 pt-px text-[11.5px] font-medium leading-none text-nb-text-3">
                  {label.facet}
                </span>
              )}
              <span className="min-w-0 break-words leading-tight">{label.name}</span>
              <button
                type="button"
                aria-label={`${t('common.delete')} ${label.full}`}
                title={t('common.delete')}
                className="grid size-5 shrink-0 place-items-center rounded-full text-nb-text-3 transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)] hover:text-nb-text"
                onClick={() => void apply(note.tagIds.filter((id) => id !== tag.id))}
              >
                <X size={10} />
              </button>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Everything else this note is attached to.
 *
 * Files and inbound links were two tabs, which made six icons fight for a
 * 280px strip — and the distinction is not one a student is looking for.
 * "What is stuck to this note" is one question, so it is one tab, with the
 * two answers under their own headings.
 */
function LinksPanel({ noteId, linksFirst }: { noteId: string; linksFirst: boolean }) {
  const { t } = useTranslation();
  // Linking a mention moves a row from one list to the other; both re-read.
  const [revision, setRevision] = useState(0);
  const backlinks = (
    <section>
      <PaneHeading>{t('inspector.backlinksHeading')}</PaneHeading>
      <BacklinksPanel key={noteId} noteId={noteId} revision={revision} />
    </section>
  );
  return (
    <div className="flex flex-col gap-4">
      {linksFirst && backlinks}
      <section>
        <PaneHeading>{t('inspector.attachmentsHeading')}</PaneHeading>
        <AttachmentPanel noteId={noteId} compact />
      </section>
      {!linksFirst && backlinks}
      <UnlinkedMentionsPanel
        noteId={noteId}
        revision={revision}
        onLinked={() => setRevision((current) => current + 1)}
      />
      <RelatedPanel noteId={noteId} revision={revision} />
    </div>
  );
}

function PaneHeading({ children }: { children: string }) {
  return <h3 className="nb-inspector-heading">{children}</h3>;
}

function ReadSkeleton() {
  return (
    <div aria-hidden className="space-y-2 py-1 motion-safe:animate-pulse">
      <div className="h-3 w-4/5 rounded bg-[var(--nb-hover)]" />
      <div className="h-3 w-1/2 rounded bg-[var(--nb-hover)]" />
    </div>
  );
}

function BacklinksPanel({ noteId, revision }: { noteId: string; revision: number }) {
  const { t } = useTranslation();
  const [backlinks, setBacklinks] = useState<Backlink[] | null>(null);
  const selectNote = useUiStore((state) => state.selectNote);
  const openNote = useEditorStore((state) => state.openNote);
  useEffect(() => {
    let active = true;
    void library.listBacklinks(noteId).then((links) => {
      if (active) setBacklinks(links);
    });
    return () => {
      active = false;
    };
  }, [noteId, revision]);

  if (!backlinks) return <ReadSkeleton />;
  if (!backlinks.length) {
    return <p className="text-[12px] text-nb-text-3">{t('inspector.noBacklinks')}</p>;
  }
  return (
    <ul className="nb-inspector-group">
      {backlinks.map((link) => (
        <li key={link.sourceId}>
          <button
            type="button"
            className="nb-inspector-row"
            onClick={() => {
              selectNote(link.sourceId);
              void openNote(link.sourceId);
            }}
          >
            <span className="flex items-start gap-1.5 text-[12px] font-medium leading-snug">
              <Link2 size={11} aria-hidden className="mt-[3px] shrink-0 text-nb-text-3" />
              {link.sourceTitle || t('noteList.untitled')}
            </span>
            <span className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-nb-text-3">
              {link.snippet}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Notes about the same thing (plan §4 item 7), each with its reason. Read when
 * the tab or the note is opened and never on a save: a list that reshuffled
 * under the student's typing would be noise. Nothing found, nothing shown.
 */
function RelatedPanel({ noteId, revision }: { noteId: string; revision: number }) {
  const { t } = useTranslation();
  const [related, setRelated] = useState<RelatedNote[]>([]);
  const courses = useLibraryStore((state) => state.courses);
  const courseId = useEditorStore((state) => state.note?.courseId);
  const selectNote = useUiStore((state) => state.selectNote);
  const showStatusNotice = useUiStore((state) => state.showStatusNotice);
  const openNote = useEditorStore((state) => state.openNote);

  useEffect(() => {
    let active = true;
    setRelated([]);
    void findRelatedCommand(noteId, notRelatedTo(noteId)).then((result) => {
      if (active) setRelated(result.ok ? result.value : []);
    });
    return () => {
      active = false;
    };
  }, [noteId, revision]);

  if (!related.length) return null;
  return (
    <section>
      <PaneHeading>{t('inspector.relatedHeading')}</PaneHeading>
      <ul className="nb-inspector-group">
        {related.map((row) => {
          // Only another course is worth naming: this one is on screen.
          const course =
            row.courseId !== courseId
              ? courses.find((entry) => entry.id === row.courseId)?.name
              : undefined;
          const reason = row.terms.length
            ? t('inspector.relatedTerms', { terms: row.terms.join(', ') })
            : row.close
              ? t('noteList.meaning')
              : t('inspector.relatedVia', { title: row.via || t('noteList.untitled') });
          return (
            <li
              key={row.noteId}
              className="flex items-start gap-1 rounded-nb-sm transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
            >
              <button
                type="button"
                className="min-w-0 flex-1 p-2 text-left"
                onClick={() => {
                  selectNote(row.noteId);
                  void openNote(row.noteId);
                }}
              >
                <span className="block text-[12px] font-medium leading-snug">
                  {row.title || t('noteList.untitled')}
                </span>
                <span className="mt-0.5 block text-[11.5px] leading-snug text-nb-text-3">
                  {course ? `${course} · ${reason}` : reason}
                </span>
              </button>
              <button
                type="button"
                className="mr-1 mt-1.5 grid size-5 shrink-0 place-items-center rounded-full text-nb-text-3 hover:bg-[var(--nb-accent-soft)]"
                aria-label={`${t('inspector.notRelated')} — ${row.title || t('noteList.untitled')}`}
                title={t('inspector.notRelated')}
                onClick={() => {
                  refusePair('related', noteId, row.noteId);
                  setRelated((rows) =>
                    rows.filter((entry) => entry.noteId !== row.noteId),
                  );
                  showStatusNotice(t('inspector.notRelatedDone'));
                }}
              >
                <X size={11} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Notes that name this one without linking to it.
 *
 * Shown only when there are any: an empty "Unlinked mentions" heading on every
 * note is a feature announcing itself to a student who never asked. Linking
 * one edits the *other* note — an ordinary, versioned edit — so the row moves
 * up into the list of linked notes.
 */
function UnlinkedMentionsPanel({
  noteId,
  revision,
  onLinked,
}: {
  noteId: string;
  revision: number;
  onLinked(): void;
}) {
  const { t } = useTranslation();
  const [mentions, setMentions] = useState<UnlinkedMention[]>([]);
  const [linking, setLinking] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ sourceId: string; message: string } | null>(
    null,
  );
  const readOnly = useLibraryAccessStore((state) => state.status?.readOnly === true);
  const selectNote = useUiStore((state) => state.selectNote);
  const openNote = useEditorStore((state) => state.openNote);

  useEffect(() => {
    let active = true;
    setFailure(null);
    void listUnlinkedMentionsCommand(noteId).then((result) => {
      if (active) setMentions(result.ok ? result.value : []);
    });
    return () => {
      active = false;
    };
  }, [noteId, revision]);

  if (!mentions.length) return null;

  async function link(sourceId: string) {
    setLinking(sourceId);
    setFailure(null);
    const result = await linkMentionCommand({ sourceId, targetId: noteId });
    setLinking(null);
    if (result.ok) {
      onLinked();
      return;
    }
    setFailure({
      sourceId,
      message:
        result.code === 'not_supported'
          ? t('inspector.mentionNotLinkable')
          : result.code === 'conflict'
            ? t('inspector.mentionConflict')
            : result.message,
    });
  }

  return (
    <section>
      <PaneHeading>{t('inspector.mentionsHeading')}</PaneHeading>
      <ul className="nb-inspector-group">
        {mentions.map((mention) => (
          <li
            key={mention.sourceId}
            className="rounded-nb-sm transition-colors duration-[var(--nb-t-fast)] hover:bg-[var(--nb-hover)]"
          >
            <div className="flex items-start gap-1">
              <button
                type="button"
                className="min-w-0 flex-1 p-2 text-left"
                onClick={() => {
                  selectNote(mention.sourceId);
                  void openNote(mention.sourceId);
                }}
              >
                <span className="flex items-start gap-1.5 text-[12px] font-medium leading-snug">
                  <Unlink
                    size={11}
                    aria-hidden
                    className="mt-[3px] shrink-0 text-nb-text-3"
                  />
                  <span className="min-w-0">
                    {mention.sourceTitle || t('noteList.untitled')}
                  </span>
                </span>
                <span className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-nb-text-3">
                  {mention.snippet}
                </span>
              </button>
              {!readOnly && (
                <button
                  type="button"
                  className="mr-1 mt-1.5 shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-medium text-[var(--nb-accent)] hover:bg-[var(--nb-accent-soft)] disabled:opacity-50"
                  disabled={linking !== null}
                  title={t('inspector.mentionLinkHint')}
                  onClick={() => void link(mention.sourceId)}
                >
                  {t('inspector.mentionLink')}
                </button>
              )}
            </div>
            {failure?.sourceId === mention.sourceId && (
              <p role="alert" className="px-2 pb-2 text-[11px] text-[var(--nb-danger)]">
                {failure.message}
              </p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
