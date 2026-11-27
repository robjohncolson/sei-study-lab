import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Catalog } from '../../../packages/shared/src/index';

const catalog = JSON.parse(readFileSync('content/catalog.json', 'utf8')) as Catalog;
const writingTasks = catalog.tasks.filter(task => task.kind === 'writing');
const privacyNotice = "Sends this essay, the task, the mentor text and the rubric to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.";

async function mockFeedback(page: Page, options: { available?: boolean; hosted?: boolean; attempts?: boolean; failRequest?: boolean } = {}) {
  const attempts = options.attempts === false ? [] : writingTasks.map(task => ({
    id: randomUUID(), taskId: task.id, taskVersion: task.version, submittedAt: '2026-11-09T17:00:00.000Z', hintCount: 0,
    originalAnswer: { parts: Object.fromEntries((task.parts ?? []).map(part => [part.id, 'A precise passage from my essay.'])) },
  }));
  const requests: unknown[] = [], approvals: unknown[] = [], external: string[] = [];
  const judgments: unknown[] = [];
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) { external.push(url.href); await route.abort(); return; }
    if (!url.pathname.startsWith('/api/')) { await route.continue(); return; }
    const body = route.request().method() === 'GET' ? undefined : route.request().postDataJSON() as Record<string, unknown>;
    let result: unknown = {};
    if (url.pathname === '/api/session') result = { csrfToken: 'test-session', ...(options.hosted ? { storageMode: 'postgres', authMode: 'public' } : {}) };
    else if (url.pathname === '/api/catalog') result = catalog;
    else if (url.pathname === '/api/state') result = { attempts, judgments, evidenceEvents: [], taskVersions: catalog.tasks };
    else if (url.pathname.startsWith('/api/drafts/')) {
      const task = writingTasks.find(item => item.id === decodeURIComponent(url.pathname.split('/').at(-1)!))!;
      result = { answer: null, taskVersion: task.version, currentTaskVersion: task.version, olderDrafts: [] };
    } else if (url.pathname === '/api/ai-feedback/status') result = {
      available: options.available ?? true, provider: 'DeepSeek', model: 'deepseek-flash', dailyBudgetUsd: 2,
      spentUsdToday: requests.length * 0.01, remainingRequestsToday: 60 - requests.length, privacyNotice,
    };
    else if (url.pathname === '/api/ai-feedback/preview') {
      const attempt = attempts.find(item => item.id === body!.attemptId)!;
      const task = writingTasks.find(item => item.id === attempt.taskId)!;
      const mentor = catalog.mentorTexts.find(item => item.id === task.mentorTextId)!;
      const rubric = catalog.rubrics.find(item => `${item.id}@${item.version}` === task.rubricVersionId)!;
      result = { available: true, model: 'deepseek-flash', previewSha256: 'a'.repeat(64), privacyNotice,
        sentData: { task: { title: task.title, prompt: task.prompt, parts: task.parts }, mentor: { title: mentor.title, text: mentor.text }, rubric: { criteria: rubric.criteria, scale: rubric.scale }, answer: attempt.originalAnswer.parts } };
    } else if (url.pathname === '/api/ai-feedback') {
      requests.push(body);
      if (options.failRequest) { await route.fulfill({ status: 502, json: { error: 'The AI response could not be validated; no feedback was saved. Use manual review.' } }); return; }
      const task = writingTasks.find(item => item.id === attempts.find(item => item.id === body!.attemptId)!.taskId)!;
      const rubric = catalog.rubrics.find(item => `${item.id}@${item.version}` === task.rubricVersionId)!;
      result = { requestId: randomUUID(), warning: 'Provisional AI draft. Not an official MTEL score. Review before saving.', proposal: {
        criteriaFeedback: rubric.criteria.map(criterion => ({ criterionId: criterion.id, comment: 'The instructional purpose is clear.', answerQuotes: ['A precise passage from my essay.'], missingEvidence: ['Explain how learning will be checked.'] })),
        holisticScore: 3, needsHumanReview: true, reason: 'A human should review the missing assessment rationale.',
      } };
    } else if (url.pathname === '/api/ai-feedback/approve') {
      approvals.push(body); result = { duplicate: approvals.length > 1 };
    }
    await route.fulfill({ status: 200, json: result });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Writing studio', exact: false }).click();
  return { attempts, requests, approvals, external };
}

