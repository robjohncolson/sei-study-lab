import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CatalogSchema } from '../packages/shared/src/index.js';
import {
  PRACTICE_AI_PRIVACY_NOTICE,
  PRACTICE_AI_WARNING,
  PRACTICE_VERDICT_LABELS,
} from '../packages/shared/src/practice-feedback.js';
import {
  buildPracticeFeedbackRequest,
  PRACTICE_CASE_SYSTEM_PROMPT,
  PRACTICE_MAX_OUTPUT_TOKENS,
  PRACTICE_SHORT_SYSTEM_PROMPT,
  PracticeFeedbackOutputError,
  PracticeFeedbackRequestError,
  validatePracticeFeedbackOutput,
} from '../apps/server/src/ai/practice-feedback.js';

const catalog = CatalogSchema.parse(JSON.parse(readFileSync('content/catalog.json', 'utf8')));
const shortTask = catalog.tasks.find(item => item.kind === 'short')!;
const caseTask = catalog.tasks.find(item => item.kind === 'case')!;
const mcTask = catalog.tasks.find(item => item.kind === 'mc')!;
const writingTask = catalog.tasks.find(item => item.kind === 'writing')!;

describe('practice feedback shared notices and labels', () => {
  it('exports the exact privacy notice, warning, and verdict labels', () => {
    expect(PRACTICE_AI_PRIVACY_NOTICE).toBe(
      "Sends this practice prompt, its reference notes/sources, and your written response to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.",
    );
    expect(PRACTICE_AI_WARNING).toBe(
      'Provisional AI coaching. Unofficial—does not change your recorded attempt or establish independent evidence.',
    );
    expect(PRACTICE_VERDICT_LABELS).toEqual({
      on_track: 'On track',
      close: 'Close',
      needs_work: 'Needs work',
    });
    expect(PRACTICE_MAX_OUTPUT_TOKENS).toBe(320);
  });
});

