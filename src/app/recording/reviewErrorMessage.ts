import type { TFunction } from 'i18next';
import { aiErrorMessage } from '@/app/ai/aiErrorMessage';
import type { CommandResult } from '@/lib/commands';

export function reviewErrorMessage(
  failure: Extract<CommandResult<unknown>, { ok: false }>,
  t: TFunction,
): string {
  const { unreadable } = (failure.details ?? {}) as { unreadable?: boolean };
  return unreadable ? t('review.outputInvalid') : aiErrorMessage(failure, t);
}
