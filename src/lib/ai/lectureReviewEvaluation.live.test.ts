/**
 * The lecture review against a real provider. Skipped unless asked for.
 *
 *   NOTABENE_REVIEW_EVAL=mistral NOTABENE_REVIEW_EVAL_KEY=… pnpm eval:review
 *
 * Optional: NOTABENE_REVIEW_EVAL_MODEL, NOTABENE_REVIEW_EVAL_BASE_URL (a local
 * runtime; `ollama`, `lmstudio` and `apple` need no key), and
 * NOTABENE_REVIEW_EVAL_CASES (comma-separated ids). Synthetic lectures only.
 * Results are printed and written to `review-eval/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { noteUnits } from '@/lib/review/lecture';
import { parseLocalDay } from '@/lib/timetable/meetings';
import { REVIEW_EVALUATION_CASES } from './fixtures/lectureReviewEvaluation';
import { requestLectureReview } from './lectureReview';
import {
  formatReviewEvaluation,
  scoreReviewCase,
  type ReviewCaseResult,
} from './lectureReviewEvaluation';
import { providerById } from './providers';

const providerId = process.env.NOTABENE_REVIEW_EVAL;
/** `off` is the control for the slides' own prompt. */
const withSlides = process.env.NOTABENE_REVIEW_EVAL_SLIDES !== 'off';
const only = process.env.NOTABENE_REVIEW_EVAL_CASES?.split(',').map((id) => id.trim());

describe.skipIf(!providerId)('lecture review against a live provider', () => {
  const results: (ReviewCaseResult & { proposals: unknown })[] = [];
  const definition = providerById(providerId ?? '');
  const model =
    process.env.NOTABENE_REVIEW_EVAL_MODEL ??
    definition?.featureDefaults?.review ??
    definition?.defaultModel ??
    '';
  const label = `${definition?.label} ${model}`;

  for (const testCase of REVIEW_EVALUATION_CASES.filter(
    (entry) => !only || only.includes(entry.id),
  )) {
    it(
      testCase.id,
      async () => {
        if (!definition) throw new Error(`unknown provider ${providerId}`);
        const apiKey = process.env.NOTABENE_REVIEW_EVAL_KEY ?? '';
        if (definition.requiresKey && !apiKey)
          throw new Error('NOTABENE_REVIEW_EVAL_KEY is required for this provider');
        const started = Date.now();
        try {
          const result = await requestLectureReview({
            provider: {
              definition,
              baseUrl:
                process.env.NOTABENE_REVIEW_EVAL_BASE_URL ?? definition.defaultBaseUrl,
              apiKey,
              model,
            },
            units: noteUnits(testCase.doc),
            said: testCase.said,
            slides: withSlides ? testCase.slides : undefined,
            recordingId: testCase.recordingId,
            kinds: new Set(['missed', 'stressed', 'task']),
            day: parseLocalDay(testCase.day),
            existingTasks: [],
            language: testCase.language,
          });
          results.push({
            ...scoreReviewCase(testCase, { ...result, wallMs: Date.now() - started }),
            proposals: result.proposals,
          });
        } catch (error) {
          results.push({
            ...scoreReviewCase(testCase, {
              proposals: [],
              unreadable: 0,
              wallMs: Date.now() - started,
              error: error instanceof Error ? error.message : String(error),
            }),
            proposals: [],
          });
        }
        expect(results.at(-1)?.error).toBeUndefined();
      },
      10 * 60_000,
    );
  }

  afterAll(() => {
    if (!results.length) return;
    process.stdout.write(`\n${formatReviewEvaluation(label, results)}\n\n`);
    const directory = resolve(__dirname, '../../../review-eval');
    mkdirSync(directory, { recursive: true });
    const name = `${label.replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    writeFileSync(resolve(directory, name), JSON.stringify(results, null, 2));
  });
});
