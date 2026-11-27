import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogSchema } from '../../packages/shared/src/index.js';
import {
  PRACTICE_AI_PRIVACY_NOTICE,
  PRACTICE_AI_WARNING,
} from '../../packages/shared/src/practice-feedback.js';
import { createSeiServer } from './src/app.js';
import { createHostedSeiServer, HOSTED_CSRF_TOKEN } from './src/hosted-app.js';
import { readHostedConfig } from './src/hosted-config.js';
import { readAiConfig } from './src/ai/ai-config.js';
import { estimateCostMicroUsd } from './src/ai/budget.js';
import { SqliteAiStorage } from './src/ai/sqlite-ai-storage.js';
import {
  buildPracticeFeedbackRequest,
  buildPracticeFollowupRequest,
  PRACTICE_CASE_SYSTEM_PROMPT,
  PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS,
  PRACTICE_FOLLOWUP_SYSTEM_PROMPT,
  PRACTICE_INVALID_OUTPUT,
  PRACTICE_MAX_OUTPUT_TOKENS,
  PRACTICE_SHORT_SYSTEM_PROMPT,
} from './src/ai/practice-feedback.js';

const catalog = CatalogSchema.parse(JSON.parse(readFileSync('content/catalog.json', 'utf8')));
const shortTask = catalog.tasks.find(item => item.kind === 'short')!;
const caseTask = catalog.tasks.find(item => item.kind === 'case')!;
const mcTask = catalog.tasks.find(item => item.kind === 'mc')!;
const mcTaskWithLesson = catalog.tasks.find(
  item => item.kind === 'mc' && 'lessonId' in item && typeof item.lessonId === 'string',
)!;
const writingTask = catalog.tasks.find(item => item.kind === 'writing')!;
const day = '2026-11-09';
const fakeKey = 'synthetic-provider-key-NEVER-REAL';
const keyed = { DEEPSEEK_API_KEY: fakeKey };

const envelope = (
  content = JSON.stringify({
    verdict: 'close',
    feedback: 'You identified language assessment, but specify direct English proficiency assessment.',
    nextStep: 'Name WIDA Screener or direct English proficiency testing separately from survey data.',
  }),
  usage = true,
) => ({
  choices: [{ message: { content }, finish_reason: 'stop' }],
  ...(usage ? { usage: { prompt_tokens: 100, completion_tokens: 10 } } : {}),
});

const apps: Awaited<ReturnType<typeof createSeiServer>>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const app of apps.splice(0)) await app.close();
  vi.restoreAllMocks();
});

async function setup(
  env: NodeJS.ProcessEnv = keyed,
  response: typeof globalThis.fetch = async () => Response.json(envelope()),
  task = shortTask,
  customCatalog = catalog,
) {
  const fetch = vi.fn<typeof globalThis.fetch>(response);
  const reserve = vi.spyOn(SqliteAiStorage.prototype, 'reserve');
  const settle = vi.spyOn(SqliteAiStorage.prototype, 'settleUsage');
  const usage = vi.spyOn(SqliteAiStorage.prototype, 'usage');
  const finish = vi.spyOn(SqliteAiStorage.prototype, 'finish');
  const app = await createSeiServer({
    dbPath: ':memory:',
    catalog: customCatalog,
    env: {},
    ai: { env, fetch },
    clock: () => new Date('2026-11-09T17:00:00.000Z'),
  });
  apps.push(app);
  const session = await app.inject({ url: '/api/session', headers: { host: '127.0.0.1:4317' } });
  const headers = {
    host: '127.0.0.1:4317',
    origin: 'http://127.0.0.1:4317',
    cookie: String(session.headers['set-cookie']).split(';')[0],
    'x-csrf-token': session.json().csrfToken,
  };
  const post = (url: string, payload: object) => app.inject({ method: 'POST', url, headers, payload });
  const body = {
    taskId: task.id,
    taskVersion: task.version,
    response: 'Separate the home language survey from direct English proficiency assessment.',
  };
  const preview = () => post('/api/practice-feedback/preview', body);
  const previewSha256 = task.kind === 'short' || task.kind === 'case'
    ? buildPracticeFeedbackRequest({
      task,
      catalog: customCatalog,
      response: body.response,
      model: 'deepseek-flash',
    }).previewSha256
    : 'a'.repeat(64);
  const payload = { ...body, previewSha256, consent: true };
  return { app, headers, post, fetch, body, payload, preview, reserve, settle, usage, finish };
}

