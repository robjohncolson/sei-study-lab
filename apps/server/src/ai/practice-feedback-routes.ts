import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Catalog } from '../../../../packages/shared/src/index.js';
import { PRACTICE_AI_PRIVACY_NOTICE, PRACTICE_AI_WARNING } from '../../../../packages/shared/src/practice-feedback.js';
import type { AiConfig } from './ai-config.js';
import { AiStorageError, type AiStorage } from './ai-storage.js';
import { dayEt, estimateCostMicroUsd, usageCostMicroUsd } from './budget.js';
import { AiAdapterError, createAiAdapter } from './deepseek-adapter.js';
import {
  buildPracticeFeedbackRequest,
  PRACTICE_ESSAY_REQUEST_RESERVE,
  PRACTICE_INVALID_OUTPUT,
  PRACTICE_MAX_OUTPUT_TOKENS,
  PracticeFeedbackRequestError,
  validatePracticeFeedbackOutput,
} from './practice-feedback.js';

const PreviewBody = z.object({
  taskId: z.string().min(1).max(200),
  taskVersion: z.union([z.string().min(1).max(100), z.number().int().nonnegative()]),
  response: z.string().refine(value => value.trim().length > 0 && value.length <= 15_000),
}).strict();

const PracticeFeedbackBody = PreviewBody.extend({
  previewSha256: z.string().regex(/^[a-f0-9]{64}$/),
  consent: z.literal(true),
}).strict();

const limitReached = 'Daily AI coaching limit reached. Review the reference notes yourself.';
const unavailable = 'AI coaching is unavailable (no provider key configured). Review the reference notes yourself.';

/** Provisional coaching routes for short and case tasks; never modifies recorded attempts or evidence. */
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

  const rebuild = (body: z.infer<typeof PreviewBody>) => {
    const task = options.catalog.tasks.find(item => item.id === body.taskId);
    if (!task || String(task.version) !== String(body.taskVersion)) {
      throw new AiStorageError(409, 'This task changed or is unavailable. Reload the task.');
    }
    return buildPracticeFeedbackRequest({
      task,
      catalog: options.catalog,
      response: body.response,
      model: config.model,
    });
  };

  app.get('/api/practice-feedback/status', safe(async request => {
    // No key means no database access, including on an unmigrated host.
    const usage = available ? await options.storage(request).usage(dayEt(clock())) : null;
    return {
      available,
      ...(!available ? { reason: config.apiKey ? 'AI coaching is disabled by the daily budget. Review the reference notes yourself.' : unavailable } : {}),
      model: config.model,
      privacyNotice: PRACTICE_AI_PRIVACY_NOTICE,
      remainingPracticeRequestsToday: available && (usage?.spentMicroUsd ?? 0) + (usage?.reservedMicroUsd ?? 0) < budgetCeiling
        ? Math.max(0, requestCeiling - (usage?.requests ?? 0))
        : 0,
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

  app.post('/api/practice-feedback', {
    onRequest: async (request, reply) => {
      try {
        if (typeof request.raw.socket?.setTimeout === 'function') {
          request.raw.setTimeout?.(60_000);
          reply.raw.setTimeout?.(60_000);
        }
      } catch { /* Best effort; serverless platforms enforce their own duration. */ }
    },
  }, safe(async (request, reply) => {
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
    const storage = options.storage(request), day = dayEt(clock());
    const reservedMicroUsd = estimateCostMicroUsd(preview.messages, config);
    if (!await storage.reserve(day, reservedMicroUsd, budgetCeiling, requestCeiling)) {
      return reply.code(429).send({ error: limitReached });
    }
    let costMicroUsd = reservedMicroUsd, inputTokens = 0, outputTokens = 0, retainReservation = true;
    let result: ReturnType<typeof validatePracticeFeedbackOutput> | null = null;
    let responseCode = 502, errorMessage = PRACTICE_INVALID_OUTPUT;
    try {
      const response = await adapter.complete(preview.messages, { maxTokens: PRACTICE_MAX_OUTPUT_TOKENS, temperature: 0 });
      if (response.usage) {
        retainReservation = false;
        costMicroUsd = usageCostMicroUsd(response.usage, config);
        inputTokens = response.usage.promptTokens;
        outputTokens = response.usage.completionTokens;
      }
      result = validatePracticeFeedbackOutput(response.content, preview.sentData.kind);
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
    if (!result) return reply.code(responseCode).send({ error: errorMessage });
    return { ...result, model: config.model, warning: PRACTICE_AI_WARNING };
  }));
}
