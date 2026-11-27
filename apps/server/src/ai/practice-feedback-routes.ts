import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Catalog } from '../../../../packages/shared/src/index.js';
import {
  PRACTICE_AI_PRIVACY_NOTICE,
  PRACTICE_AI_WARNING,
  PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGES,
  PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGE_CHARS,
  PRACTICE_FOLLOWUP_MAX_QUESTION_CHARS,
} from '../../../../packages/shared/src/practice-feedback.js';
import type { AiConfig } from './ai-config.js';
import { AiStorageError, type AiDailyUsage, type AiStorage } from './ai-storage.js';
import { dayEt, estimateCostMicroUsd, usageCostMicroUsd } from './budget.js';
import { AiAdapterError, createAiAdapter } from './deepseek-adapter.js';
import type { AiMessage } from './feedback-request.js';
import {
  buildPracticeFeedbackRequest,
  buildPracticeFollowupRequest,
  PRACTICE_ESSAY_REQUEST_RESERVE,
  PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS,
  PRACTICE_INVALID_OUTPUT,
  PRACTICE_MAX_OUTPUT_TOKENS,
  PracticeFeedbackRequestError,
  validatePracticeFeedbackOutput,
  validatePracticeFollowupOutput,
} from './practice-feedback.js';

const nonEmptyBoundedString = (max: number) =>
  z.string().refine(value => value.trim().length > 0 && value.length <= max);

const PreviewBody = z.object({
  taskId: z.string().min(1).max(200),
  taskVersion: z.union([z.string().min(1).max(100), z.number().int().nonnegative()]),
  response: nonEmptyBoundedString(15_000),
}).strict();

const PracticeFeedbackBody = PreviewBody.extend({
  previewSha256: z.string().regex(/^[a-f0-9]{64}$/),
  consent: z.literal(true),
}).strict();

const FollowupBody = z.object({
  taskId: z.string().min(1).max(200),
  taskVersion: z.union([z.string().min(1).max(50), z.number()]),
  submittedAnswer: nonEmptyBoundedString(15_000),
  initialFeedback: z.string().max(2000).optional(),
  initialCoaching: z.object({
    verdict: z.string().max(40).optional(),
    feedback: z.string().max(1000).optional(),
    nextStep: z.string().max(300).optional(),
  }).strict().optional(),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: nonEmptyBoundedString(PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGE_CHARS),
  }).strict()).max(PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGES).default([]),
  question: nonEmptyBoundedString(PRACTICE_FOLLOWUP_MAX_QUESTION_CHARS),
  consent: z.literal(true),
}).strict();

const limitReached = 'Daily AI coaching limit reached. Review the reference notes yourself.';
const unavailable = 'AI coaching is unavailable (no provider key configured). Review the reference notes yourself.';

const extendProviderSocketTimeout = async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    if (typeof request.raw.socket?.setTimeout === 'function') {
      request.raw.setTimeout?.(60_000);
      reply.raw.setTimeout?.(60_000);
    }
  } catch { /* Best effort; serverless platforms enforce their own duration. */ }
};