describe('consented practice coaching routes with mocked provider transport', () => {
  it('does no ledger access or fetch without a key, and reports unavailable', async () => {
    const { app, headers, post, payload, usage, reserve, fetch } = await setup({});
    const status = await app.inject({ url: '/api/practice-feedback/status', headers });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({
      available: false,
      model: 'deepseek-flash',
      privacyNotice: PRACTICE_AI_PRIVACY_NOTICE,
      remainingPracticeRequestsToday: 0,
    });
    expect(status.json().reason).toContain('no provider key configured');
    expect((await post('/api/practice-feedback', payload)).statusCode).toBe(501);
    expect((await post('/api/practice-feedback', { ...payload, taskId: 'stale-task' })).statusCode).toBe(501);
    expect(usage).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('previews short and case tasks without ledger access or fetch', async () => {
    const { preview, body, reserve, usage, settle, fetch } = await setup();
    const shortPreview = await preview();
    expect(shortPreview.statusCode).toBe(200);
    expect(shortPreview.json()).toMatchObject({
      available: true,
      model: 'deepseek-flash',
      privacyNotice: PRACTICE_AI_PRIVACY_NOTICE,
      sentData: {
        kind: 'short',
        title: shortTask.title,
        prompt: shortTask.prompt,
        referenceGuidance: shortTask.answerKey?.feedback ?? null,
        response: body.response,
      },
    });
    expect(shortPreview.json().previewSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(reserve).not.toHaveBeenCalled();
    expect(usage).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    const caseSetup = await setup(keyed, undefined, caseTask);
    const casePreview = await caseSetup.preview();
    expect(casePreview.statusCode).toBe(200);
    expect(casePreview.json().sentData.kind).toBe('case');
    expect(casePreview.json().sentData.sources.every((s: { excerpt: string }) => s.excerpt.length <= 600)).toBe(true);
    expect(caseSetup.reserve).not.toHaveBeenCalled();
    expect(caseSetup.fetch).not.toHaveBeenCalled();
  });

  it.each([undefined, false, 'true'])('requires explicit literal consent (%s)', async consent => {
    const { post, payload, reserve, fetch } = await setup();
    const result = await post('/api/practice-feedback', { ...payload, consent });
    expect(result.statusCode).toBe(400);
    expect(result.json().error).toBe('Explicit consent is required before sending practice work to DeepSeek');
    expect(reserve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects stale tasks, non-short/case tasks, previewSha256 mismatch, blank/oversized response, and extra fields before reserve/fetch', async () => {
    const { post, payload, body, reserve, fetch } = await setup();
    for (const url of ['/api/practice-feedback/preview', '/api/practice-feedback']) {
      const input = url.endsWith('/preview') ? body : payload;
      expect((await post(url, { ...input, taskId: 'missing-task' })).statusCode).toBe(409);
      expect((await post(url, { ...input, taskVersion: 999 })).statusCode).toBe(409);
      expect((await post(url, { ...input, taskId: mcTask.id, taskVersion: mcTask.version })).statusCode).toBe(400);
      expect((await post(url, { ...input, taskId: writingTask.id, taskVersion: writingTask.version })).statusCode).toBe(400);
      for (const response of ['', ' \n\t ', 'x'.repeat(15_001)]) {
        expect((await post(url, { ...input, response })).statusCode).toBe(400);
      }
      expect((await post(url, { ...input, extraField: 'nope' })).statusCode).toBe(400);
    }
    const mismatch = await post('/api/practice-feedback', { ...payload, previewSha256: '0'.repeat(64) });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json().error).toContain('The preview changed');
    expect(reserve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects untrusted origin and missing CSRF token', async () => {
    const { app, headers, payload } = await setup();
    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/practice-feedback/preview',
      headers: { ...headers, origin: 'http://evil.example' },
      payload: { taskId: shortTask.id, taskVersion: shortTask.version, response: 'Test' },
    });
    expect(badOrigin.statusCode).toBe(403);
    const badCsrf = await app.inject({
      method: 'POST',
      url: '/api/practice-feedback',
      headers: { ...headers, 'x-csrf-token': 'invalid' },
      payload,
    });
    expect(badCsrf.statusCode).toBe(403);
  });

  it.each(['on_track', 'close', 'needs_work'] as const)(
    'returns %s for short tasks, verifies temperature: 0 and zero DB mutations',
    async verdict => {
      const feedback = 'You named the right separation between survey and assessment.';
      const nextStep = 'Cite WIDA Screener as the MA tool.';
      const { app, headers, post, payload, fetch, reserve, settle, finish } = await setup(
        keyed,
        async () => Response.json(envelope(JSON.stringify({ verdict, feedback, nextStep }))),
      );
      // Submit an existing attempt first to confirm practice coaching leaves all attempt/judgment/evidence tables untouched.
      const submitted = await post('/api/attempts', {
        taskId: shortTask.id,
        taskVersion: shortTask.version,
        answer: 'Initial attempt',
        hintCount: 0,
      });
      expect(submitted.statusCode).toBe(200);
      const storage = settle.mock.contexts[0] as SqliteAiStorage | undefined;
      const response = await post('/api/practice-feedback', payload);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        verdict,
        feedback,
        nextStep,
        model: 'deepseek-flash',
        warning: PRACTICE_AI_WARNING,
      });

      expect(reserve).toHaveBeenCalledWith(day, expect.any(Number), 1_500_000, 50);
      expect(settle).toHaveBeenCalledWith({
        day,
        reservedMicroUsd: expect.any(Number),
        costMicroUsd: 42,
        inputTokens: 100,
        outputTokens: 10,
        retainReservation: false,
      });

      const outbound = JSON.parse(String(fetch.mock.calls[0][1]?.body));
      expect(outbound).toMatchObject({
        max_tokens: PRACTICE_MAX_OUTPUT_TOKENS,
        temperature: 0,
        response_format: { type: 'json_object' },
        thinking: { type: 'disabled' },
      });
      expect(outbound.messages[0]).toEqual({ role: 'system', content: PRACTICE_SHORT_SYSTEM_PROMPT });
      expect(outbound.messages).toHaveLength(2);
      expect(new Headers(fetch.mock.calls[0][1]?.headers).get('authorization')).toBe(`Bearer ${fakeKey}`);
      for (const forbidden of [shortTask.id, fakeKey, 'owner', submitted.json().attempt.id]) {
        expect(String(fetch.mock.calls[0][1]?.body)).not.toContain(forbidden);
      }
      expect(response.body).not.toContain(fakeKey);
      expect(finish).not.toHaveBeenCalled();

      const activeStorage = storage ?? (settle.mock.contexts[0] as SqliteAiStorage);
      expect(activeStorage.store.db.prepare('SELECT count(*) AS n FROM ai_feedback_requests').get()?.n).toBe(0);
      expect(activeStorage.store.db.prepare('SELECT count(*) AS n FROM attempts').get()?.n).toBe(1);
      expect(activeStorage.store.db.prepare('SELECT count(*) AS n FROM judgments').get()?.n).toBe(1);
      expect(activeStorage.store.db.prepare('SELECT count(*) AS n FROM evidence_events').get()?.n).toBe(1);
      expect(activeStorage.store.db.prepare('SELECT count(*) AS n FROM native_flashcard_events').get()?.n).toBe(0);
      expect((await app.inject({ url: '/api/practice-feedback/status', headers })).json().remainingPracticeRequestsToday).toBe(49);
    },
  );

  it('uses the case system prompt and 650/200 limits for case tasks', async () => {
    const feedback = 'A'.repeat(600);
    const nextStep = 'B'.repeat(190);
    const { post, payload, fetch } = await setup(
      keyed,
      async () => Response.json(envelope(JSON.stringify({ verdict: 'on_track', feedback, nextStep }))),
      caseTask,
    );
    const response = await post('/api/practice-feedback', payload);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      verdict: 'on_track',
      feedback,
      nextStep,
      model: 'deepseek-flash',
      warning: PRACTICE_AI_WARNING,
    });
    const outbound = JSON.parse(String(fetch.mock.calls[0][1]?.body));
    expect(outbound).toMatchObject({ max_tokens: 320, temperature: 0 });
    expect(outbound.messages[0]).toEqual({ role: 'system', content: PRACTICE_CASE_SYSTEM_PROMPT });
  });

  it.each([
    'not json',
    JSON.stringify({ verdict: 'on_track', feedback: 'Good.', nextStep: 'Next.', extra: 1 }),
    JSON.stringify({ verdict: 'correct', feedback: 'Good.', nextStep: 'Next.' }),
    JSON.stringify({ verdict: 'close', feedback: 'x'.repeat(501), nextStep: 'Next.' }),
    JSON.stringify({ verdict: 'close', feedback: 'Good.', nextStep: 'x'.repeat(181) }),
    JSON.stringify({ verdict: 'close', feedback: 'Line\nbreak', nextStep: 'Next.' }),
  ])('returns 502 and charges actual usage on invalid provider output (%s)', async content => {
    const { post, payload, settle, finish } = await setup(keyed, async () => Response.json(envelope(content)));
    const response = await post('/api/practice-feedback', payload);
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toBe(PRACTICE_INVALID_OUTPUT);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ costMicroUsd: 42, retainReservation: false }));
    const storage = settle.mock.contexts[0] as SqliteAiStorage;
    for (const table of ['ai_feedback_requests', 'attempts', 'judgments', 'evidence_events']) {
      expect(storage.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
    }
    expect(finish).not.toHaveBeenCalled();
  });

  it.each([[429, 429], [500, 502]])('maps provider %i to safe %i without reading error bodies', async (providerStatus, status) => {
    const json = vi.fn(() => { throw new Error('Never read a provider error body'); });
    const { post, payload, settle } = await setup(keyed, async () => ({ ok: false, status: providerStatus, json } as unknown as Response));
    const response = await post('/api/practice-feedback', payload);
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toMatch(/Review the reference notes yourself\.$/);
    expect(json).not.toHaveBeenCalled();
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ retainReservation: true }));
  });

  it('releases an unreceived response reservation at zero cost', async () => {
    const { post, payload, settle } = await setup(keyed, async () => { throw new Error(fakeKey); });
    const response = await post('/api/practice-feedback', payload);
    expect(response.statusCode).toBe(502);
    expect(response.body).not.toContain(fakeKey);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ costMicroUsd: 0, retainReservation: false }));
  });

  it('times out a hung transport and settles zero cost', async () => {
    const { post, payload, fetch, settle } = await setup(keyed, () => new Promise(() => {}));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = post('/api/practice-feedback', payload);
    const responsePromise = Promise.resolve(pending);
    for (let index = 0; index < 100 && !fetch.mock.calls.length; index++) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(50_001);
    const response = await responsePromise;
    expect(response.statusCode).toBe(504);
    expect(response.json().error).toBe('The AI coaching request timed out. Review the reference notes yourself.');
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ costMicroUsd: 0, retainReservation: false }));
  });

  it('stops the 51st practice reservation while the essay route can still reserve', async () => {
    const { post, payload, reserve, fetch } = await setup();
    for (let index = 0; index < 50; index++) {
      expect((await post('/api/practice-feedback', payload)).statusCode).toBe(200);
    }
    const refused = await post('/api/practice-feedback', payload);
    expect(refused.statusCode).toBe(429);
    expect(refused.json().error).toBe('Daily AI coaching limit reached. Review the reference notes yourself.');
    expect(fetch).toHaveBeenCalledTimes(50);

    const mentor = catalog.mentorTexts.find(item => item.id === writingTask.mentorTextId)!;
    const attempt = await post('/api/attempts', {
      taskId: writingTask.id,
      taskVersion: writingTask.version,
      hintCount: 0,
      answer: {
        mentorTextId: mentor.id,
        mentorTextVersion: mentor.version,
        mentorTextHash: mentor.sha256,
        rubricVersionId: writingTask.rubricVersionId,
        parts: Object.fromEntries(writingTask.parts!.map(part => [part.id, 'Synthetic writing recall.'])),
      },
    });
    expect(attempt.statusCode).toBe(200);
    const attemptId = attempt.json().attempt.id;
    const preview = (await post('/api/ai-feedback/preview', { attemptId })).json();
    expect((await post('/api/ai-feedback', { attemptId, previewSha256: preview.previewSha256, consent: true })).statusCode).toBe(502);
    expect(fetch).toHaveBeenCalledTimes(51);
    expect(reserve).toHaveBeenLastCalledWith(day, expect.any(Number), 2_000_000, 60);
  });

  it('enforces the shared 75% budget ceiling including outstanding reservations', async () => {
    const { app, headers, post, payload, usage, fetch, body } = await setup();
    await app.inject({ url: '/api/practice-feedback/status', headers });
    const storage = usage.mock.contexts[0] as SqliteAiStorage;
    const config = { ...readAiConfig(keyed), maxOutputTokens: PRACTICE_MAX_OUTPUT_TOKENS };
    const estimate = estimateCostMicroUsd(
      buildPracticeFeedbackRequest({ task: shortTask, catalog, response: body.response, model: config.model }).messages,
      config,
    );
    expect(await storage.reserve(day, 1_500_000 - estimate + 1, 2_000_000, 60)).toBe(true);
    expect((await post('/api/practice-feedback', payload)).statusCode).toBe(429);
    expect(fetch).not.toHaveBeenCalled();
    expect(await storage.reserve(day, estimate, 2_000_000, 60)).toBe(true);
  });

  it('refuses disabled budget before ledger work', async () => {
    const { post, payload, reserve, fetch } = await setup({ ...keyed, AI_FEEDBACK_DAILY_BUDGET_USD: '0' });
    expect((await post('/api/practice-feedback', payload)).statusCode).toBe(429);
    expect((await post('/api/practice-feedback', { ...payload, taskId: 'stale-task' })).statusCode).toBe(429);
    expect(reserve).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('allows at least one practice request for a configured cap below ten', async () => {
    const { post, payload, reserve } = await setup({ ...keyed, AI_FEEDBACK_DAILY_REQUEST_CAP: '1' });
    expect((await post('/api/practice-feedback', payload)).statusCode).toBe(200);
    expect(reserve).toHaveBeenCalledWith(day, expect.any(Number), 1_500_000, 1);
    expect((await post('/api/practice-feedback', payload)).statusCode).toBe(429);
  });

  it('retains the estimate when a received response has no usage', async () => {
    const { post, payload, settle } = await setup(keyed, async () => Response.json(envelope(undefined, false)));
    expect((await post('/api/practice-feedback', payload)).statusCode).toBe(200);
    const storage = settle.mock.contexts[0] as SqliteAiStorage;
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ retainReservation: true }));
    expect((await storage.usage(day)).reservedMicroUsd).toBeGreaterThan(0);
  });

  it('does not expose a settlement error on accounting failure', async () => {
    const { post, payload, settle, finish } = await setup();
    settle.mockRejectedValueOnce(new Error(`database details ${fakeKey}`));
    const response = await post('/api/practice-feedback', payload);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: 'AI coaching could not be completed. Review the reference notes yourself.' });
    expect(response.body).not.toContain(fakeKey);
    expect(finish).not.toHaveBeenCalled();
  });
});

