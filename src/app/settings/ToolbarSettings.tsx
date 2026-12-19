/**
 * Which tools sit on the note toolbar and which wait in its "…" menu.
 *
 * Two lists, the bar in its order and the menu in the editor's: a tool moves
 * between them with one button, and up or down the bar with two more. Buttons
 * rather than drag and drop, because every step has to be reachable from the
 * keyboard and read sensibly by VoiceOver. Restore puts back the bar NotaBene
 * shipped with.
 */
import { ArrowDown, ArrowUp, MoreHorizontal, Plus, RotateCcw, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FieldSection, GlassButton, GlassIconButton } from '@/components/glass';
import { DEFAULT_TOOLBAR, type ToolbarToolId } from '@/lib/adapters';
import { TOOLBAR_TOOLS, TOOL_BY_ID, type ToolbarTool } from '@/editor/toolbarTools';
import { useSettingsStore } from '@/lib/state/settingsStore';

export function ToolbarSettings() {
  const { t } = useTranslation();
  const bar = useSettingsStore((state) => state.settings.editorToolbar);
  const update = useSettingsStore((state) => state.update);
  const save = (next: ToolbarToolId[]) => void update({ editorToolbar: next });

  const onBar = new Set(bar);
  const barTools = bar.flatMap((id) => TOOL_BY_ID.get(id) ?? []);
  const menuTools = TOOLBAR_TOOLS.filter((tool) => !onBar.has(tool.id));
  const isDefault =
    bar.length === DEFAULT_TOOLBAR.length &&
    bar.every((id, index) => id === DEFAULT_TOOLBAR[index]);

  function move(index: number, step: -1 | 1) {
    const next = [...bar];
    const target = index + step;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    save(next);
  }

  return (
    <FieldSection
      anchor="editorToolbar"
      title={t('settings.toolbarSection')}
      description={t('settings.toolbarSectionHint')}
    >
      {/* The bar as it will look, so a change is seen before the note. */}
      <div
        className="mb-3 flex min-h-9 flex-wrap items-center gap-0.5 rounded-full bg-[var(--nb-sheet-row)] px-2 py-1 shadow-[0_0_0_0.5px_var(--nb-divider)]"
        aria-label={t('settings.toolbarPreview')}
        role="img"
      >
        {barTools.map((tool) => (
          <span
            key={tool.id}
            className="grid size-7 place-items-center rounded-full text-nb-text-2"
            title={tool.label(t)}
          >
            <tool.icon size={14} aria-hidden />
          </span>
        ))}
        {barTools.length > 0 && (
          <span aria-hidden className="mx-1 h-4 w-px bg-[var(--nb-divider)]" />
        )}
        <span className="grid size-7 place-items-center rounded-full text-nb-text-3">
          <MoreHorizontal size={15} aria-hidden />
        </span>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <ToolList
          title={t('settings.toolbarOnBar')}
          empty={t('settings.toolbarBarEmpty')}
          tools={barTools}
          actions={(tool, index) => (
            <>
              <GlassIconButton
                label={t('settings.toolbarMoveUp', { tool: tool.label(t) })}
                className="size-6"
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                <ArrowUp size={12} />
              </GlassIconButton>
              <GlassIconButton
                label={t('settings.toolbarMoveDown', { tool: tool.label(t) })}
                className="size-6"
                disabled={index === barTools.length - 1}
                onClick={() => move(index, 1)}
              >
                <ArrowDown size={12} />
              </GlassIconButton>
              <GlassIconButton
                label={t('settings.toolbarToMenu', { tool: tool.label(t) })}
                className="size-6"
                onClick={() => save(bar.filter((id) => id !== tool.id))}
              >
                <X size={12} />
              </GlassIconButton>
            </>
          )}
        />
        <ToolList
          title={t('settings.toolbarInMenu')}
          empty={t('settings.toolbarMenuEmpty')}
          tools={menuTools}
          actions={(tool) => (
            <GlassIconButton
              label={t('settings.toolbarToBar', { tool: tool.label(t) })}
              className="size-6"
              onClick={() => save([...bar, tool.id])}
            >
              <Plus size={12} />
            </GlassIconButton>
          )}
        />
      </div>

      <div className="mt-3 flex justify-end">
        <GlassButton
          size="sm"
          variant="ghost"
          disabled={isDefault}
          onClick={() => save([...DEFAULT_TOOLBAR])}
        >
          <RotateCcw size={12} aria-hidden />
          {t('settings.toolbarRestore')}
        </GlassButton>
      </div>
    </FieldSection>
  );
}

function ToolList({
  title,
  empty,
  tools,
  actions,
}: {
  title: string;
  empty: string;
  tools: ToolbarTool[];
  actions(tool: ToolbarTool, index: number): React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0">
      <h4 className="mb-1.5 px-1 text-[11.5px] font-medium text-nb-text-3">{title}</h4>
      <ul className="nb-settings-list" aria-label={title}>
        {tools.length === 0 ? (
          <li className="px-3 py-2.5 text-[12px] text-nb-text-3">{empty}</li>
        ) : (
          tools.map((tool, index) => (
            <li
              key={tool.id}
              className="flex min-h-9 items-center gap-2.5 py-1 pr-1.5 pl-3 text-[12.5px]"
            >
              <tool.icon size={14} aria-hidden className="shrink-0 text-nb-text-2" />
              <span className="min-w-0 flex-1 truncate">{tool.label(t)}</span>
              <span className="flex shrink-0 items-center">{actions(tool, index)}</span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