describe('buildPracticeFeedbackRequest', () => {
  it('builds an allowlisted short-answer request preserving raw response text and deterministic preview hash', () => {
    const response = '  English proficiency via WIDA Screener.  ';
    const request = buildPracticeFeedbackRequest({
      task: shortTask,
      catalog,
      response,
      model: 'deepseek-flash',
    });

    const expectedSkills = shortTask.skillIds.map(
      id => catalog.skills.find(skill => skill.id === id)!.title,
    );
    const expectedSources = shortTask.sourceRefs.map(id => {
      const source = catalog.sources.find(item => item.id === id)!;
      return { title: source.title, excerpt: source.excerpt };
    });

    expect(request.sentData).toEqual({
      kind: 'short',
      title: shortTask.title,
      prompt: shortTask.prompt,
      referenceGuidance: shortTask.answerKey?.feedback ?? null,
      skills: expectedSkills,
      sources: expectedSources,
      response,
    });
    expect(request.messages).toHaveLength(2);
    expect(request.messages[0]).toEqual({ role: 'system', content: PRACTICE_SHORT_SYSTEM_PROMPT });
    expect(JSON.parse(request.messages[1].content)).toEqual(request.sentData);
    expect(request.previewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(
      buildPracticeFeedbackRequest({ task: shortTask, catalog, response, model: 'deepseek-flash' }).previewSha256,
    ).toBe(request.previewSha256);

    for (const changed of [
      { response: 'Different response' },
      { model: 'deepseek-other' },
      { task: { ...shortTask, prompt: 'Updated prompt' } },
      { task: { ...shortTask, title: 'Updated title' } },
    ]) {
      expect(
        buildPracticeFeedbackRequest({
          task: shortTask,
          catalog,
          response,
          model: 'deepseek-flash',
          ...changed,
        }).previewSha256,
      ).not.toBe(request.previewSha256);
    }
  });

  it('builds a case request with case system prompt, null referenceGuidance when absent, and truncated source excerpts', () => {
    const longExcerpt = 'A'.repeat(750);
    const shortExcerpt = 'B'.repeat(600);
    const customCatalog = {
      skills: [{ id: 'skill-1', version: 1, title: 'Academic Language', status: 'source_checked' as const }],
      sources: [
        {
          id: 'src-long',
          url: 'https://example.org/long',
          title: 'Long Source',
          retrievedAt: null,
          sha256: null,
          excerpt: longExcerpt,
          reviewState: 'source_compared' as const,
          version: 1,
        },
        {
          id: 'src-exact',
          url: 'https://example.org/exact',
          title: 'Exact Source',
          retrievedAt: null,
          sha256: null,
          excerpt: shortExcerpt,
          reviewState: 'source_compared' as const,
          version: 1,
        },
      ],
    };
    const syntheticCase = {
      ...caseTask,
      answerKey: undefined,
      skillIds: ['skill-1'],
      sourceRefs: ['src-long', 'src-exact'],
    };

    const request = buildPracticeFeedbackRequest({
      task: syntheticCase,
      catalog: customCatalog,
      response: 'Separate language proficiency from content reasoning.',
      model: 'deepseek-flash',
    });

    expect(request.messages[0]).toEqual({ role: 'system', content: PRACTICE_CASE_SYSTEM_PROMPT });
    expect(request.sentData.kind).toBe('case');
    expect(request.sentData.referenceGuidance).toBeNull();
    expect(request.sentData.skills).toEqual(['Academic Language']);
    expect(request.sentData.sources).toHaveLength(2);
    expect(request.sentData.sources[0].title).toBe('Long Source');
    expect(request.sentData.sources[0].excerpt.length).toBeLessThanOrEqual(600);
    expect(request.sentData.sources[0].excerpt.startsWith('A'.repeat(590))).toBe(true);
    expect(request.sentData.sources[1]).toEqual({ title: 'Exact Source', excerpt: shortExcerpt });
  });

  it('rejects mc and writing tasks with PracticeFeedbackRequestError', () => {
    for (const disallowed of [mcTask, writingTask]) {
      let caught: unknown;
      try {
        buildPracticeFeedbackRequest({
          task: disallowed,
          catalog,
          response: 'Valid text',
          model: 'deepseek-flash',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(PracticeFeedbackRequestError);
      expect((caught as PracticeFeedbackRequestError).statusCode).toBe(400);
    }
  });

  it('rejects blank and oversized responses, and accepts the 15,000-character boundary', () => {
    for (const bad of ['', '   ', '\n\t  ', 'x'.repeat(15_001), ` ${'x'.repeat(15_000)}`]) {
      expect(() =>
        buildPracticeFeedbackRequest({
          task: shortTask,
          catalog,
          response: bad,
          model: 'deepseek-flash',
        }),
      ).toThrow(PracticeFeedbackRequestError);
    }

    expect(() =>
      buildPracticeFeedbackRequest({
        task: shortTask,
        catalog,
        response: 'x'.repeat(15_000),
        model: 'deepseek-flash',
      }),
    ).not.toThrow();

    expect(() =>
      buildPracticeFeedbackRequest({
        task: caseTask,
        catalog,
        response: ` ${'x'.repeat(14_998)} `,
        model: 'deepseek-flash',
      }),
    ).not.toThrow();
  });
});

describe('validatePracticeFeedbackOutput', () => {
  it.each(['on_track', 'close', 'needs_work'] as const)(
    'accepts valid %s output and trims ordinary surrounding spaces',
    verdict => {
      const parsed = validatePracticeFeedbackOutput(
        JSON.stringify({
          verdict,
          feedback: '  You identified the core distinction clearly.  ',
          nextStep: '  Name WIDA Screener explicitly next time.  ',
        }),
        'short',
      );
      expect(parsed).toEqual({
        verdict,
        feedback: 'You identified the core distinction clearly.',
        nextStep: 'Name WIDA Screener explicitly next time.',
      });
    },
  );

  it('enforces exact kind-specific length limits on short vs case', () => {
    expect(() =>
      validatePracticeFeedbackOutput(
        JSON.stringify({ verdict: 'on_track', feedback: 'a'.repeat(500), nextStep: 'b'.repeat(180) }),
        'short',
      ),
    ).not.toThrow();
    expect(() =>
      validatePracticeFeedbackOutput(
        JSON.stringify({ verdict: 'on_track', feedback: 'a'.repeat(501), nextStep: 'b'.repeat(180) }),
        'short',
      ),
    ).toThrow(PracticeFeedbackOutputError);
    expect(() =>
      validatePracticeFeedbackOutput(
        JSON.stringify({ verdict: 'on_track', feedback: 'a'.repeat(500), nextStep: 'b'.repeat(181) }),
        'short',
      ),
    ).toThrow(PracticeFeedbackOutputError);

    expect(() =>
      validatePracticeFeedbackOutput(
        JSON.stringify({ verdict: 'close', feedback: 'a'.repeat(650), nextStep: 'b'.repeat(200) }),
        'case',
      ),
    ).not.toThrow();
    expect(() =>
      validatePracticeFeedbackOutput(
        JSON.stringify({ verdict: 'close', feedback: 'a'.repeat(651), nextStep: 'b'.repeat(200) }),
        'case',
      ),
    ).toThrow(PracticeFeedbackOutputError);
    expect(() =>
      validatePracticeFeedbackOutput(
        JSON.stringify({ verdict: 'close', feedback: 'a'.repeat(650), nextStep: 'b'.repeat(201) }),
        'case',
      ),
    ).toThrow(PracticeFeedbackOutputError);
  });

  it('rejects malformed JSON, extra keys, missing keys, bad verdicts, blanks, and control characters', () => {
    const valid = { verdict: 'on_track', feedback: 'Good reasoning.', nextStep: 'Keep practicing.' };
    const invalidCases = [
      '',
      'not json',
      'null',
      '[]',
      JSON.stringify({ verdict: 'on_track', feedback: 'Good reasoning.' }),
      JSON.stringify({ ...valid, extra: 'nope' }),
      JSON.stringify({ ...valid, verdict: 'correct' }),
      JSON.stringify({ ...valid, verdict: 'pass' }),
      JSON.stringify({ ...valid, feedback: '' }),
      JSON.stringify({ ...valid, feedback: '   ' }),
      JSON.stringify({ ...valid, nextStep: '' }),
      JSON.stringify({ ...valid, nextStep: '   ' }),
      JSON.stringify({ ...valid, feedback: '\nGood reasoning.' }),
      JSON.stringify({ ...valid, feedback: 'Good\treasoning.' }),
      JSON.stringify({ ...valid, feedback: 'Good\u0000reasoning.' }),
      JSON.stringify({ ...valid, nextStep: 'Keep\u007fgoing.' }),
      JSON.stringify({ ...valid, nextStep: 'Keep\u0085going.' }),
      JSON.stringify({ ...valid, nextStep: 'Keep going.\r' }),
    ];

    for (const raw of invalidCases) {
      expect(() => validatePracticeFeedbackOutput(raw, 'short')).toThrow(PracticeFeedbackOutputError);
      expect(() => validatePracticeFeedbackOutput(raw, 'case')).toThrow(PracticeFeedbackOutputError);
    }
  });
});