test('AI controls require a preserved attempt and show a fallback when unavailable', async ({ page }) => {
  await mockFeedback(page, { attempts: false });
  await expect(page.getByRole('heading', { name: 'AI feedback (optional)' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request AI feedback' })).toHaveCount(0);
});

test('unavailable local feedback points to the existing Grok handoff', async ({ page }) => {
  const service = await mockFeedback(page, { available: false });
  await expect(page.getByText(/AI feedback is not available/)).toBeVisible();
  await expect(page.getByText(/Exchange’s Grok handoff packet/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'AI feedback (optional)' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request AI feedback' })).toHaveCount(0);
  expect(service.requests).toEqual([]);
});

test('preview and individual consent precede requests; unofficial feedback requires a separate save', async ({ page }) => {
  const service = await mockFeedback(page);
  await expect(page.getByText(privacyNotice, { exact: true })).toBeVisible();
  await expect(page.getByText(/Budget remaining today: \$2.00/)).toBeVisible();
  const request = page.getByRole('button', { name: 'Request AI feedback', exact: true });
  const consent = page.getByRole('checkbox', { name: /I reviewed the preview and consent/ });
  await expect(request).toBeDisabled();
  await expect(consent).not.toBeChecked();
  await page.getByRole('button', { name: 'Show exactly what will be sent' }).click();
  await expect(page.getByRole('heading', { name: 'Data to send to DeepSeek' })).toBeVisible();
  await expect(request).toBeDisabled();
  await consent.check();
  await expect(request).toBeEnabled();
  await request.click();
  await expect(page.getByRole('heading', { name: 'Provisional holistic score (unofficial): 3' })).toBeVisible();
  await expect(page.getByText('Needs human review: Yes', { exact: true })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Provisional AI feedback' }).getByText('A precise passage from my essay.', { exact: true }).first()).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(request).toBeDisabled();
  expect(service.requests).toEqual([{ attemptId: service.attempts[0].id, previewSha256: 'a'.repeat(64), consent: true }]);
  expect(service.approvals).toEqual([]);
  await page.getByRole('button', { name: 'Save as provisional feedback' }).click();
  await expect(page.getByText('Provisional feedback saved. The original answer is unchanged.')).toBeVisible();
  expect(service.approvals).toHaveLength(1);
  expect(service.external).toEqual([]);
});

test('consent resets after a failed request and on task/attempt change', async ({ page }) => {
  await mockFeedback(page, { failRequest: true });
  const consent = page.getByRole('checkbox', { name: /I reviewed the preview and consent/ });
  await page.getByRole('button', { name: 'Show exactly what will be sent' }).click();
  await consent.check();
  await page.getByRole('button', { name: 'Request AI feedback' }).click();
  await expect(page.getByRole('alert')).toContainText('no feedback was saved');
  await expect(consent).not.toBeChecked();
  await consent.check();
  await page.getByLabel('Practice text and task').selectOption(writingTasks[1].id);
  await expect(consent).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Request AI feedback' })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Data to send to DeepSeek' })).toHaveCount(0);
});

test('public hosted writing shows AI feedback while Exchange keeps manual handoff hidden', async ({ page }) => {
  await mockFeedback(page, { hosted: true });
  await expect(page.getByRole('heading', { name: 'AI feedback (optional)' })).toBeVisible();
  await expect(page.getByText(privacyNotice, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Take it with you', exact: false }).click();
  await expect(page.getByRole('heading', { name: 'Ask for another reading of your work' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Review a proposal before accepting it' })).toHaveCount(0);
});

test('unavailable hosted feedback recommends manual review', async ({ page }) => {
  await mockFeedback(page, { hosted: true, available: false });
  await expect(page.getByText('AI feedback is not available. Use manual review.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Exchange’s Grok handoff packet/)).toHaveCount(0);
});

const practicePrivacyNotice =
  "Sends this practice prompt, its reference notes/sources, and your written response to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.";

async function mockPracticeCoaching(
  page: Page,
  options: {
    verdict?: 'on_track' | 'close' | 'needs_work';
    feedback?: string;
    nextStep?: string;
    followupReplies?: string[];
  } = {},
) {
  const attempts: Record<string, unknown>[] = [];
  const judgments: Record<string, unknown>[] = [];
  const previews: Record<string, unknown>[] = [];
  const requests: Record<string, unknown>[] = [];
  const followups: Record<string, unknown>[] = [];
  const statusRequests: string[] = [];
  const writes: string[] = [];
  const external: string[] = [];
  const drafts = new Map<string, { taskId: string; taskVersion: string | number; answer: unknown }>();

  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (!['127.0.0.1', 'localhost'].includes(url.hostname)) {
      external.push(url.href);
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      await route.continue();
      return;
    }
    if (route.request().method() !== 'GET') writes.push(`${route.request().method()} ${url.pathname}`);
    const body = route.request().method() === 'GET' ? undefined : route.request().postDataJSON() as Record<string, unknown>;
    let result: unknown = {};
    if (url.pathname === '/api/session') {
      result = { csrfToken: 'test-session' };
    } else if (url.pathname === '/api/catalog') {
      result = catalog;
    } else if (url.pathname === '/api/state') {
      result = { attempts, judgments, evidenceEvents: [], taskVersions: catalog.tasks, drafts: [...drafts.values()] };
    } else if (url.pathname.startsWith('/api/drafts/')) {
      const taskId = decodeURIComponent(url.pathname.split('/').at(-1)!);
      const task = catalog.tasks.find(item => item.id === taskId)!;
      if (body) {
        drafts.set(`${taskId}@${body.taskVersion}`, {
          taskId,
          taskVersion: body.taskVersion as string | number,
          answer: body.answer,
        });
      }
      result = {
        answer: drafts.get(`${taskId}@${task.version}`)?.answer ?? null,
        taskVersion: task.version,
        currentTaskVersion: task.version,
        olderDrafts: [],
      };
    } else if (url.pathname === '/api/attempts') {
      const task = catalog.tasks.find(item => item.id === body!.taskId)!;
      const attempt = {
        id: `attempt-${attempts.length}`,
        taskId: body!.taskId,
        taskVersion: body!.taskVersion,
        originalAnswer: body!.answer,
        hintCount: body!.hintCount,
        submittedAt: '2026-11-27T18:00:00.000Z',
      };
      attempts.push(attempt);
      const isMc = task.kind === 'mc' && Boolean(task.answerKey);
      const isCorrectMc = isMc && task.answerKey!.accepted.includes(String(body!.answer));
      const mcFeedback = isCorrectMc
        ? task.answerKey!.feedback
        : (task.answerKey?.wrongFeedback?.[String(body!.answer)] ?? task.answerKey?.feedback);
      const judgment = {
        id: `judgment-${judgments.length}`,
        attemptId: attempt.id,
        result: isMc
          ? {
              status: isCorrectMc ? 'correct' : 'incorrect',
              feedback: mcFeedback,
              provisional: false,
              sourceChecked: true,
            }
          : {
              status: 'needs_review',
              feedback: task.answerKey?.feedback
                ? `This wording is not in the bounded answer key, so it remains unscored. Compare your reasoning with: ${task.answerKey.feedback}`
                : 'Saved for review. An open response needs evidence-based human judgment; missing keywords alone do not make it wrong.',
              provisional: true,
              sourceChecked: true,
            },
      };
      judgments.push(judgment);
      result = { attempt, judgment };
    } else if (url.pathname === '/api/practice-feedback/status') {
      statusRequests.push(url.pathname);
      result = {
        available: true,
        model: 'deepseek-flash',
        privacyNotice: practicePrivacyNotice,
        remainingPracticeRequestsToday: 50,
      };
    } else if (url.pathname === '/api/practice-feedback/preview') {
      previews.push(body!);
      const task = catalog.tasks.find(item => item.id === body!.taskId)!;
      result = {
        available: true,
        model: 'deepseek-flash',
        previewSha256: 'b'.repeat(64),
        privacyNotice: practicePrivacyNotice,
        sentData: {
          kind: task.kind,
          title: task.title,
          prompt: task.prompt,
          referenceGuidance: task.answerKey?.feedback ?? null,
          skills: task.skillIds.map(id => catalog.skills.find(s => s.id === id)?.title ?? id),
          sources: task.sourceRefs.map(id => {
            const source = catalog.sources.find(s => s.id === id);
            return { title: source?.title ?? id, excerpt: source?.excerpt.slice(0, 120) ?? '' };
          }),
          response: body!.response,
        },
      };
    } else if (url.pathname === '/api/practice-feedback') {
      requests.push(body!);
      expect(route.request().headers()['x-csrf-token']).toBeTruthy();
      result = {
        verdict: options.verdict ?? 'on_track',
        feedback: options.feedback ?? 'You rightly named direct English proficiency assessment (such as WIDA) rather than survey assumptions.',
        nextStep: options.nextStep ?? 'State explicitly that home-language survey answers only flag potential need and cannot determine proficiency.',
        model: 'deepseek-flash',
        warning: 'Provisional AI coaching. Unofficial—does not change your recorded attempt or establish independent evidence.',
      };
    } else if (url.pathname === '/api/practice-feedback/followup') {
      followups.push(body!);
      expect(route.request().headers()['x-csrf-token']).toBeTruthy();
      const index = followups.length - 1;
      result = {
        reply: options.followupReplies?.[index] ?? `Follow-up reply ${index + 1}: Ground classroom decisions in direct assessment evidence rather than language background alone.`,
        model: 'deepseek-flash',
        remainingPracticeRequestsToday: Math.max(0, 50 - followups.length),
        warning: 'Unofficial AI study chat—stays only in this view and never counts as independent evidence.',
      };
    }
    await route.fulfill({ status: 200, json: result });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Learn & practice', exact: false }).click();
  return { attempts, judgments, previews, requests, followups, statusRequests, writes, external };
}

test('short check with session AI coaching preserves needs_review attempt and shows provisional coaching', async ({ page }) => {
  const service = await mockPracticeCoaching(page);
  const shortTask = catalog.tasks.find(task => task.id === 'task.survey-recall')!;
  await page.locator('.task-list').getByRole('button', { name: shortTask.title, exact: false }).click();

  const toggle = page.getByRole('checkbox', { name: 'Use AI coaching for short & case responses this session', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.check();

  const responseText = 'WIDA level must be assessed.';
  await page.getByLabel('Your response', { exact: true }).fill(responseText);
  await page.getByRole('button', { name: 'Submit response', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'What this response shows', exact: true })).toBeVisible();
  await expect(page.locator('.feedback .badge').first()).toHaveText('Saved for review');
  await expect(page.getByRole('heading', { name: 'Provisional AI coaching', exact: true })).toBeVisible();
  await expect(page.locator('.practice-ai-coaching .badge')).toHaveText('On track');
  await expect(page.getByText(/You rightly named direct English proficiency assessment/)).toBeVisible();
  await expect(page.locator('.practice-ai-next')).toContainText('Next step:');
  await expect(page.locator('.practice-ai-next')).toContainText('home-language survey answers only flag potential need');
  await expect(page.getByText('Unofficial AI coaching—your saved answer is unchanged, and this does not count as independent evidence.', { exact: true })).toBeVisible();

  expect(service.attempts).toHaveLength(1);
  expect(service.attempts[0]).toMatchObject({ taskId: shortTask.id, originalAnswer: responseText });
  expect(service.judgments).toHaveLength(1);
  expect((service.judgments[0] as { result: { status: string } }).result.status).toBe('needs_review');
  expect(service.previews).toEqual([{ taskId: shortTask.id, taskVersion: shortTask.version, response: responseText }]);
  expect(service.requests).toEqual([
    { taskId: shortTask.id, taskVersion: shortTask.version, response: responseText, previewSha256: 'b'.repeat(64), consent: true },
  ]);
  expect(service.writes).toEqual([
    `PUT /api/drafts/${shortTask.id}`,
    'POST /api/attempts',
    `PUT /api/drafts/${shortTask.id}`,
    'POST /api/practice-feedback/preview',
    'POST /api/practice-feedback',
  ]);
  expect(service.external).toEqual([]);
});

test('pre-submit preview masks reference guidance and does not call coaching endpoint', async ({ page }) => {
  const service = await mockPracticeCoaching(page);
  const shortTask = catalog.tasks.find(task => task.id === 'task.survey-recall')!;
  await page.locator('.task-list').getByRole('button', { name: shortTask.title, exact: false }).click();

  const responseText = 'WIDA level must be assessed.';
  await page.getByLabel('Your response', { exact: true }).fill(responseText);
  await page.getByText('Show exactly what will be sent', { exact: true }).click();

  await expect(page.getByLabel('Preview task prompt', { exact: true })).toHaveText(shortTask.prompt);
  await expect(page.getByLabel('Preview skills and sources', { exact: true })).toContainText('Skills:');
  await expect(page.getByLabel('Preview response', { exact: true })).toHaveText(responseText);
  const maskedGuidance = await page.getByLabel('Preview reference guidance', { exact: true }).textContent();
  expect(maskedGuidance).toContain('held until after you submit');
  expect(maskedGuidance).not.toContain(shortTask.answerKey!.feedback);
  expect(service.previews).toHaveLength(1);
  expect(service.requests).toEqual([]);

  await page.getByRole('button', { name: 'Submit response', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'What this response shows', exact: true })).toBeVisible();
  await expect(page.getByLabel('Preview reference guidance', { exact: true })).toHaveText(shortTask.answerKey!.feedback);
  expect(service.requests).toEqual([]);
});

test('turning consent off skips coaching on case submit; on-demand consent button requests coaching explicitly', async ({ page }) => {
  const service = await mockPracticeCoaching(page, {
    verdict: 'close',
    feedback: 'You separated language background from math reasoning and named a helpful scaffold.',
    nextStep: 'Add what assessment evidence you would request next without inventing a cut score.',
  });
  const caseTask = catalog.tasks.find(task => task.id === 'task.case-new-student')!;
  await page.locator('.task-list').getByRole('button', { name: caseTask.title, exact: false }).click();

  const toggle = page.getByRole('checkbox', { name: 'Use AI coaching for short & case responses this session', exact: true });
  await toggle.check();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();

  const responseText = 'The proportion solution shows math reasoning; use visual scaffolds while verifying English proficiency separately.';
  await page.getByLabel('Your response', { exact: true }).fill(responseText);
  await page.getByRole('button', { name: 'Submit response', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'What this response shows', exact: true })).toBeVisible();
  await expect(page.locator('.feedback .badge').first()).toHaveText('Saved for review');
  expect(service.previews).toEqual([]);
  expect(service.requests).toEqual([]);

  await expect(page.getByText(/Turn on session AI coaching above, or click below to consent/)).toBeVisible();
  await page.getByRole('button', { name: 'Consent & get AI coaching', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Provisional AI coaching', exact: true })).toBeVisible();
  await expect(page.locator('.practice-ai-coaching .badge')).toHaveText('Close');
  await expect(page.locator('.practice-ai-next')).toContainText('Add what assessment evidence you would request next');
  expect(service.previews).toEqual([{ taskId: caseTask.id, taskVersion: caseTask.version, response: responseText }]);
  expect(service.requests).toEqual([
    { taskId: caseTask.id, taskVersion: caseTask.version, response: responseText, previewSha256: 'b'.repeat(64), consent: true },
  ]);
  expect(service.attempts).toHaveLength(1);
  expect((service.judgments[0] as { result: { status: string } }).result.status).toBe('needs_review');
  expect(service.external).toEqual([]);
});

test('short check with session consent supports multi-turn AI follow-up without new attempts or evidence', async ({ page }) => {
  const firstReply = 'For example, two students may both report another home language on the survey, yet one is already proficient in academic English while the other needs ELD support.';
  const secondReply = 'If the student meets the English proficiency threshold on WIDA Screener, they are not identified as an EL based on the home-language survey alone.';
  const service = await mockPracticeCoaching(page, {
    followupReplies: [firstReply, secondReply],
  });
  const shortTask = catalog.tasks.find(task => task.id === 'task.survey-recall')!;
  await page.locator('.task-list').getByRole('button', { name: shortTask.title, exact: false }).click();

  await page.getByRole('checkbox', { name: 'Use AI coaching for short & case responses this session', exact: true }).check();

  const responseText = 'WIDA level must be assessed.';
  await page.getByLabel('Your response', { exact: true }).fill(responseText);
  await page.getByRole('button', { name: 'Submit response', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Provisional AI coaching', exact: true })).toBeVisible();
  const followupSection = page.locator('.practice-followup');
  await expect(followupSection.getByRole('heading', { name: 'Talk this through with AI', exact: true })).toBeVisible();
  await expect(followupSection.getByRole('checkbox')).toHaveCount(0);
  await expect(followupSection.locator('.followup-chip')).toHaveCount(3);

  const followupInput = page.getByLabel('Ask a follow-up question', { exact: true });
  await followupInput.fill('Can you give me a concrete example?');
  await page.getByRole('button', { name: 'Ask follow-up', exact: true }).click();

  const thread = followupSection.locator('.followup-thread');
  await expect(thread.locator('.followup-user')).toHaveCount(1);
  await expect(thread.locator('.followup-assistant')).toHaveCount(1);
  await expect(thread).toContainText('Can you give me a concrete example?');
  await expect(thread).toContainText(firstReply);
  await expect(followupInput).toHaveValue('');
  await expect(followupSection.locator('.followup-chip')).toHaveCount(0);

  const secondQuestion = 'What if a student speaks Spanish at home and passes the English screener?';
  await followupInput.fill(secondQuestion);
  await followupInput.press('Control+Enter');

  await expect(thread.locator('.followup-user')).toHaveCount(2);
  await expect(thread.locator('.followup-assistant')).toHaveCount(2);
  await expect(thread).toContainText(secondQuestion);
  await expect(thread).toContainText(secondReply);

  expect(service.followups).toHaveLength(2);
  expect(service.followups[0]).toEqual({
    taskId: shortTask.id,
    taskVersion: shortTask.version,
    submittedAnswer: responseText,
    initialFeedback: `This wording is not in the bounded answer key, so it remains unscored. Compare your reasoning with: ${shortTask.answerKey!.feedback}`,
    initialCoaching: {
      verdict: 'on_track',
      feedback: 'You rightly named direct English proficiency assessment (such as WIDA) rather than survey assumptions.',
      nextStep: 'State explicitly that home-language survey answers only flag potential need and cannot determine proficiency.',
    },
    history: [],
    question: 'Can you give me a concrete example?',
    consent: true,
  });
  expect(service.followups[1]).toEqual({
    taskId: shortTask.id,
    taskVersion: shortTask.version,
    submittedAnswer: responseText,
    initialFeedback: `This wording is not in the bounded answer key, so it remains unscored. Compare your reasoning with: ${shortTask.answerKey!.feedback}`,
    initialCoaching: {
      verdict: 'on_track',
      feedback: 'You rightly named direct English proficiency assessment (such as WIDA) rather than survey assumptions.',
      nextStep: 'State explicitly that home-language survey answers only flag potential need and cannot determine proficiency.',
    },
    history: [
      { role: 'user', content: 'Can you give me a concrete example?' },
      { role: 'assistant', content: firstReply },
    ],
    question: secondQuestion,
    consent: true,
  });

  expect(service.attempts).toHaveLength(1);
  expect(service.judgments).toHaveLength(1);
  expect(service.writes).toEqual([
    `PUT /api/drafts/${shortTask.id}`,
    'POST /api/attempts',
    `PUT /api/drafts/${shortTask.id}`,
    'POST /api/practice-feedback/preview',
    'POST /api/practice-feedback',
    'POST /api/practice-feedback/followup',
    'POST /api/practice-feedback/followup',
  ]);
  expect(service.external).toEqual([]);
});

test('mc check reveals follow-up chat after submission and requires explicit consent before sending', async ({ page }) => {
  const mcReply = 'Think about separating access supports from changing the underlying grade-level cognitive demand.';
  const service = await mockPracticeCoaching(page, {
    followupReplies: [mcReply],
  });
  const mcTask = catalog.tasks.find(task => task.kind === 'mc')!;
  await page.locator('.task-list').getByRole('button', { name: mcTask.title, exact: false }).click();

  expect(service.statusRequests).toEqual([]);
  await expect(page.getByRole('heading', { name: 'Talk this through with AI', exact: true })).toHaveCount(0);

  const firstOption = mcTask.options![0]!;
  await page.getByRole('radio').first().check();
  await page.getByRole('button', { name: 'Submit response', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'What this response shows', exact: true })).toBeVisible();
  const followupSection = page.locator('.practice-followup');
  await expect(followupSection.getByRole('heading', { name: 'Talk this through with AI', exact: true })).toBeVisible();
  expect(service.statusRequests).toEqual(['/api/practice-feedback/status']);

  const askButton = followupSection.getByRole('button', { name: 'Ask follow-up', exact: true });
  const consentCheckbox = followupSection.getByRole('checkbox', {
    name: 'I consent to send this check, my response, lesson context, and follow-up questions to DeepSeek this session.',
    exact: true,
  });
  await expect(consentCheckbox).not.toBeChecked();
  await expect(askButton).toBeDisabled();

  await followupSection.getByRole('button', { name: 'Give me a concrete classroom example', exact: true }).click();
  await expect(page.getByLabel('Ask a follow-up question', { exact: true })).toHaveValue('Give me a concrete classroom example');
  await expect(askButton).toBeDisabled();
  expect(service.followups).toEqual([]);

  await consentCheckbox.check();
  await expect(consentCheckbox).toBeChecked();
  await expect(askButton).toBeEnabled();

  await askButton.click();
  const thread = followupSection.locator('.followup-thread');
  await expect(thread.locator('.followup-user')).toContainText('Give me a concrete classroom example');
  await expect(thread.locator('.followup-assistant')).toContainText(mcReply);

  expect(service.followups).toEqual([
    {
      taskId: mcTask.id,
      taskVersion: mcTask.version,
      submittedAnswer: firstOption.id,
      initialFeedback: mcTask.answerKey!.accepted.includes(firstOption.id)
        ? mcTask.answerKey!.feedback
        : (mcTask.answerKey!.wrongFeedback?.[firstOption.id] ?? mcTask.answerKey!.feedback),
      history: [],
      question: 'Give me a concrete classroom example',
      consent: true,
    },
  ]);
  expect(service.attempts).toHaveLength(1);
  expect(service.external).toEqual([]);
});