/** Provisional coaching routes for short, case, and follow-up study tasks; never modifies recorded attempts or evidence. */
export function registerPracticeFeedbackRoutes(app: FastifyInstance, options: {
  config: AiConfig;
  catalog: Catalog;
  storage: (request: FastifyRequest) => AiStorage;
  fetch?: typeof globalThis.fetch;
  clock?: () => Date;
}) {
  const config = { ...options.config, maxOutputTokens: PRACTICE_MAX_OUTPUT_TOKENS };
  const clock = options.clock ?? (() => new Date());
  const adapter = createAiAdapter(config, { fetch: options.fetch, clock });
  const requestCeiling = Math.max(1, config.dailyRequestCap - PRACTICE_ESSAY_REQUEST_RESERVE);
  const budgetCeiling = Math.floor(config.dailyBudgetMicroUsd * 0.75);
  const available = Boolean(config.apiKey) && config.dailyBudgetMicroUsd > 0;

  const remainingPracticeRequests = (usage: AiDailyUsage | null) =>
    available && (usage?.spentMicroUsd ?? 0) + (usage?.reservedMicroUsd ?? 0) < budgetCeiling
      ? Math.max(0, requestCeiling - (usage?.requests ?? 0))
      : 0;

  const safe = (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        return await handler(request, reply);
      } catch (error) {
        if (error instanceof AiStorageError) {
          return reply.code(error.statusCode).send({
            error: error.statusCode >= 500
              ? 'AI coaching could not be completed. Review the reference notes yourself.'
              : error.message,
          });
        }
        if (error instanceof PracticeFeedbackRequestError) {
          return reply.code(error.statusCode).send({ error: error.message });
        }
        if (error instanceof z.ZodError) {
          return reply.code(400).send({ error: 'Invalid practice coaching request.' });
        }
        return reply.code(500).send({ error: 'AI coaching could not be completed. Review the reference notes yourself.' });
      }
    };

  const findTask = (taskId: string, taskVersion: string | number) => {
    const task = options.catalog.tasks.find(item => item.id === taskId);
    if (!task || String(task.version) !== String(taskVersion)) {
      throw new AiStorageError(409, 'This task changed or is unavailable. Reload the task.');
    }
    return task;
  };

  const rebuild = (body: z.infer<typeof PreviewBody>) =>
    buildPracticeFeedbackRequest({
      task: findTask(body.taskId, body.taskVersion),
      catalog: options.catalog,
      response: body.response,
      model: config.model,
    });

  const completeWithBudget = async <T>(
    request: FastifyRequest,
    messages: AiMessage[],
    maxTokens: number,
    temperature: number,
    validate: (content: string) => T,
  ): Promise<{ ok: true; value: T; storage: AiStorage; day: string } | { ok: false; statusCode: number; error: string }> => {
    const storage = options.storage(request);
    const day = dayEt(clock());
    const reservedMicroUsd = estimateCostMicroUsd(messages, { ...config, maxOutputTokens: maxTokens });
    if (!await storage.reserve(day, reservedMicroUsd, budgetCeiling, requestCeiling)) {
      return { ok: false, statusCode: 429, error: limitReached };
    }
    let costMicroUsd = reservedMicroUsd;
    let inputTokens = 0;
    let outputTokens = 0;
    let retainReservation = true;
    let result: T | null = null;
    let responseCode = 502;
    let errorMessage = PRACTICE_INVALID_OUTPUT;
    try {
      const response = await adapter.complete(messages, { maxTokens, temperature });
      if (response.usage) {
        retainReservation = false;
        costMicroUsd = usageCostMicroUsd(response.usage, config);
        inputTokens = response.usage.promptTokens;
        outputTokens = response.usage.completionTokens;
      }
      result = validate(response.content);
    } catch (error) {
      if (error instanceof AiAdapterError) {
        if (!error.responseReceived) {
          costMicroUsd = 0;
          retainReservation = false;
        } else if (error.usage) {
          retainReservation = false;
          costMicroUsd = usageCostMicroUsd(error.usage, config);
          inputTokens = error.usage.promptTokens;
          outputTokens = error.usage.completionTokens;
        }
        responseCode = error.statusCode;
        errorMessage = error.kind === 'invalid' ? PRACTICE_INVALID_OUTPUT :
          error.statusCode === 504 ? 'The AI coaching request timed out. Review the reference notes yourself.' :
          error.statusCode === 429 ? 'The AI provider is temporarily rate limited. Review the reference notes yourself.' :
          'The AI provider is temporarily unavailable. Review the reference notes yourself.';
      }
    }
    await storage.settleUsage({ day, reservedMicroUsd, costMicroUsd, inputTokens, outputTokens, retainReservation });
    if (result === null) {
      return { ok: false, statusCode: responseCode, error: errorMessage };
    }
    return { ok: true, value: result, storage, day };
  };

  app.get('/api/practice-feedback/status', safe(async request => {
    // No key means no database access, including on an unmigrated host.
    const usage = available ? await options.storage(request).usage(dayEt(clock())) : null;
    return {
      available,
      ...(!available ? { reason: config.apiKey ? 'AI coaching is disabled by the daily budget. Review the reference notes yourself.' : unavailable } : {}),
      model: config.model,
      privacyNotice: PRACTICE_AI_PRIVACY_NOTICE,
      remainingPracticeRequestsToday: remainingPracticeRequests(usage),
    };
  }));

  app.post('/api/practice-feedback/preview', safe(async request => {
    const preview = rebuild(PreviewBody.parse(request.body));
    return {
      available,
      model: config.model,
      previewSha256: preview.previewSha256,
      sentData: preview.sentData,
      privacyNotice: PRACTICE_AI_PRIVACY_NOTICE,
    };
  }));

  app.post('/api/practice-feedback', { onRequest: extendProviderSocketTimeout }, safe(async (request, reply) => {
    if (!request.body || typeof request.body !== 'object' || !('consent' in request.body) || request.body.consent !== true) {
      return reply.code(400).send({ error: 'Explicit consent is required before sending practice work to DeepSeek' });
    }
    const body = PracticeFeedbackBody.parse(request.body);
    if (!config.apiKey) return reply.code(501).send({ available: false, error: unavailable });
    if (config.dailyBudgetMicroUsd === 0) return reply.code(429).send({ error: limitReached });
    // Validate all catalog content limits and identities before any ledger work.
    const preview = rebuild(body);
    if (preview.previewSha256 !== body.previewSha256) {
      return reply.code(409).send({ error: 'The preview changed. Review a fresh preview before checking again.' });
    }
    const completed = await completeWithBudget(
      request,
      preview.messages,
      PRACTICE_MAX_OUTPUT_TOKENS,
      0,
      content => validatePracticeFeedbackOutput(content, preview.sentData.kind),
    );
    if (!completed.ok) return reply.code(completed.statusCode).send({ error: completed.error });
    return { ...completed.value, model: config.model, warning: PRACTICE_AI_WARNING };
  }));

  app.post('/api/practice-feedback/followup', { onRequest: extendProviderSocketTimeout }, safe(async (request, reply) => {
    if (!request.body || typeof request.body !== 'object' || !('consent' in request.body) || request.body.consent !== true) {
      return reply.code(400).send({ error: 'Explicit consent is required before sending practice work to DeepSeek' });
    }
    const body = FollowupBody.parse(request.body);
    if (!config.apiKey) return reply.code(501).send({ available: false, error: unavailable });
    if (config.dailyBudgetMicroUsd === 0) return reply.code(429).send({ error: limitReached });
    // Validate task identity and bounded conversation payload before reserving daily budget.
    const built = buildPracticeFollowupRequest({
      task: findTask(body.taskId, body.taskVersion),
      catalog: options.catalog,
      submittedAnswer: body.submittedAnswer,
      initialFeedback: body.initialFeedback,
      initialCoaching: body.initialCoaching,
      history: body.history,
      question: body.question,
      model: config.model,
    });
    const completed = await completeWithBudget(
      request,
      built.messages,
      PRACTICE_FOLLOWUP_MAX_OUTPUT_TOKENS,
      0.2,
      validatePracticeFollowupOutput,
    );
    if (!completed.ok) return reply.code(completed.statusCode).send({ error: completed.error });
    const usage = await completed.storage.usage(completed.day);
    return {
      reply: completed.value.reply,
      model: config.model,
      remainingPracticeRequestsToday: remainingPracticeRequests(usage),
      warning: PRACTICE_AI_WARNING,
    };
  }));
}
