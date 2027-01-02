import { searchModels, type SearchModel } from '@/lib/adapters';
import { useSettingsStore } from '@/lib/state/settingsStore';

/** The setting first: it is what the next launch reads. */
export async function chooseSearchModelCommand(model: SearchModel): Promise<void> {
  await useSettingsStore.getState().update({ searchModel: model });
  await searchModels?.choose(model);
}

/** Download, then use. It goes on when Settings is closed, so a model chosen
 * in the meantime is left alone. */
export async function downloadSearchModelCommand(): Promise<void> {
  const before = useSettingsStore.getState().settings.searchModel;
  await searchModels?.download();
  if (useSettingsStore.getState().settings.searchModel === before) {
    await chooseSearchModelCommand('e5');
  }
}
