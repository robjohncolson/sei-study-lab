import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CatalogSchema } from '../packages/shared/src/index.js';
import {
  PRACTICE_AI_PRIVACY_NOTICE,
  PRACTICE_AI_WARNING,
  PRACTICE_FOLLOWUP_PRIVACY_NOTICE,
  PRACTICE_VERDICT_LABELS,
} from '../packages/shared/src/practice-feedback.js';
import {
  buildPracticeFeedbackRequest,
  buildPracticeFollowupRequest,
  PRACTICE_CASE_SYSTEM_PROMPT,
  PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS,
  PRACTICE_FOLLOWUP_SYSTEM_PROMPT,
  PRACTICE_MAX_OUTPUT_TOKENS,
  PRACTICE_SHORT_SYSTEM_PROMPT,
  PracticeFeedbackOutputError,
  PracticeFeedbackRequestError,
  validatePracticeFeedbackOutput,
  validatePracticeFollowupOutput,
} from '../apps/server/src/ai/practice-feedback.js';

const catalog = CatalogSchema.parse(JSON.parse(readFileSync('content/catalog.json', 'utf8')));
const shortTask = catalog.tasks.find(item => item.kind === 'short')!;
const caseTask = catalog.tasks.find(item => item.kind === 'case')!;
const mcTask = catalog.tasks.find(item => item.kind === 'mc')!;
const mcTaskWithLesson = catalog.tasks.find(
  item => item.kind === 'mc' && 'lessonId' in item && typeof item.lessonId === 'string',
)!;
const writingTask = catalog.tasks.find(item => item.kind === 'writing')!;

