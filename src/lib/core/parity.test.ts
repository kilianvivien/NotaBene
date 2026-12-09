/**
 * Rules the webview keeps in TypeScript, held to the core's copy.
 *
 * The spike (plan §7 item 0) measured these through WASM and found the
 * boundary costs more than the rule: `flattenDoc` on a 4,000-word note took
 * 9.9 ms as `JSON.stringify` + WASM against 0.5 ms walked in TypeScript, and
 * `wordsIn` twice the TypeScript time. So the webview keeps its copies, and the
 * Rust ones in `src-tauri/core` serve native callers (readers, exports). This
 * test is what replaces "change one, change the other": the same inputs
 * through both, every output equal.
 */
import { describe, expect, it } from 'vitest';
import * as core from '@/lib/core';
import { deriveTitle, docHasFeature, docStats, flattenDoc } from '@/lib/notes/docText';
import type { NoteDoc } from '@/lib/schema';
import { NoteDocSchema } from '@/lib/schema';
import { fold } from '@/lib/search/fold';
import {
  adaptCase,
  foldKey,
  isLowerCase,
  isVocabularyWordCharacter,
  normalizeTerm,
  wordAtEnd,
  wordsIn,
} from '@/lib/vocabulary/text';
import { RICH_MARKDOWN, realDocuments, SHAPED_DOCUMENTS } from './fixtures/documents';

const STRINGS = [
  '',
  ' ',
  'Résumé',
  'ÉCOLE normale supérieure',
  'école',
  'ΟΔΟΣ Σ σ ς',
  'Straße STRASSE',
  'İstanbul ıi',
  'Ǆemal ǅ ǆ',
  'ﬁnance ﬀ',
  "l’enzyme l'enzyme",
  'laissez-faire Jean-Jacques -x y- --',
  'naïve façade cœur Œuvre',
  'Ångström Ω Kelvin K',
  '😀 emoji 👩‍🔬 scientist',
  ' nbsp em　ideographic﻿bom\u0085nel',
  'ﾊﾝｶｸ ＦＵＬＬ',
  'Ⅻ ⅻ ① ²',
  'x̣́ stacked marks',
  'עִבְרִית العَرَبِيَّة',
  '中文 日本語 한국어',
  ...RICH_MARKDOWN.split('\n'),
];

const TYPED = ['', 'a', 'A', 'AB', 'Ab', 'É', 'ÉC', '1', '1A', 'aB', 'ß', 'Σ'];

describe('TypeScript rules against the core', () => {
  it('flatten, title, stats and features agree on every document', () => {
    const docs = [...realDocuments(), ...SHAPED_DOCUMENTS].map(
      (doc) => NoteDocSchema.parse(doc) as NoteDoc,
    );
    for (const doc of docs) {
      const json = JSON.stringify(doc);
      expect(core.flattenDocJson(json)).toBe(flattenDoc(doc));
      expect(core.deriveTitleJson(json, 'Untitled')).toBe(deriveTitle(doc, 'Untitled'));
      expect(core.docStatsJson(json)).toEqual(docStats(doc));
      for (const feature of ['image', 'drawing', 'table'] as const) {
        expect(core.docHasFeatureJson(json, feature)).toBe(docHasFeature(doc, feature));
      }
    }
  });

  it('search folding agrees', () => {
    for (const value of STRINGS) expect(core.searchFold(value), value).toBe(fold(value));
  });

  it('vocabulary rules agree', () => {
    for (const value of STRINGS) {
      expect(core.foldKey(value), value).toBe(foldKey(value));
      expect(core.normalizeTerm(value), value).toBe(normalizeTerm(value));
      expect(core.wordsIn(value), value).toEqual(wordsIn(value));
      expect(core.wordAtEnd(value), value).toBe(wordAtEnd(value));
      expect(core.isLowerCase(value), value).toBe(isLowerCase(value));
      for (const typed of TYPED) {
        expect(core.adaptCase(value, typed), `${value} / ${typed}`).toBe(
          adaptCase(value, typed),
        );
      }
      for (const character of value) {
        expect(core.isVocabularyWordCharacter(character), character).toBe(
          isVocabularyWordCharacter(character),
        );
      }
    }
  });

  it('every code point folds the same way, one at a time', () => {
    // Exhaustive over the Basic Multilingual Plane and the supplementary
    // letters a student could type: the per-code-point fold is where a
    // Unicode-version difference would hide.
    for (let cp = 0; cp < 0x30000; cp += 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const character = String.fromCodePoint(cp);
      if (core.foldKey(character) !== foldKey(character)) {
        expect(core.foldKey(character), `U+${cp.toString(16)}`).toBe(foldKey(character));
      }
    }
  });
});
