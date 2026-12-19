import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  FieldNote,
  FieldRow,
  FieldSection,
  FieldToggle,
  GlassButton,
  GlassSelect,
} from '@/components/glass';
import { exportNotesCommand } from '@/lib/commands';
import { textResultCount, useLibraryStore } from '@/lib/state/libraryStore';
import { useSettingsStore } from '@/lib/state/settingsStore';
import { useUiStore } from '@/lib/state/uiStore';
import type { AppSettings } from '@/lib/adapters';
import {
  DEFAULT_MANUSCRIPT_OPTIONS,
  type ManuscriptExportOptions,
} from '@/lib/export/manuscript';

export function ExportDialog() {
  const { t, i18n } = useTranslation();
  const open = useUiStore((state) => state.exportOpen);
  const setOpen = useUiStore((state) => state.setExportOpen);
  const selected = useUiStore((state) => state.selectedNoteId);
  const multiSelection = useUiStore((state) => state.multiSelection);
  const totalNotes = useLibraryStore(textResultCount);
  const includesSuggestions = useLibraryStore(
    (state) => state.totalNotes !== textResultCount(state),
  );
  const preset = useSettingsStore((state) => state.settings.exportPreset);
  const updateSettings = useSettingsStore((state) => state.update);
  const [scope, setScope] = useState<'selected' | 'view'>('selected');
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [manuscript, setManuscript] = useState<ManuscriptExportOptions>(
    DEFAULT_MANUSCRIPT_OPTIONS,
  );

  const ids = multiSelection.length ? multiSelection : selected ? [selected] : [];
  const count = scope === 'view' ? totalNotes : ids.length;

  function setPreset(patch: Partial<AppSettings['exportPreset']>) {
    void updateSettings({ exportPreset: { ...preset, ...patch } });
  }

  async function run() {
    setWorking(true);
    setMessage('');
    setFailed(false);
    const result = await exportNotesCommand(scope === 'view' ? 'view' : ids, {
      ...preset,
      layout: preset.format === 'pdf' || manuscript.enabled ? 'combined' : preset.layout,
      language: i18n.language,
      manuscript,
    });
    setWorking(false);
    if (result.ok) {
      // The file is written and the sheet has already told the student where it
      // went. A dialog that stays open saying "done" is one more thing to
      // dismiss, and it invites a second export of the same notes.
      setOpen(false);
      return;
    }
    if (result.code !== 'not_supported') {
      setMessage(result.message);
      setFailed(true);
    }
  }

  // PDF goes through the system print sheet, which has no concept of a file
  // per note. Saying so beats a select that silently ignores what you picked.
  const layoutLocked = preset.format === 'pdf' || manuscript.enabled;

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={t('export.title')}
      size="md"
      footer={
        <>
          <GlassButton
            size="sm"
            variant="accent"
            disabled={!count || working}
            onClick={() => void run()}
          >
            {working ? t('export.exporting') : t('export.action')}
          </GlassButton>
        </>
      }
    >
      <div className="nb-field-group mb-4">
        <FieldRow label={t('export.notes')}>
          <GlassSelect
            label={t('export.notes')}
            value={scope}
            onChange={(event) => setScope(event.target.value as typeof scope)}
          >
            <option value="selected">{t('export.selectedNotes')}</option>
            <option value="view">
              {t(includesSuggestions ? 'export.textMatches' : 'export.currentView')}
            </option>
          </GlassSelect>
        </FieldRow>

        <FieldRow label={t('export.format')}>
          <GlassSelect
            label={t('export.format')}
            value={preset.format}
            onChange={(event) =>
              setPreset({
                format: event.target.value as AppSettings['exportPreset']['format'],
              })
            }
          >
            <option value="markdown">Markdown</option>
            <option value="html">HTML</option>
            <option value="pdf">PDF</option>
            <option value="docx">DOCX</option>
          </GlassSelect>
        </FieldRow>

        <FieldRow
          label={t('export.layout')}
          hint={
            layoutLocked
              ? manuscript.enabled
                ? t('export.layoutManuscriptHint')
                : t('export.layoutPdfHint')
              : undefined
          }
        >
          <GlassSelect
            label={t('export.layout')}
            value={layoutLocked ? 'combined' : preset.layout}
            disabled={layoutLocked}
            className="disabled:opacity-50"
            onChange={(event) =>
              setPreset({
                layout: event.target.value as AppSettings['exportPreset']['layout'],
              })
            }
          >
            <option value="combined">{t('export.combined')}</option>
            <option value="separate">{t('export.separate')}</option>
          </GlassSelect>
        </FieldRow>

        <FieldRow label={t('export.includeToc')} align="end">
          <FieldToggle
            label={t('export.includeToc')}
            checked={preset.includeToc}
            onChange={(includeToc) => setPreset({ includeToc })}
          />
        </FieldRow>
      </div>
      {(preset.format === 'pdf' || preset.format === 'docx') && (
        <FieldSection
          title={t('export.manuscript')}
          description={t('export.manuscriptHint')}
          collapsible
          defaultOpen={manuscript.enabled}
        >
          <FieldRow label={t('export.manuscriptMode')} align="end">
            <FieldToggle
              label={t('export.manuscriptMode')}
              checked={manuscript.enabled}
              onChange={(enabled) => setManuscript((value) => ({ ...value, enabled }))}
            />
          </FieldRow>
          {manuscript.enabled && (
            <>
              {(
                [
                  ['title', 'manuscriptTitle'],
                  ['subtitle', 'manuscriptSubtitle'],
                  ['author', 'manuscriptAuthor'],
                  ['runningHead', 'runningHead'],
                ] as const
              ).map(([field, label]) => (
                <FieldRow
                  key={field}
                  htmlFor={`nb-manuscript-${field}`}
                  label={t(`export.${label}`)}
                >
                  <input
                    id={`nb-manuscript-${field}`}
                    value={manuscript[field]}
                    onChange={(event) =>
                      setManuscript((value) => ({
                        ...value,
                        [field]: event.target.value,
                      }))
                    }
                    placeholder={
                      field === 'title' ? t('export.titleFromFirstChapter') : undefined
                    }
                    className="h-8 rounded-nb-sm border border-[var(--nb-control-border)] bg-[var(--nb-control-surface)] px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-[var(--nb-accent-ring)]"
                  />
                </FieldRow>
              ))}
              <FieldRow label={t('export.numberSections')} align="end">
                <FieldToggle
                  label={t('export.numberSections')}
                  checked={manuscript.numberSections}
                  onChange={(numberSections) =>
                    setManuscript((value) => ({ ...value, numberSections }))
                  }
                />
              </FieldRow>
              <FieldRow label={t('export.numberFigures')} align="end">
                <FieldToggle
                  label={t('export.numberFigures')}
                  checked={manuscript.numberFigures}
                  onChange={(numberFigures) =>
                    setManuscript((value) => ({ ...value, numberFigures }))
                  }
                />
              </FieldRow>
            </>
          )}
        </FieldSection>
      )}

      <FieldNote>{t('export.noteCount', { count })}</FieldNote>
      {message && <FieldNote tone={failed ? 'danger' : 'muted'}>{message}</FieldNote>}
    </Dialog>
  );
}
