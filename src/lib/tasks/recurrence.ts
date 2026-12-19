import { anchorRecurrenceJson, nextOccurrenceJson, shiftReminderIso } from '@/lib/core';
import type { Recurrence } from '@/lib/schema';

export function nextOccurrence(from: string, rule: Recurrence): string {
  return nextOccurrenceJson(from, JSON.stringify(rule));
}

export function nextOccurrenceAfter(from: string, rule: Recurrence, now: string): string {
  return nextOccurrenceJson(from, JSON.stringify(rule), now);
}

export function anchorRecurrence(
  rule: Recurrence | null,
  due: string | null,
  reset = false,
): Recurrence | null {
  if (!rule) return null;
  // Calendar previews can carry a fractional BYMONTHDAY before validation.
  if (!reset && rule.monthDay != null) return rule;
  const anchored: Recurrence = JSON.parse(
    anchorRecurrenceJson(JSON.stringify(rule), due, reset),
  );
  return anchored.monthDay === rule.monthDay ? rule : anchored;
}

export function shiftReminder(
  at: string | null,
  old: string | null,
  due: string,
): string | null {
  return shiftReminderIso(at, old, due) ?? null;
}