it('keeps every practice coaching route behind hosted password sign-in', async () => {
  const config = readHostedConfig({
    HOSTED_AUTH_MODE: 'password',
    PUBLIC_OWNER_ID: randomUUID(),
    SEI_SESSION_SECRET: randomBytes(32).toString('hex'),
    SEI_DATABASE_URL: 'postgresql://sei_app:synthetic@127.0.0.1/synthetic',
    APP_ORIGINS: 'http://127.0.0.1:4317',
    APP_HOSTS: '127.0.0.1:4317',
  });
  const connect = vi.fn(async () => { throw new Error('A signed-out request must not access the database'); });
  const fetch = vi.fn<typeof globalThis.fetch>();
  const app = await createHostedSeiServer({ config, pool: { connect } as unknown as Pool, catalog, ai: { env: keyed, fetch } });
  apps.push(app);
  const headers = { host: '127.0.0.1:4317', origin: 'http://127.0.0.1:4317', 'x-csrf-token': HOSTED_CSRF_TOKEN };
  for (const [method, url] of [
    ['GET', '/api/practice-feedback/status'],
    ['POST', '/api/practice-feedback/preview'],
    ['POST', '/api/practice-feedback'],
    ['POST', '/api/practice-feedback/followup'],
  ] as const) {
    const response = await app.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'Sign in required' });
  }
  expect(connect).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

