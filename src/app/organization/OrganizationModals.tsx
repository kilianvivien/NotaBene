import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ensureReminderPermission } from '@/lib/tasks/reminderScheduler';
import {
  Dialog,
  FieldRow,
  FieldToggle,
  GlassButton,
  GlassSegmentedControl,
  GlassSelect,
} from '@/components/glass';
import {
  createCourseCommand,
  deleteCourseCommand,
  deleteTagCommand,
  ensureTagCommand,
  mergeTagsCommand,
  saveSearchCommand,
  updateCourseCommand,
  updateTagCommand,
} from '@/lib/commands';
import {
  COURSE_COLORS,
  DEFAULT_TAG_COLOR,
  TAG_COLORS,
  TAG_NAMESPACES,
  type Course,
  type SavedSearch,
  type Tag,
} from '@/lib/schema';
import { tagLabel } from '@/lib/notes/tagLabel';
import { leastUsedColour } from '@/lib/graph/courseColours';
import { useLibraryStore } from '@/lib/state/libraryStore';
import { TimetableEditor } from './TimetableEditor';
import { checkMeeting, sortDrafts, toDraft, type MeetingDraft } from './timetableDraft';

const field =
  'h-8 w-full rounded-nb-sm border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2 text-[13px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nb-accent-ring)]';
// One subject family per row. Keep the text field for custom symbols.
const ICON_COLUMNS = 10;
const COURSE_ICONS = [
  '📘 📚 🎓 ✏️ 📝 📖 💡 🏫 📓 🔖',
  '📐 🧮 📊 📈 💻 ⌨️ 🤖 ⚙️ 🔌 🛠️',
  '🔬 ⚗️ 🧬 🧪 🔭 🪐 🚀 ⚛️ 🧲 💎',
  '🌍 🗺️ 🧭 🌋 🌿 🌊 🌱 🐾 🦋 ☀️',
  '🏛️ ⚖️ 🗣️ 📜 📰 💼 💰 🗳️ 🏺 🕰️',
  '🎨 🎵 🎭 🎬 📷 🏗️ 🧠 🩺 🫀 ⚽',
].flatMap((row) => row.split(' '));

