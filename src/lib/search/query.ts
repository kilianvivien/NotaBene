/**
 * The search box grammar.
 *
 * One parser, used by the in-app search bar, saved searches, and the
 * `search_notes` MCP tool — an agent and a student write the same query
 * language, which is the whole point of exposing search over MCP at all.
 *
 * Bare words are ANDed, double quotes match a phrase, and uppercase OR separates
 * alternatives. A leading minus excludes a word or phrase from every branch.
 * `key:value` pairs are filters across all branches. Unknown keys remain free
 * text so that a pasted URL is searchable.
 */
import type { NoteQuery } from '@/lib/adapters';
import { parseSearchQueryJson } from '@/lib/core';
import type { Course, Tag, TagNamespace } from '@/lib/schema';

/** Filter keys that name something the parser cannot resolve on its own.
 * `course` names a course; `tag` a plain tag; the rest are the typed tag
 * namespaces from the schema. */
type NameFilter = 'course' | 'tag' | TagNamespace;

export interface ParsedQuery extends NoteQuery {
  /** Filters that named a course/tag by *name*; resolving those to ids needs
   * the library, which the parser deliberately does not have. */
  unresolved: { key: NameFilter; value: string }[];
}

export function parseQuery(input: string): ParsedQuery {
  return JSON.parse(parseSearchQueryJson(input)) as ParsedQuery;
}

/**
 * Fold name-based filters into id-based ones once the library is available.
 * Names that match nothing are dropped rather than silently widening the
 * result set — a typo'd `course:` should return nothing, not everything.
 */
export function resolveQuery(
  parsed: ParsedQuery,
  lookup: {
    courseIdByName(name: string): string | undefined;
    tagIdByName(namespace: string | null, name: string): string | undefined;
  },
): NoteQuery & { unresolvable: boolean } {
  const { unresolved, ...query } = parsed;
  const tagIds: string[] = [];
  let unresolvable = false;

  for (const filter of unresolved) {
    if (filter.key === 'course') {
      const courseId = lookup.courseIdByName(filter.value);
      if (courseId) query.courseId = courseId;
      else unresolvable = true;
      continue;
    }
    const namespace = filter.key === 'tag' ? null : filter.key;
    const tagId = lookup.tagIdByName(namespace, filter.value);
    if (tagId) tagIds.push(tagId);
    else unresolvable = true;
  }

  if (tagIds.length > 0) query.tagIds = tagIds;
  return { ...query, unresolvable };
}

/** The search field and its suggestion list resolve the same names. */
export function resolveSearch(
  input: string,
  courses: readonly Course[] = [],
  tags: readonly Tag[] = [],
): NoteQuery & { unresolvable: boolean } {
  const sameName = (left: string, right: string) =>
    left.localeCompare(right, undefined, { sensitivity: 'accent' }) === 0;

  return resolveQuery(parseQuery(input), {
    courseIdByName: (name) => courses.find((course) => sameName(course.name, name))?.id,
    tagIdByName: (namespace, name) =>
      tags.find((tag) => tag.namespace === namespace && sameName(tag.name, name))?.id,
  });
}