describe('consented multi-turn follow-up study chat route (/api/practice-feedback/followup)', () => {
  const followupEnvelope = (
    content = JSON.stringify({
      reply: 'The Home Language Survey only flags whether a language other than English is used at home.\n\nIn the classroom, that tells the team to check whether English proficiency screening is needed—it never measures math skill or assigns an EL proficiency level.',
    }),
    usage = true,
  ) => ({
    choices: [{ message: { content }, finish_reason: 'stop' }],
    ...(usage ? { usage: { prompt_tokens: 220, completion_tokens: 45 } } : {}),
  });

  const followupBodyFor = (task = mcTaskWithLesson) => ({
    taskId: task.id,
    taskVersion: task.version,
    submittedAnswer: task.kind === 'mc' ? 'a' : 'Separate home language survey from proficiency assessment.',
    initialFeedback: task.kind === 'mc' ? task.answerKey?.wrongFeedback?.a : undefined,
    initialCoaching: task.kind !== 'mc'
      ? { verdict: 'close', feedback: 'Good start.', nextStep: 'Cite the rule directly.' }
      : undefined,
    history: [
      { role: 'user' as const, content: 'Why does the survey not tell us proficiency?' },
      { role: 'assistant' as const, content: 'Because it records language exposure, not tested English skill.' },
    ],
    question: 'Can you give me a quick classroom example of that contrast?',
    consent: true as const,
  });

  it('rejects missing key (501), non-literal consent (400), untrusted origin/CSRF (403), and invalid inputs before reserve/fetch', async () => {
    const noKey = await setup({}, async () => Response.json(followupEnvelope()), mcTaskWithLesson);
    const body = followupBodyFor(mcTaskWithLesson);
    expect((await noKey.post('/api/practice-feedback/followup', body)).statusCode).toBe(501);
    expect((await noKey.post('/api/practice-feedback/followup', { ...body, taskId: 'stale-task' })).statusCode).toBe(501);
    expect(noKey.reserve).not.toHaveBeenCalled();
    expect(noKey.fetch).not.toHaveBeenCalled();

    const keyedSetup = await setup(keyed, async () => Response.json(followupEnvelope()), mcTaskWithLesson);
    for (const consent of [undefined, false, 'true']) {
      const res = await keyedSetup.post('/api/practice-feedback/followup', { ...body, consent });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('Explicit consent is required before sending practice work to DeepSeek');
    }

    const badOrigin = await keyedSetup.app.inject({
      method: 'POST',
      url: '/api/practice-feedback/followup',
      headers: { ...keyedSetup.headers, origin: 'http://evil.example' },
      payload: body,
    });
    expect(badOrigin.statusCode).toBe(403);
    const badCsrf = await keyedSetup.app.inject({
      method: 'POST',
      url: '/api/practice-feedback/followup',
      headers: { ...keyedSetup.headers, 'x-csrf-token': 'wrong' },
      payload: body,
    });
    expect(badCsrf.statusCode).toBe(403);

    expect((await keyedSetup.post('/api/practice-feedback/followup', { ...body, taskId: 'missing' })).statusCode).toBe(409);
    expect((await keyedSetup.post('/api/practice-feedback/followup', { ...body, taskVersion: 999 })).statusCode).toBe(409);
    expect((await keyedSetup.post('/api/practice-feedback/followup', {
      ...body,
      taskId: writingTask.id,
      taskVersion: writingTask.version,
    })).statusCode).toBe(400);
    expect((await keyedSetup.post('/api/practice-feedback/followup', { ...body, question: '   ' })).statusCode).toBe(400);
    expect((await keyedSetup.post('/api/practice-feedback/followup', { ...body, question: 'q'.repeat(1501) })).statusCode).toBe(400);
    expect((await keyedSetup.post('/api/practice-feedback/followup', {
      ...body,
      history: Array.from({ length: 15 }, () => ({ role: 'user', content: 'hi' })),
    })).statusCode).toBe(400);
    expect((await keyedSetup.post('/api/practice-feedback/followup', { ...body, extraField: true })).statusCode).toBe(400);
    expect(keyedSetup.reserve).not.toHaveBeenCalled();
    expect(keyedSetup.fetch).not.toHaveBeenCalled();
  });

  it('serves multi-turn MC, short, and case follow-ups with temperature 0.2, max_tokens 480, lesson excerpt, and zero attempt/evidence mutations', async () => {
    for (const task of [mcTaskWithLesson, shortTask, caseTask]) {
      const body = followupBodyFor(task);
      const { app, headers, post, fetch, reserve, settle, finish } = await setup(
        keyed,
        async () => Response.json(followupEnvelope()),
        task,
      );
      const submitted = await post('/api/attempts', {
        taskId: task.id,
        taskVersion: task.version,
        answer: task.kind === 'mc' ? 'a' : 'Existing attempt answer.',
        hintCount: 0,
      });
      expect(submitted.statusCode).toBe(200);

      const response = await post('/api/practice-feedback/followup', body);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        reply: 'The Home Language Survey only flags whether a language other than English is used at home.\n\nIn the classroom, that tells the team to check whether English proficiency screening is needed—it never measures math skill or assigns an EL proficiency level.',
        model: 'deepseek-flash',
        remainingPracticeRequestsToday: 49,
        warning: PRACTICE_AI_WARNING,
      });

      expect(reserve).toHaveBeenCalledWith(day, expect.any(Number), 1_500_000, 50);
      expect(settle).toHaveBeenCalledWith({
        day,
        reservedMicroUsd: expect.any(Number),
        costMicroUsd: expect.any(Number),
        inputTokens: 220,
        outputTokens: 45,
        retainReservation: false,
      });

      const outbound = JSON.parse(String(fetch.mock.calls[0][1]?.body));
      expect(outbound).toMatchObject({
        max_tokens: PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        thinking: { type: 'disabled' },
      });
      const expectedBuilt = buildPracticeFollowupRequest({
        task,
        catalog,
        submittedAnswer: body.submittedAnswer,
        initialFeedback: body.initialFeedback,
        initialCoaching: body.initialCoaching,
        history: body.history,
        question: body.question,
        model: 'deepseek-flash',
      });
      expect(outbound.messages).toEqual(expectedBuilt.messages);
      expect(outbound.messages[0]).toEqual({ role: 'system', content: PRACTICE_FOLLOWUP_SYSTEM_PROMPT });
      expect(outbound.messages).toHaveLength(5);

      const rawOutbound = String(fetch.mock.calls[0][1]?.body);
      for (const forbidden of [task.id, fakeKey, 'owner', submitted.json().attempt.id]) {
        expect(rawOutbound).not.toContain(forbidden);
      }
      expect(response.body).not.toContain(fakeKey);
      expect(finish).not.toHaveBeenCalled();

      const storage = settle.mock.contexts[0] as SqliteAiStorage;
      expect(storage.store.db.prepare('SELECT count(*) AS n FROM ai_feedback_requests').get()?.n).toBe(0);
      expect(storage.store.db.prepare('SELECT count(*) AS n FROM attempts').get()?.n).toBe(1);
      expect(storage.store.db.prepare('SELECT count(*) AS n FROM judgments').get()?.n).toBe(1);
      expect(storage.store.db.prepare('SELECT count(*) AS n FROM evidence_events').get()?.n).toBe(1);
      expect((await app.inject({ url: '/api/practice-feedback/status', headers })).json().remainingPracticeRequestsToday).toBe(49);
    }
  });

  it.each([
    'not json',
    JSON.stringify({ reply: '' }),
    JSON.stringify({ reply: '   \n  ' }),
    JSON.stringify({ reply: 'Valid.', extra: 1 }),
    JSON.stringify({ reply: 'r'.repeat(1401) }),
    JSON.stringify({ reply: 'Bad\ttab.' }),
    JSON.stringify({ reply: 'Bad\rcarriage.' }),
  ])('returns 502 and charges actual usage on invalid follow-up output (%s)', async content => {
    const { post, settle, finish } = await setup(
      keyed,
      async () => Response.json(followupEnvelope(content)),
      mcTask,
    );
    const response = await post('/api/practice-feedback/followup', followupBodyFor(mcTask));
    expect(response.statusCode).toBe(502);
    expect(response.json().error).toBe(PRACTICE_INVALID_OUTPUT);
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({ retainReservation: false, inputTokens: 220, outputTokens: 45 }));
    expect(finish).not.toHaveBeenCalled();
  });

  it('maps provider 429/500, network failures, and timeouts safely without reading error bodies', async () => {
    const json = vi.fn(() => { throw new Error('Never read a provider error body'); });
    for (const [providerStatus, status] of [[429, 429], [500, 502]] as const) {
      const { post, settle } = await setup(
        keyed,
        async () => ({ ok: false, status: providerStatus, json } as unknown as Response),
        mcTask,
      );
      const response = await post('/api/practice-feedback/followup', followupBodyFor(mcTask));
      expect(response.statusCode).toBe(status);
      expect(response.json().error).toMatch(/Review the reference notes yourself\.$/);
      expect(json).not.toHaveBeenCalled();
      expect(settle).toHaveBeenCalledWith(expect.objectContaining({ retainReservation: true }));
    }

    const networkErrSetup = await setup(keyed, async () => { throw new Error(fakeKey); }, mcTask);
    const networkRes = await networkErrSetup.post('/api/practice-feedback/followup', followupBodyFor(mcTask));
    expect(networkRes.statusCode).toBe(502);
    expect(networkRes.body).not.toContain(fakeKey);
    expect(networkErrSetup.settle).toHaveBeenCalledWith(expect.objectContaining({ costMicroUsd: 0, retainReservation: false }));

    const timedOutSetup = await setup(keyed, () => new Promise(() => {}), mcTask);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = timedOutSetup.post('/api/practice-feedback/followup', followupBodyFor(mcTask));
    const responsePromise = Promise.resolve(pending);
    for (let i = 0; i < 100 && !timedOutSetup.fetch.mock.calls.length; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
    }
    await vi.advanceTimersByTimeAsync(50_001);
    const timeoutRes = await responsePromise;
    expect(timeoutRes.statusCode).toBe(504);
    expect(timeoutRes.json().error).toBe('The AI coaching request timed out. Review the reference notes yourself.');
    expect(timedOutSetup.settle).toHaveBeenCalledWith(expect.objectContaining({ costMicroUsd: 0, retainReservation: false }));
  });

  it('shares the 50-request cap with practice feedback while the essay route can still reserve', async () => {
    const sharedSetup = await setup(
      keyed,
      async (_url, init) => {
        const outbound = JSON.parse(String(init?.body));
        return Response.json(
          outbound.max_tokens === PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS ? followupEnvelope() : envelope(),
        );
      },
      shortTask,
    );
    for (let i = 0; i < 25; i++) {
      expect((await sharedSetup.post('/api/practice-feedback', sharedSetup.payload)).statusCode).toBe(200);
    }
    for (let i = 0; i < 25; i++) {
      const res = await sharedSetup.post('/api/practice-feedback/followup', followupBodyFor(shortTask));
      expect(res.statusCode).toBe(200);
      expect(res.json().remainingPracticeRequestsToday).toBe(24 - i);
    }
    const capped = await sharedSetup.post('/api/practice-feedback/followup', followupBodyFor(shortTask));
    expect(capped.statusCode).toBe(429);
    expect(capped.json().error).toBe('Daily AI coaching limit reached. Review the reference notes yourself.');
    expect(sharedSetup.fetch).toHaveBeenCalledTimes(50);

    const mentor = catalog.mentorTexts.find(item => item.id === writingTask.mentorTextId)!;
    const attempt = await sharedSetup.post('/api/attempts', {
      taskId: writingTask.id,
      taskVersion: writingTask.version,
      hintCount: 0,
      answer: {
        mentorTextId: mentor.id,
        mentorTextVersion: mentor.version,
        mentorTextHash: mentor.sha256,
        rubricVersionId: writingTask.rubricVersionId,
        parts: Object.fromEntries(writingTask.parts!.map(part => [part.id, 'Synthetic writing recall.'])),
      },
    });
    expect(attempt.statusCode).toBe(200);
    const attemptId = attempt.json().attempt.id;
    const preview = (await sharedSetup.post('/api/ai-feedback/preview', { attemptId })).json();
    expect((await sharedSetup.post('/api/ai-feedback', { attemptId, previewSha256: preview.previewSha256, consent: true })).statusCode).toBe(502);
    expect(sharedSetup.fetch).toHaveBeenCalledTimes(51);
    expect(sharedSetup.reserve).toHaveBeenLastCalledWith(day, expect.any(Number), 2_000_000, 60);
  });

  it('enforces the shared 75% budget ceiling before provider fetch', async () => {
    const budgetSetup = await setup(keyed, async () => Response.json(followupEnvelope()), shortTask);
    await budgetSetup.app.inject({ url: '/api/practice-feedback/status', headers: budgetSetup.headers });
    const storage = budgetSetup.usage.mock.contexts[0] as SqliteAiStorage;
    const body = followupBodyFor(shortTask);
    const followupConfig = { ...readAiConfig(keyed), maxOutputTokens: PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS };
    const estimate = estimateCostMicroUsd(
      buildPracticeFollowupRequest({
        task: shortTask,
        catalog,
        submittedAnswer: body.submittedAnswer,
        initialFeedback: body.initialFeedback,
        initialCoaching: body.initialCoaching,
        history: body.history,
        question: body.question,
        model: followupConfig.model,
      }).messages,
      followupConfig,
    );
    expect(await storage.reserve(day, 1_500_000 - estimate + 1, 2_000_000, 60)).toBe(true);
    expect((await budgetSetup.post('/api/practice-feedback/followup', body)).statusCode).toBe(429);
    expect(budgetSetup.fetch).not.toHaveBeenCalled();
  });

  it('refuses disabled budget before ledger work', async () => {
    const disabledSetup = await setup({ ...keyed, AI_FEEDBACK_DAILY_BUDGET_USD: '0' }, undefined, mcTask);
    expect((await disabledSetup.post('/api/practice-feedback/followup', followupBodyFor(mcTask))).statusCode).toBe(429);
    expect(disabledSetup.reserve).not.toHaveBeenCalled();
    expect(disabledSetup.fetch).not.toHaveBeenCalled();
  });
});