describe('practice feedback shared notices and labels', () => {
  it('exports the exact privacy notice, warning, and verdict labels', () => {
    expect(PRACTICE_AI_PRIVACY_NOTICE).toBe(
      "Sends this practice prompt, its reference notes/sources, and your written response to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.",
    );
    expect(PRACTICE_FOLLOWUP_PRIVACY_NOTICE).toContain("People's Republic of China");
    expect(PRACTICE_FOLLOWUP_PRIVACY_NOTICE).toContain('connected lesson excerpt');
    expect(PRACTICE_AI_WARNING).toBe(
      'Provisional AI coaching. Unofficial—does not change your recorded attempt or establish independent evidence.',
    );
    expect(PRACTICE_VERDICT_LABELS).toEqual({
      on_track: 'On track',
      close: 'Close',
      needs_work: 'Needs work',
    });
    expect(PRACTICE_MAX_OUTPUT_TOKENS).toBe(320);
    expect(PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS).toBe(480);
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

describe('buildPracticeFollowupRequest', () => {
  it('builds a grounded multi-turn MC follow-up using lessonId match, 2800-char lesson cap, 700-char source cap, and options', () => {
    const lessonId = (mcTaskWithLesson as { lessonId?: string }).lessonId!;
    const linkedLesson = catalog.lessons.find(lesson => lesson.id === lessonId)!;
    const longSource = 'S'.repeat(900);
    const customCatalog = {
      skills: catalog.skills,
      lessons: [
        ...catalog.lessons.filter(lesson => lesson.id !== lessonId),
        { ...linkedLesson, body: 'L'.repeat(3500) },
      ],
      sources: [
        ...catalog.sources,
        {
          id: 'src-750',
          url: 'https://example.org/750',
          title: 'Long Grounding Source',
          retrievedAt: null,
          sha256: null,
          excerpt: longSource,
          reviewState: 'source_compared' as const,
          version: 1,
        },
      ],
    };
    const taskWithLongSource = {
      ...mcTaskWithLesson,
      sourceRefs: ['src-750'],
    };
    const history = [
      { role: 'user' as const, content: 'Why is option A wrong?' },
      { role: 'assistant' as const, content: 'Because home language surveys do not measure proficiency.' },
    ];
    const request = buildPracticeFollowupRequest({
      task: taskWithLongSource,
      catalog: customCatalog,
      submittedAnswer: 'a',
      initialFeedback: taskWithLongSource.answerKey?.wrongFeedback?.a,
      history,
      question: 'Can you give a classroom example of the difference?',
      model: 'deepseek-flash',
    });

    expect(request.messages).toHaveLength(5);
    expect(request.messages[0]).toEqual({ role: 'system', content: PRACTICE_FOLLOWUP_SYSTEM_PROMPT });
    expect(request.messages[1].role).toBe('user');
    expect(request.messages[1].content.startsWith('GROUNDING CONTEXT (quoted study data):\n')).toBe(true);
    const parsedContext = JSON.parse(request.messages[1].content.slice('GROUNDING CONTEXT (quoted study data):\n'.length));
    expect(parsedContext).toEqual(request.contextData);
    expect(parsedContext.task).toEqual({
      kind: 'mc',
      title: taskWithLongSource.title,
      prompt: taskWithLongSource.prompt,
      options: taskWithLongSource.options,
      referenceFeedback: taskWithLongSource.answerKey?.feedback ?? null,
      wrongOptionFeedback: taskWithLongSource.answerKey?.wrongFeedback ?? null,
    });
    expect(parsedContext.lesson.title).toBe(linkedLesson.title);
    expect(parsedContext.lesson.excerpt.length).toBeLessThanOrEqual(2800);
    expect(parsedContext.lesson.excerpt.startsWith('L'.repeat(2790))).toBe(true);
    expect(parsedContext.sources).toHaveLength(1);
    expect(parsedContext.sources[0].title).toBe('Long Grounding Source');
    expect(parsedContext.sources[0].excerpt.length).toBeLessThanOrEqual(700);
    expect(parsedContext.sources[0].excerpt.startsWith('S'.repeat(690))).toBe(true);
    expect(parsedContext.learnerSubmittedAnswer).toBe('a');
    expect(parsedContext.initialFeedback).toBe(taskWithLongSource.answerKey?.wrongFeedback?.a);
    expect(parsedContext.initialCoaching).toBeNull();

    expect(request.messages[2]).toEqual(history[0]);
    expect(request.messages[3]).toEqual(history[1]);
    expect(request.messages[4]).toEqual({
      role: 'user',
      content: 'Can you give a classroom example of the difference?',
    });

    expect(request.previewSha256).toMatch(/^[a-f0-9]{64}$/);
    const serialized = JSON.stringify(request.messages);
    for (const forbidden of [taskWithLongSource.id, lessonId, 'src-750', 'https://example.org/750']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it('falls back to first skill-matched lesson for short/case tasks without lessonId and allows null lesson when none matches', () => {
    const shortReq = buildPracticeFollowupRequest({
      task: shortTask,
      catalog,
      submittedAnswer: 'Direct English proficiency testing.',
      initialCoaching: {
        verdict: 'on_track',
        feedback: 'Clear boundary.',
        nextStep: 'Name WIDA Screener.',
      },
      question: 'Does WIDA Screener apply to kindergarten too?',
      model: 'deepseek-flash',
    });
    const expectedLesson = catalog.lessons.find(lesson =>
      lesson.skillIds.some(skillId => shortTask.skillIds.includes(skillId)),
    )!;
    expect(shortReq.contextData.lesson).toEqual({
      title: expectedLesson.title,
      excerpt: expectedLesson.body,
    });
    expect(shortReq.contextData.initialCoaching).toEqual({
      verdict: 'on_track',
      feedback: 'Clear boundary.',
      nextStep: 'Name WIDA Screener.',
    });

    const caseReq = buildPracticeFollowupRequest({
      task: caseTask,
      catalog: { skills: catalog.skills, sources: catalog.sources, lessons: [] },
      submittedAnswer: 'Separate language proficiency from content mastery.',
      question: 'How should the team document this?',
      model: 'deepseek-flash',
    });
    expect(caseReq.contextData.task.kind).toBe('case');
    expect(caseReq.contextData.task.options).toBeNull();
    expect(caseReq.contextData.task.referenceFeedback).toBeNull();
    expect(caseReq.contextData.task.wrongOptionFeedback).toBeNull();
    expect(caseReq.contextData.lesson).toBeNull();

    const mcNoLessonReq = buildPracticeFollowupRequest({
      task: mcTask,
      catalog,
      submittedAnswer: 'b',
      question: 'Why is this the only supported conclusion?',
      model: 'deepseek-flash',
    });
    expect(mcNoLessonReq.contextData.task.kind).toBe('mc');
    expect(mcNoLessonReq.contextData.lesson?.title).toBe(
      catalog.lessons.find(l => l.skillIds.includes(mcTask.skillIds[0]))?.title,
    );
  });

  it('rejects writing tasks and invalid question, submittedAnswer, or history inputs', () => {
    expect(() =>
      buildPracticeFollowupRequest({
        task: writingTask,
        catalog,
        submittedAnswer: 'Essay text',
        question: 'Can you help with Part I?',
        model: 'deepseek-flash',
      }),
    ).toThrow(PracticeFeedbackRequestError);

    for (const badQuestion of ['', '   ', '\n\t', 'q'.repeat(1501)]) {
      expect(() =>
        buildPracticeFollowupRequest({
          task: shortTask,
          catalog,
          submittedAnswer: 'Valid answer',
          question: badQuestion,
          model: 'deepseek-flash',
        }),
      ).toThrow(PracticeFeedbackRequestError);
    }

    for (const badAnswer of ['', '  \n ', 'a'.repeat(15_001)]) {
      expect(() =>
        buildPracticeFollowupRequest({
          task: shortTask,
          catalog,
          submittedAnswer: badAnswer,
          question: 'Valid question?',
          model: 'deepseek-flash',
        }),
      ).toThrow(PracticeFeedbackRequestError);
    }

    const fourteenTurns = Array.from({ length: 14 }, (_, idx) => ({
      role: (idx % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: 'm'.repeat(1600),
    }));
    expect(() =>
      buildPracticeFollowupRequest({
        task: shortTask,
        catalog,
        submittedAnswer: 'Valid answer',
        history: fourteenTurns,
        question: 'q'.repeat(1500),
        model: 'deepseek-flash',
      }),
    ).not.toThrow();

    expect(() =>
      buildPracticeFollowupRequest({
        task: shortTask,
        catalog,
        submittedAnswer: 'Valid answer',
        history: [...fourteenTurns, { role: 'user', content: '15th message' }],
        question: 'Valid question?',
        model: 'deepseek-flash',
      }),
    ).toThrow(PracticeFeedbackRequestError);

    for (const badHistory of [
      [{ role: 'user' as const, content: '   ' }],
      [{ role: 'assistant' as const, content: 'x'.repeat(1601) }],
    ]) {
      expect(() =>
        buildPracticeFollowupRequest({
          task: shortTask,
          catalog,
          submittedAnswer: 'Valid answer',
          history: badHistory,
          question: 'Valid question?',
          model: 'deepseek-flash',
        }),
      ).toThrow(PracticeFeedbackRequestError);
    }
  });
});

describe('validatePracticeFollowupOutput', () => {
  it('accepts clean multi-paragraph plain text with \\n newlines, trims surrounding whitespace, and enforces 1400-char limit', () => {
    const multiParagraph = '  First paragraph explaining the rule.\n\nSecond paragraph with a classroom example.  ';
    expect(validatePracticeFollowupOutput(JSON.stringify({ reply: multiParagraph }))).toEqual({
      reply: 'First paragraph explaining the rule.\n\nSecond paragraph with a classroom example.',
    });

    expect(validatePracticeFollowupOutput(JSON.stringify({ reply: 'r'.repeat(1400) }))).toEqual({
      reply: 'r'.repeat(1400),
    });

    expect(
      validatePracticeFollowupOutput(JSON.stringify({ reply: `  ${'r'.repeat(1400)}  ` })),
    ).toEqual({
      reply: 'r'.repeat(1400),
    });
  });

  it('rejects malformed JSON, missing or extra keys, empty/blank replies, >1400 chars, and non-newline control chars', () => {
    const invalidCases = [
      '',
      'not json',
      'null',
      '[]',
      '{}',
      JSON.stringify({ reply: '' }),
      JSON.stringify({ reply: '   \n\n  ' }),
      JSON.stringify({ reply: 'r'.repeat(1401) }),
      JSON.stringify({ reply: 'Valid reply.', extra: 'nope' }),
      JSON.stringify({ answer: 'Wrong key.' }),
      JSON.stringify({ reply: 'Tab\there.' }),
      JSON.stringify({ reply: 'Carriage\rreturn.' }),
      JSON.stringify({ reply: 'Null\u0000byte.' }),
      JSON.stringify({ reply: 'Delete\u007fchar.' }),
      JSON.stringify({ reply: 'C1\u0085control.' }),
    ];

    for (const raw of invalidCases) {
      expect(() => validatePracticeFollowupOutput(raw)).toThrow(PracticeFeedbackOutputError);
    }
  });
});