function CourseIconPicker({
  icon,
  onChange,
}: {
  icon: string;
  onChange(value: string): void;
}) {
  const { t } = useTranslation();
  const selected = COURSE_ICONS.indexOf(icon);
  const grid = useRef<HTMLDivElement>(null);
  return (
    <fieldset className="mt-4">
      <legend className="mb-1.5 text-[12px] text-nb-text-2">
        {t('organization.iconPicker')}
      </legend>
      <div
        ref={grid}
        role="radiogroup"
        aria-label={t('organization.iconPicker')}
        className="grid justify-items-center gap-1 [@media(max-height:660px)]:gap-y-0 rounded-[14px] bg-[var(--nb-sheet-row)] p-1.5"
        style={{ gridTemplateColumns: `repeat(${ICON_COLUMNS}, minmax(0, 1fr))` }}
      >
        {COURSE_ICONS.map((candidate, index) => (
          <button
            key={candidate}
            type="button"
            role="radio"
            aria-label={candidate}
            aria-checked={selected === index}
            tabIndex={index === Math.max(0, selected) ? 0 : -1}
            onClick={() => onChange(candidate)}
            onKeyDown={(event) => {
              const step = {
                ArrowLeft: -1,
                ArrowRight: 1,
                ArrowUp: -ICON_COLUMNS,
                ArrowDown: ICON_COLUMNS,
              }[event.key];
              if (!step) return;
              event.preventDefault();
              const next = (index + step + COURSE_ICONS.length) % COURSE_ICONS.length;
              onChange(COURSE_ICONS[next]!);
              grid.current?.querySelectorAll('button')[next]?.focus();
            }}
            className="grid size-8 [@media(max-height:660px)]:size-7 place-items-center rounded-full border border-transparent text-lg hover:bg-[var(--nb-hover)] aria-checked:border-[var(--nb-accent)] aria-checked:bg-[var(--nb-accent-soft)]"
          >
            {candidate}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** The footer sits outside the `<form>` element, so submit buttons reach it by
 * id. Native submission then still works, which is what makes Return in a text
 * field do the obvious thing. */
const COURSE_FORM = 'nb-course-form';
const NAME_FORM = 'nb-name-form';
const SAVED_SEARCH_FORM = 'nb-saved-search-form';

interface CourseDialogProps {
  open: boolean;
  course: Course | null;
  onClose(): void;
}

export function CourseDialog({ open, course, onClose }: CourseDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [icon, setIcon] = useState('📘');
  const [color, setColor] = useState<string>(COURSE_COLORS[0]);
  const [professor, setProfessor] = useState('');
  const [semester, setSemester] = useState('');
  const [credits, setCredits] = useState('');
  const [schedule, setSchedule] = useState('');
  const [meetings, setMeetings] = useState<MeetingDraft[]>([]);
  const [lectureRecording, setLectureRecording] =
    useState<Course['lectureRecording']>('ask');
  const [lectureNotify, setLectureNotify] = useState(false);
  const [saveFailed, setSaveFailed] = useState<'course' | 'timetable' | null>(null);
  const allTemplates = useLibraryStore((state) => state.templates);
  const templates = allTemplates.filter(
    (template) => template.courseId === null || template.courseId === course?.id,
  );
  /** A new course that was created but whose timetable then failed to save.
   * Confirming again must update that course, not create a second one. */
  const created = useRef<Course | null>(null);
  const checked = meetings.map(checkMeeting);
  const timetableInvalid = checked.some((entry) => entry.problem !== null);

  useEffect(() => {
    if (!open) return;
    setName(course?.name ?? '');
    setIcon(course?.icon ?? '📘');
    // A new course starts on the colour used least, so a library does not
    // fill up with courses that all look like the first one.
    setColor(
      course?.color ??
        leastUsedColour(useLibraryStore.getState().courses.map((entry) => entry.color)),
    );
    setProfessor(course?.professor ?? '');
    setSemester(course?.semester ?? '');
    setCredits(course?.credits?.toString() ?? '');
    setSchedule(course?.schedule ?? '');
    setMeetings(sortDrafts((course?.meetings ?? []).map(toDraft)));
    setLectureRecording(course?.lectureRecording ?? 'ask');
    setLectureNotify(course?.lectureNotify ?? false);
    setSaveFailed(null);
    created.current = null;
  }, [course, open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    // The disabled Confirm is the visible gate; this is the one that holds
    // for anything else that submits the form.
    if (timetableInvalid) return;
    const saved = checked.flatMap((entry) => (entry.meeting ? [entry.meeting] : []));
    const metadata = {
      name: name.trim(),
      icon: icon.trim() || '📘',
      color,
      professor: professor.trim() || undefined,
      semester: semester.trim() || undefined,
      credits: credits ? Number(credits) : undefined,
      schedule: schedule.trim() || undefined,
    };
    setSaveFailed(null);
    const existing = course ?? created.current;
    if (existing) {
      const result = await updateCourseCommand({
        ...existing,
        ...metadata,
        meetings: saved,
        lectureRecording,
        lectureNotify,
      });
      if (result.ok) onClose();
      else setSaveFailed(course ? 'course' : 'timetable');
      return;
    }
    // `CreateCourseInput` is what MCP's `create_course` reaches, and agents
    // do not write timetables yet; so a new course is created bare and its
    // meetings and lecture preferences follow as an ordinary update.
    const result = await createCourseCommand(metadata);
    if (!result.ok) {
      setSaveFailed('course');
      return;
    }
    if (
      saved.length === 0 &&
      lectureRecording === result.value.lectureRecording &&
      lectureNotify === result.value.lectureNotify
    ) {
      onClose();
      return;
    }
    created.current = result.value;
    const updated = await updateCourseCommand({
      ...result.value,
      meetings: saved,
      lectureRecording,
      lectureNotify,
    });
    if (updated.ok) onClose();
    else setSaveFailed('timetable');
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={course ? t('organization.editCourse') : t('sidebar.newCourse')}
      size="md"
      footer={
        <>
          {course && (
            <GlassButton
              variant="danger"
              size="sm"
              className="mr-auto"
              onClick={() => {
                if (!window.confirm(t('organization.deleteCourseConfirm'))) return;
                void deleteCourseCommand(course.id).then(() => onClose());
              }}
            >
              {t('common.delete')}
            </GlassButton>
          )}
          <GlassButton
            form={COURSE_FORM}
            type="submit"
            size="sm"
            variant="accent"
            disabled={timetableInvalid}
          >
            {t('common.confirm')}
          </GlassButton>
        </>
      }
    >
      <form id={COURSE_FORM} onSubmit={(event) => void submit(event)}>
        <div className="grid grid-cols-[72px_minmax(0,1fr)] gap-3">
          <label className="text-[12px] text-nb-text-2">
            {t('organization.icon')}
            <input
              className={`${field} mt-1 text-center text-lg`}
              value={icon}
              maxLength={8}
              onChange={(event) => setIcon(event.target.value)}
            />
          </label>
          <label className="min-w-0 text-[12px] text-nb-text-2">
            {t('organization.courseName')}
            <input
              className={`${field} mt-1`}
              data-autofocus
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </div>

        <fieldset className="mt-4">
          <legend className="mb-1.5 text-[12px] text-nb-text-2">
            {t('organization.color')}
          </legend>
          <div className="flex flex-wrap gap-2">
            {COURSE_COLORS.map((candidate) => (
              <button
                key={candidate}
                type="button"
                aria-label={candidate}
                aria-pressed={color === candidate}
                onClick={() => setColor(candidate)}
                className="size-6 rounded-full aria-pressed:ring-2 aria-pressed:ring-[var(--nb-text)] aria-pressed:ring-offset-2 aria-pressed:ring-offset-[var(--nb-surface-modal)]"
                style={{ backgroundColor: candidate }}
              />
            ))}
          </div>
        </fieldset>

        <CourseIconPicker icon={icon} onChange={setIcon} />

        <div className="mt-4 grid grid-cols-2 gap-3">
          <FormField
            label={t('organization.professor')}
            value={professor}
            onChange={setProfessor}
          />
          <FormField
            label={t('organization.semester')}
            value={semester}
            onChange={setSemester}
          />
          <FormField
            label={t('organization.credits')}
            value={credits}
            onChange={setCredits}
            type="number"
          />
          <FormField
            label={t('organization.schedule')}
            value={schedule}
            onChange={setSchedule}
          />
        </div>

        <TimetableEditor
          meetings={meetings}
          onChange={setMeetings}
          templates={templates}
        />
        <div className="nb-field-group mt-3">
          <FieldRow
            label={t('organization.lecture.recording')}
            hint={t('organization.lecture.recordingHint')}
          >
            <GlassSegmentedControl<Course['lectureRecording']>
              label={t('organization.lecture.recording')}
              fill
              value={lectureRecording}
              onChange={setLectureRecording}
              options={[
                { value: 'ask', label: t('organization.lecture.ask') },
                { value: 'always', label: t('organization.lecture.always') },
                { value: 'never', label: t('organization.lecture.never') },
              ]}
            />
          </FieldRow>
          <FieldRow
            label={t('organization.lecture.notify')}
            hint={t('organization.lecture.notifyHint')}
            align="end"
          >
            <FieldToggle
              label={t('organization.lecture.notify')}
              checked={lectureNotify}
              onChange={(checked) => {
                setLectureNotify(checked);
                // Ask macOS when the student turns it on, as reminders do —
                // never at launch.
                if (checked) void ensureReminderPermission();
              }}
            />
          </FieldRow>
        </div>
        {saveFailed && (
          <p role="alert" className="mt-2 text-[11px] text-[var(--nb-danger)]">
            {t(
              saveFailed === 'course'
                ? 'organization.timetable.error.save'
                : 'organization.timetable.error.timetableNotSaved',
            )}
          </p>
        )}
      </form>
    </Dialog>
  );
}

function FormField({
  label,
  value,
  onChange,
  type = 'text',
}: {
  label: string;
  value: string;
  onChange(value: string): void;
  type?: string;
}) {
  return (
    <label className="min-w-0 text-[12px] text-nb-text-2">
      {label}
      <input
        className={`${field} mt-1`}
        type={type}
        min={type === 'number' ? 0 : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function TagManagerDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const { t } = useTranslation();
  const tags = useLibraryStore((state) => state.tags);
  const [name, setName] = useState('');
  const [namespace, setNamespace] = useState<Tag['namespace']>(null);
  const [color, setColor] = useState(DEFAULT_TAG_COLOR);

  async function add(event: FormEvent) {
    event.preventDefault();
    const result = await ensureTagCommand({ name: name.trim(), namespace, color });
    if (result.ok) {
      setName('');
      setColor(DEFAULT_TAG_COLOR);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title={t('organization.tagManager')} size="lg">
      <form
        onSubmit={(event) => void add(event)}
        className="mb-3 grid grid-cols-[140px_minmax(0,1fr)_auto_auto] items-end gap-2"
      >
        <GlassSelect
          label={t('organization.freeTag')}
          value={namespace ?? ''}
          onChange={(event) =>
            setNamespace((event.target.value || null) as Tag['namespace'])
          }
        >
          <option value="">{t('tags.free')}</option>
          {TAG_NAMESPACES.map((value) => (
            <option key={value} value={value}>
              {t(`tags.facet_${value}`)}
            </option>
          ))}
        </GlassSelect>
        <input
          className={field}
          value={name}
          required
          placeholder={t('organization.tagName')}
          onChange={(event) => setName(event.target.value)}
        />
        <TagColorPicker value={color} onChange={setColor} />
        <GlassButton type="submit" size="sm" variant="accent">
          {t('organization.addTag')}
        </GlassButton>
      </form>
      <div className="space-y-1">
        {tags.map((tag) => (
          <TagRow key={tag.id} tag={tag} tags={tags} />
        ))}
        {tags.length === 0 && (
          <p className="py-6 text-center text-[12px] text-nb-text-3">
            {t('organization.noTags')}
          </p>
        )}
      </div>
      <datalist id="notabene-tag-colors">
        {TAG_COLORS.map((color) => (
          <option key={color} value={color} />
        ))}
      </datalist>
    </Dialog>
  );
}

function TagRow({ tag, tags }: { tag: Tag; tags: Tag[] }) {
  const { t } = useTranslation();
  const [name, setName] = useState(tag.name);
  const [color, setColor] = useState(tag.color);
  const [mergeInto, setMergeInto] = useState('');
  return (
    <div className="grid grid-cols-[auto_82px_minmax(0,1fr)_140px_auto_auto] items-center gap-2 rounded-nb-sm bg-[var(--nb-inset-surface)] p-2">
      <TagColorPicker value={color} onChange={setColor} compact />
      <span className="truncate text-[12px] text-nb-text-3">
        {tag.namespace ? tagLabel(tag, t).facet : t('tags.free')}
      </span>
      <input
        aria-label={t('organization.tagName')}
        className={field}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <GlassSelect
        label={t('organization.mergeInto')}
        value={mergeInto}
        onChange={(event) => setMergeInto(event.target.value)}
      >
        <option value="">{t('organization.mergeInto')}</option>
        {tags
          .filter((candidate) => candidate.id !== tag.id)
          .map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {tagLabel(candidate, t).full}
            </option>
          ))}
      </GlassSelect>
      <GlassButton
        size="sm"
        disabled={!name.trim() || (name.trim() === tag.name && color === tag.color)}
        onClick={() => void updateTagCommand({ ...tag, name: name.trim(), color })}
      >
        {t('common.save')}
      </GlassButton>
      <GlassButton
        size="sm"
        variant="ghost"
        onClick={() => {
          if (mergeInto) void mergeTagsCommand(tag.id, mergeInto);
          else if (window.confirm(t('organization.deleteTagConfirm')))
            void deleteTagCommand(tag.id);
        }}
      >
        {mergeInto ? t('organization.merge') : t('common.delete')}
      </GlassButton>
    </div>
  );
}

function TagColorPicker({
  value,
  onChange,
  compact = false,
}: {
  value: string;
  onChange(value: string): void;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <label
      className="relative inline-grid shrink-0 place-items-center"
      title={t('organization.tagColor')}
    >
      <span
        aria-hidden
        className={compact ? 'size-5 rounded-full border' : 'size-8 rounded-nb-sm border'}
        style={{ backgroundColor: value, borderColor: 'var(--nb-control-border)' }}
      />
      <input
        type="color"
        aria-label={t('organization.tagColor')}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        value={value}
        list="notabene-tag-colors"
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function NameDialog({
  open,
  label,
  initialValue = '',
  maxLength,
  onClose,
  onSubmit,
}: {
  open: boolean;
  label: string;
  initialValue?: string;
  maxLength?: number;
  onClose(): void;
  onSubmit(value: string): void | Promise<void>;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialValue);
  useEffect(() => {
    if (open) setValue(initialValue);
  }, [initialValue, open]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={label}
      size="sm"
      footer={
        <>
          <GlassButton form={NAME_FORM} type="submit" size="sm" variant="accent">
            {t('common.confirm')}
          </GlassButton>
        </>
      }
    >
      <form
        id={NAME_FORM}
        onSubmit={(event) => {
          event.preventDefault();
          void onSubmit(value.trim());
        }}
      >
        <input
          aria-label={label}
          className={field}
          autoFocus
          required
          pattern=".*\S.*"
          maxLength={maxLength}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </form>
    </Dialog>
  );
}

export function SavedSearchDialog({
  search,
  onClose,
}: {
  /** `'new'` opens it empty, for a smart folder started from the sidebar. */
  search: SavedSearch | 'new' | null;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [query, setQuery] = useState('');
  const existing = search === 'new' ? null : search;
  useEffect(() => {
    setName(existing?.name ?? '');
    setQuery(existing?.query ?? '');
  }, [existing]);

  return (
    <Dialog
      open={search !== null}
      onClose={onClose}
      title={t(existing ? 'organization.editSavedSearch' : 'organization.newSavedSearch')}
      size="md"
      footer={
        <>
          <GlassButton form={SAVED_SEARCH_FORM} type="submit" size="sm" variant="accent">
            {t('common.confirm')}
          </GlassButton>
        </>
      }
    >
      <form
        id={SAVED_SEARCH_FORM}
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!search) return;
          void saveSearchCommand({ id: existing?.id, name, query }).then((result) => {
            if (result.ok) onClose();
          });
        }}
      >
        <FormField label={t('organization.name')} value={name} onChange={setName} />
        <label className="block text-[12px] text-nb-text-2">
          {t('organization.query')}
          <input
            className={`${field} mt-1`}
            value={query}
            required
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </form>
    </Dialog>
  );
}
