import { expect, test, type Page } from '@playwright/test';
import { NativeReviewSchema, type NativeQueueResponse, type NativeReceipt, type NativeReviewInput } from '../../../packages/shared/src/native-fsrs';
import { FLASHCARD_APPEAL_PRIVACY_NOTICE } from '../../../packages/shared/src/flashcard-grade';

const exactRecall = '  Espa\u00f1ol \ud83c\udf31\n\tkeep  spacing e\u0301  ';
async function openDeck(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByRole('heading', { name: 'Recall, check, revisit.' })).toBeVisible();
}
async function start(page: Page) {
  await openDeck(page);
  await page.getByRole('button', { name: 'Review next card', exact: true }).click();
  await page.getByLabel('Your recall', { exact: true }).fill(exactRecall);
  await page.getByLabel('I consulted materials or received help', { exact: true }).check();
  await page.getByRole('button', { name: 'Use a recall hint', exact: true }).click();
}
test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => {
    const host = new URL(route.request().url()).hostname;
    return host === '127.0.0.1' || host === 'localhost' ? route.continue() : route.abort();
  });
});

test('lost initialization response retries on Reload and reopening preserves the same anchors', async ({ page }) => {
  const initialized: number[] = [];
  let anchors: NativeQueueResponse | undefined;
  await page.route('**/api/native-flashcards/initialize', async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers()['x-csrf-token']).toBeTruthy();
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    initialized.push((await response.json() as { initialized: number }).initialized);
    if (initialized.length === 1) {
      anchors = await (await page.request.get('/api/native-flashcards')).json() as NativeQueueResponse;
      await route.abort('failed');
    } else await route.fulfill({ response });
  });
  const before = await (await page.request.get('/api/state')).json();
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Begin a practice check', exact: false })).toBeVisible();
  expect(initialized).toHaveLength(0);
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review next card', exact: true })).toHaveCount(0);
  expect(initialized).toHaveLength(1);
  await page.getByRole('button', { name: 'Reload due cards', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review next card', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(initialized).toHaveLength(2);
  expect(initialized[1]).toBe(0);
  const retried: NativeQueueResponse = await (await page.request.get('/api/native-flashcards')).json();
  expect(retried.queue).toEqual(anchors!.queue);
  expect(retried.held).toEqual(anchors!.held);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Begin a practice check', exact: false })).toBeVisible();
  expect(initialized).toHaveLength(2);
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByRole('button', { name: 'Review next card', exact: true })).toBeVisible();
  expect(initialized).toHaveLength(3);
  expect(initialized[2]).toBe(0);
  const reopened: NativeQueueResponse = await (await page.request.get('/api/native-flashcards')).json();
  expect(reopened.queue).toEqual(anchors!.queue);
  expect(reopened.held).toEqual(anchors!.held);
  expect(await (await page.request.get('/api/state')).json()).toEqual(before);
});

test('mobile keyboard checking preserves exact drafts across navigation/reload and saves recall without evidence', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const before = await (await page.request.get('/api/state')).json();
  await start(page);
  const queue: NativeQueueResponse = await (await page.request.get('/api/native-flashcards')).json();
  const card = queue.queue[0].card;
  await expect(page.getByText(card.back, { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Good', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Source library', exact: false }).click();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByLabel('Your recall', { exact: true })).toHaveValue(exactRecall);
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByLabel('Your recall', { exact: true })).toHaveValue(exactRecall);
  await expect(page.getByLabel('I consulted materials or received help', { exact: true })).toBeChecked();
  const checkButton = page.getByRole('button', { name: 'Check answer', exact: true });
  await expect(checkButton).toBeEnabled();
  await checkButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Answer checked', exact: true })).toBeFocused();
  await expect(page.getByText(card.back, { exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Choose a rating', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  const writes: NativeReviewInput[] = [];
  page.on('request', request => { if (request.url().endsWith('/native-flashcards/reviews')) writes.push(request.postDataJSON() as NativeReviewInput); });
  await page.getByRole('button', { name: 'Good', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ response: exactRecall, hintCount: 1, assistance: ['consulted_materials', 'study_hint'], revealed: true, rating: 3 });
  await expect(page.getByText(/^UTC schedule:/)).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  const afterQueue: NativeQueueResponse = await (await page.request.get('/api/native-flashcards')).json();
  expect(afterQueue.queue.some(item => item.card.id === card.id)).toBe(false);
  expect(await (await page.request.get('/api/state')).json()).toEqual(before);
});

test('accepted review with a lost response retries the original frozen request after reload', async ({ page }) => {
  const writes: NativeReviewInput[] = [];
  let receipt: NativeReceipt | undefined;
  await page.route('**/api/native-flashcards/reviews', async route => {
    writes.push(route.request().postDataJSON() as NativeReviewInput);
    if (writes.length === 1) {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      receipt = await response.json() as NativeReceipt;
      await route.abort('failed');
    } else await route.continue();
  });
  await start(page);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await page.getByRole('button', { name: 'Easy', exact: true }).click();
  await expect(page.getByText('The receipt is unconfirmed. The exact pending request is retained; retry safely.', { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  expect(await page.getByLabel('Pending response', { exact: true }).textContent()).toBe(exactRecall);
  await page.getByRole('button', { name: 'Retry original submission', exact: true }).click();
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  await expect(page.getByText(`Receipt: ${receipt!.eventId}`, { exact: false })).toBeVisible();
});

test('delayed failed submission survives immediate navigation and retains assistance on retry', async ({ page }) => {
  let frozen: NativeReviewInput | undefined;
  let releaseResponse: () => void = () => { throw new Error('Response gate was not initialized'); };
  const delayedResponse = new Promise<void>(resolve => { releaseResponse = resolve; });
  await page.route('**/api/native-flashcards/reviews', async route => {
    frozen = route.request().postDataJSON() as NativeReviewInput;
    await delayedResponse;
    await route.abort('failed');
  });
  await start(page);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  const firstWrite = page.waitForRequest(request => request.url().endsWith('/native-flashcards/reviews'));
  await page.getByRole('button', { name: 'Hard', exact: true }).click();
  await firstWrite;
  await page.getByRole('button', { name: 'Source library', exact: false }).click();
  await expect(page.getByRole('heading', { name: 'Know what supports the content.' })).toBeVisible();
  const failure = page.waitForEvent('requestfailed', request => request.url().endsWith('/native-flashcards/reviews'));
  releaseResponse();
  await failure;
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  expect(await page.getByLabel('Pending response', { exact: true }).textContent()).toBe(exactRecall);
  await expect(page.getByText('Recall rating: Hard', { exact: true })).toBeVisible();
  await page.unroute('**/api/native-flashcards/reviews');
  const retried = page.waitForRequest(request => request.url().endsWith('/native-flashcards/reviews'));
  await page.getByRole('button', { name: 'Retry original submission', exact: true }).click();
  expect((await retried).postDataJSON()).toEqual(frozen);
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
});

test('a stale rating is visibly held and recovery never copies it onto the next card', async ({ page }) => {
  await start(page);
  const queue: NativeQueueResponse = await (await page.request.get('/api/native-flashcards')).json();
  const first = queue.queue[0];
  const { csrfToken } = await (await page.request.get('/api/session')).json() as { csrfToken: string };
  const control = await page.request.post('/api/native-flashcards/controls', {
    headers: { origin: 'http://127.0.0.1:5174', 'x-csrf-token': csrfToken },
    data: { clientEventId: crypto.randomUUID(), cardId: first.card.id, cardFingerprint: first.cardFingerprint,
      expectedVersion: first.version, clientNow: new Date().toISOString(), action: 'keep' },
  });
  expect(control.status()).toBe(200);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await page.getByRole('button', { name: 'Again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Held submission', exact: true })).toBeVisible();
  expect(await page.getByLabel('Pending response', { exact: true }).textContent()).toBe(exactRecall);
  await page.getByRole('button', { name: 'Keep a recovery copy and close', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Browser recovery copies', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Refresh due cards', exact: true }).click();
  await page.getByRole('button', { name: 'Review next card', exact: true }).click();
  await expect(page.getByLabel('Your recall', { exact: true })).toHaveValue('');
});

const cardPrivacyNotice = "Sends this card's prompt, its target answer and your typed recall to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.";
type PreviewInput = { cardId: string; cardFingerprint: string; response: string };
type CheckInput = PreviewInput & { previewSha256: string; consent: true };

async function mockCardCheck(page: Page, options: { closeness?: 'correct' | 'close' | 'incorrect'; fail?: boolean } = {}) {
  const previews: PreviewInput[] = [], checks: CheckInput[] = [];
  await page.route('**/api/flashcard-grade/status', route => route.fulfill({ json: {
    available: true, model: 'deepseek-flash', privacyNotice: cardPrivacyNotice, remainingFlashcardRequestsToday: 50,
  } }));
  await page.route('**/api/flashcard-grade/preview', async route => {
    const body = route.request().postDataJSON() as PreviewInput;
    previews.push(body);
    const queue = await (await page.request.get('/api/native-flashcards')).json() as NativeQueueResponse;
    const item = [...queue.queue, ...queue.held].find(candidate => candidate.card.id === body.cardId)!;
    expect(item.cardFingerprint).toBe(body.cardFingerprint);
    await route.fulfill({ json: { available: true, model: 'deepseek-flash', previewSha256: 'a'.repeat(64),
      sentData: { front: item.card.front, back: item.card.back, response: body.response }, privacyNotice: cardPrivacyNotice } });
  });
  await page.route('**/api/flashcard-grade', async route => {
    checks.push(route.request().postDataJSON() as CheckInput);
    expect(route.request().headers()['x-csrf-token']).toBeTruthy();
    if (options.fail) {
      await route.fulfill({ status: 429, json: { error: 'Daily AI grading limit reached. Choose a rating yourself.' } });
    } else await route.fulfill({ json: { closeness: options.closeness ?? 'close', source: 'ai', model: 'deepseek-flash',
      explanation: 'You recalled the main idea; include the named concept.',
      warning: 'Unofficial AI closeness check. It is not an MTEL score and does not count as evidence.' } });
  });
  return { previews, checks };
}

async function startCheck(page: Page, response: string, consent = true) {
  await openDeck(page);
  const checkbox = page.getByRole('checkbox', { name: 'Use AI checking for this session', exact: true });
  await expect(checkbox).not.toBeChecked();
  if (consent) await checkbox.check();
  await page.getByRole('button', { name: 'Review next card', exact: true }).click();
  const queue = await (await page.request.get('/api/native-flashcards')).json() as NativeQueueResponse;
  await page.getByLabel('Your recall', { exact: true }).fill(response);
  return queue.queue[0];
}

test('AI closeness freezes the timer and recall; Continue saves only the strict review fields', async ({ page }) => {
  const service = await mockCardCheck(page);
  const response = '  My recalled idea, in my own words.\nKeep this spacing.  ';
  const item = await startCheck(page, response);
  await expect(page.getByText(/^Time: \d+\.\d s$/)).toBeVisible();
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Answer checked', exact: true })).toBeFocused();
  await expect(page.getByText('Close — unofficial AI check', { exact: true })).toBeVisible();
  const elapsed = page.getByText(/^You answered in /);
  await expect(elapsed).toBeVisible();
  const frozenTime = await elapsed.textContent();
  await expect(page.getByText(item.card.back, { exact: true })).toBeVisible();
  expect(await page.getByLabel('Frozen recall', { exact: true }).textContent()).toBe(response);
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  expect(service.previews).toEqual([{ cardId: item.card.id, cardFingerprint: item.cardFingerprint, response }]);
  expect(service.checks).toEqual([{ cardId: item.card.id, cardFingerprint: item.cardFingerprint, response,
    previewSha256: 'a'.repeat(64), consent: true }]);
  // Reload retains the result and consent without paying for another check.
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByRole('checkbox', { name: 'Use AI checking for this session', exact: true })).toBeChecked();
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  await expect(elapsed).toHaveText(frozenTime!);
  expect(service.previews).toHaveLength(1);
  expect(service.checks).toHaveLength(1);
  const write = page.waitForRequest(request => request.url().endsWith('/native-flashcards/reviews'));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const body: unknown = (await write).postDataJSON();
  const parsed = NativeReviewSchema.parse(body);
  expect(parsed).toMatchObject({ cardId: item.card.id, response, rating: 2,
    assistance: [], hintCount: 0, revealed: true });
  expect(Object.keys(body as Record<string, unknown>).sort()).toEqual([
    'assistance', 'cardFingerprint', 'cardId', 'clientEventId', 'clientNow', 'expectedVersion', 'hintCount',
    'rating', 'response', 'revealed', 'revealedAt', 'startedAt', 'telemetry',
  ].sort());
  expect(parsed.telemetry).toMatchObject({
    gradeSource: 'ai',
    aiModel: 'deepseek-flash',
    aiCloseness: 'close',
    aiExplanation: 'You recalled the main idea; include the named concept.',
    suggestedRating: 2,
    ratingOverridden: false,
    tabHiddenCount: 0,
  });
  expect(parsed.telemetry?.activeVisibleMs).toBeGreaterThanOrEqual(0);
  expect(parsed.telemetry?.firstKeystrokeAt).toBeTruthy();
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
});

test('Change rating allows a manual override of an AI suggestion', async ({ page }) => {
  await mockCardCheck(page);
  await startCheck(page, 'An incomplete recollection of the idea.');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Good', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Change rating', exact: true }).click();
  const write = page.waitForRequest(request => request.url().endsWith('/native-flashcards/reviews'));
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  const parsed = NativeReviewSchema.parse((await write).postDataJSON());
  expect(parsed.rating).toBe(3);
  expect(parsed.telemetry).toMatchObject({ gradeSource: 'ai', suggestedRating: 2, ratingOverridden: true });
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
});

test('blank recall suggests Again without a preview or AI request', async ({ page }) => {
  const service = await mockCardCheck(page);
  await startCheck(page, ' \n\t ');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('No recall entered', { exact: true })).toBeVisible();
  await expect(page.getByText('Rating to save: Again', { exact: true })).toBeVisible();
  await expect(page.getByText(/^You answered in /)).toBeVisible();
  expect(service.previews).toEqual([]);
  expect(service.checks).toEqual([]);
});

test('I do not know preserves any typed recall and suggests Again without AI', async ({ page }) => {
  const service = await mockCardCheck(page);
  const response = 'A fragment I cannot finish.';
  await startCheck(page, response);
  await page.getByRole('button', { name: "I don't know", exact: true }).click();
  await expect(page.getByText('Rating to save: Again', { exact: true })).toBeVisible();
  expect(await page.getByLabel('Frozen recall', { exact: true }).textContent()).toBe(response);
  expect(service.previews).toEqual([]);
  expect(service.checks).toEqual([]);
});

test('an exact target match skips preview and AI calls', async ({ page }) => {
  const service = await mockCardCheck(page);
  const item = await startCheck(page, '');
  await page.getByLabel('Your recall', { exact: true }).fill(item.card.back);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('Correct (exact match)', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Rating to save: /)).toBeVisible();
  expect(service.previews).toEqual([]);
  expect(service.checks).toEqual([]);
});

test('the daily AI limit leaves the frozen timer, target and four fallback ratings', async ({ page }) => {
  const service = await mockCardCheck(page, { fail: true });
  const item = await startCheck(page, 'Some recalled subject matter.');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('Daily AI grading limit reached. Choose a rating yourself.', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('group', { name: 'Choose a rating', exact: true })).toBeVisible();
  for (const name of ['Again', 'Hard', 'Good', 'Easy']) await expect(page.getByRole('button', { name, exact: true })).toBeEnabled();
  await expect(page.getByText(/^You answered in /)).toBeVisible();
  await expect(page.getByText(item.card.back, { exact: true })).toBeVisible();
  expect(service.checks).toHaveLength(1);
});

test('consent off uses manual ratings and sends no preview or grade', async ({ page }) => {
  const service = await mockCardCheck(page);
  await startCheck(page, 'A non-exact recollection.', false);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('AI checking is off; choose a rating.', { exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Choose a rating', exact: true })).toBeVisible();
  expect(service.previews).toEqual([]);
  expect(service.checks).toEqual([]);
});

test('the disclosure shows the exact three fields without requesting a grade', async ({ page }) => {
  const service = await mockCardCheck(page);
  const response = '  My words\nwith exact spacing.  ';
  const item = await startCheck(page, response, false);
  await page.getByText('Show exactly what will be sent', { exact: true }).click();
  await expect(page.getByLabel('Preview prompt', { exact: true })).toBeVisible();
  expect(await page.getByLabel('Preview prompt', { exact: true }).textContent()).toBe(item.card.front);
  const maskedTarget = await page.getByLabel('Preview target answer', { exact: true }).textContent();
  expect(maskedTarget).toContain('held until you click Check answer');
  expect(maskedTarget).not.toContain(item.card.back);
  await expect(page.getByText(item.card.back, { exact: true })).toHaveCount(0);
  expect(await page.getByLabel('Preview recall', { exact: true }).textContent()).toBe(response);
  await expect(page.getByText(cardPrivacyNotice, { exact: true }).last()).toBeVisible();
  expect(service.previews).toEqual([{ cardId: item.card.id, cardFingerprint: item.cardFingerprint, response }]);
  expect(service.checks).toEqual([]);
  await expect(page.getByRole('button', { name: 'Check answer', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  expect(await page.getByLabel('Preview target answer', { exact: true }).textContent()).toBe(item.card.back);
  expect(service.checks).toEqual([]);
});

test('a correct fast recall with consulted materials is capped at Hard', async ({ page }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  const service = await mockCardCheck(page, { closeness: 'correct' });
  await startCheck(page, 'The correct idea expressed in different words.');
  await page.getByLabel('I consulted materials or received help', { exact: true }).check();
  await page.clock.runFor(1000);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('Correct — unofficial AI check', { exact: true })).toBeVisible();
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  await expect(page.getByText(/help or hints used, capped at Hard/i)).toBeVisible();
  expect(service.checks).toHaveLength(1);
  expect(Object.keys(service.checks[0]).sort()).toEqual(['cardId', 'cardFingerprint', 'response', 'previewSha256', 'consent'].sort());
});

test('a slow AI request times out to manual ratings and ignores a late response', async ({ page }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  await mockCardCheck(page);
  let finish: () => void = () => { throw new Error('The delayed response was not initialized'); };
  const delayed = new Promise<void>(resolve => { finish = resolve; });
  let delivered: () => void = () => { throw new Error('The delivery gate was not initialized'); };
  const delivery = new Promise<void>(resolve => { delivered = resolve; });
  await page.route('**/api/flashcard-grade', async route => {
    await delayed;
    await route.fulfill({ json: { closeness: 'correct', source: 'ai', explanation: 'Your recall matches the idea.' } });
    delivered();
  });
  const item = await startCheck(page, 'A recall awaiting the checker.');
  const checking = page.waitForRequest(request => new URL(request.url()).pathname === '/api/flashcard-grade');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await checking;
  await expect(page.getByText('Checking with DeepSeek…', { exact: true })).toBeVisible();
  const elapsed = page.getByText(/^You answered in /);
  const frozenTime = await elapsed.textContent();
  await page.clock.runFor(55_001);
  await expect(page.getByRole('alert')).toHaveText('The AI check timed out. Choose a rating yourself.');
  await expect(page.getByRole('group', { name: 'Choose a rating', exact: true })).toBeVisible();
  await expect(elapsed).toHaveText(frozenTime!);
  await expect(page.getByText(item.card.back, { exact: true })).toBeVisible();
  const responseFinished = page.waitForEvent('requestfinished', request => new URL(request.url()).pathname === '/api/flashcard-grade');
  finish();
  await delivery;
  await responseFinished;
  await page.clock.runFor(100);
  await expect(page.getByRole('alert')).toHaveText('The AI check timed out. Choose a rating yourself.');
  for (const name of ['Again', 'Hard', 'Good', 'Easy']) await expect(page.getByRole('button', { name, exact: true })).toBeEnabled();
  await expect(page.getByText('Correct — unofficial AI check', { exact: true })).toHaveCount(0);
});

test('a revealed version-one draft without a check recovers into manual ratings without AI', async ({ page }) => {
  const service = await mockCardCheck(page);
  const response = 'Recall preserved by an earlier version.';
  await startCheck(page, response);
  await page.evaluate(() => {
    const key = 'sei.native-flashcards.draft.v1';
    const saved = JSON.parse(localStorage.getItem(key)!) as { schemaVersion: number; active: { revealedAt: string | null; check?: unknown } };
    saved.active.revealedAt = new Date().toISOString();
    delete saved.active.check;
    localStorage.setItem(key, JSON.stringify(saved));
  });
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByRole('checkbox', { name: 'Use AI checking for this session', exact: true })).toBeChecked();
  await expect(page.getByRole('group', { name: 'Choose a rating', exact: true })).toBeVisible();
  await expect(page.getByText(/^You answered in /)).toBeVisible();
  expect(await page.getByLabel('Frozen recall', { exact: true }).textContent()).toBe(response);
  expect(service.previews).toEqual([]);
  expect(service.checks).toEqual([]);
});

test('keyboard loop auto-focuses recall and completes manual and suggested reviews without mouse clicks', async ({ page }) => {
  await mockCardCheck(page, { closeness: 'close' });
  await openDeck(page);
  await expect(page.getByRole('heading', { name: 'Ready to review', exact: true })).toBeVisible();
  const writes: NativeReviewInput[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/native-flashcards/reviews')) writes.push(request.postDataJSON() as NativeReviewInput);
  });
  // Space starts next card and auto-focuses the recall textarea.
  await page.keyboard.press('Space');
  const recall = page.getByLabel('Your recall', { exact: true });
  await expect(recall).toBeFocused();
  await recall.fill('Manual keyboard recall.');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('heading', { name: 'Answer checked', exact: true })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Choose a rating', exact: true })).toBeVisible();
  await page.waitForTimeout(400);
  await page.keyboard.press('3');
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Ready to review', exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].rating).toBe(3);

  // With AI checking on, Enter accepts the suggested rating after reveal.
  await page.getByRole('checkbox', { name: 'Use AI checking for this session', exact: true }).check();
  await page.getByRole('heading', { name: 'Ready to review', exact: true }).focus();
  await page.waitForTimeout(400);
  await page.keyboard.press('Space');
  await expect(recall).toBeFocused();
  await recall.fill('Second card recalled with AI suggestion.');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Answer checked', exact: true })).toBeFocused();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter');
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1].rating).toBe(2);
});

test('auto-advance toggle defaults off and smoothly opens the next due card while keeping the receipt visible', async ({ page }) => {
  await openDeck(page);
  const toggle = page.getByRole('switch', { name: 'Auto-advance', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.getByRole('button', { name: 'Review next card', exact: true }).click();
  const firstPrompt = await page.locator('#flashcard-front').textContent();
  await page.getByLabel('Your recall', { exact: true }).fill('Auto-advance test recall.');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  await expect(page.getByText(/^UTC schedule:/)).toBeVisible();
  await expect(page.getByText(/Receipt:/)).toBeVisible();
  await expect(page.getByLabel('Your recall', { exact: true })).toBeFocused({ timeout: 5000 });
  expect(await page.locator('#flashcard-front').textContent()).not.toBe(firstPrompt);
  await expect(page.getByText(/^UTC schedule:/)).toBeVisible();
});

test('batch keep schedule sequentially acknowledges updated cards with per-card receipts', async ({ page }) => {
  const realQueue = await (await page.request.get('/api/native-flashcards')).json() as NativeQueueResponse;
  const stalePair = realQueue.queue.slice(0, 2).map(item => ({
    ...item,
    stale: true,
    acknowledgedFingerprint: '0'.repeat(64),
  }));
  const remaining = new Map(stalePair.map(item => [item.card.id, item]));
  const controlCalls: Array<{ clientEventId: string; cardId: string; action: string; expectedVersion: number }> = [];

  await page.route('**/api/native-flashcards', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const json = await response.json() as NativeQueueResponse;
    const held = Array.from(remaining.values());
    await route.fulfill({ json: { ...json, held, summary: { ...json.summary, held: held.length } } });
  });
  await page.route('**/api/native-flashcards/controls', async route => {
    const body = route.request().postDataJSON() as {
      clientEventId: string; cardId: string; cardFingerprint: string; expectedVersion: number; action: string;
    };
    controlCalls.push(body);
    const target = remaining.get(body.cardId)!;
    remaining.delete(body.cardId);
    await route.fulfill({
      json: {
        clientEventId: body.clientEventId,
        eventId: `evt-batch-${controlCalls.length}`,
        cardId: body.cardId,
        version: body.expectedVersion + 1,
        cardFingerprint: body.cardFingerprint,
        schedule: target.schedule,
        suspended: false,
        serverNow: new Date().toISOString(),
      },
    });
  });

  await openDeck(page);
  const batchButton = page.getByRole('button', { name: 'Keep schedule for all 2 updated cards', exact: true });
  await expect(batchButton).toBeVisible();
  await batchButton.click();
  await expect(page.getByText('Kept the schedule for all 2 updated cards. Each card has its own receipt; prior history is preserved.', { exact: true })).toBeVisible();
  expect(controlCalls).toHaveLength(2);
  expect(controlCalls.map(call => call.action)).toEqual(['keep', 'keep']);
  expect(new Set(controlCalls.map(call => call.clientEventId)).size).toBe(2);
  await expect(page.getByText('Kept 2 of 2 updated cards · per-card receipts', { exact: true })).toBeVisible();
});

type AppealInput = {
  cardId: string;
  cardFingerprint: string;
  response: string;
  originalCloseness: 'correct' | 'close' | 'incorrect';
  originalExplanation: string | null;
  currentCloseness: 'correct' | 'close' | 'incorrect';
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  message: string;
  consent: true;
};

test('appealing a close AI verdict updates the saved FSRS rating, survives reload, and logs the original verdict', async ({ page }) => {
  await mockCardCheck(page, { closeness: 'close' });
  const appeals: AppealInput[] = [];
  await page.route('**/api/flashcard-grade/appeal', async route => {
    const body = route.request().postDataJSON() as AppealInput;
    appeals.push(body);
    expect(route.request().headers()['x-csrf-token']).toBeTruthy();
    await route.fulfill({ json: {
      reply: 'Your wording names the same rule, so I will mark this correct.',
      decision: 'change',
      closeness: 'correct',
      reason: 'The recall names the required rule in different words.',
      model: 'deepseek-flash',
      remainingFlashcardRequestsToday: 49,
      warning: 'Unofficial AI appeal review. It is not an MTEL score and does not count as evidence.',
    } });
  });
  const response = 'A different wording that captures the same rule.';
  const item = await startCheck(page, response);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Appeal / ask why', exact: true }).click();
  await expect(page.getByText(FLASHCARD_APPEAL_PRIVACY_NOTICE, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'My wording captures the same rule', exact: true }).click();
  const appealMessage = page.getByLabel('Your question or appeal', { exact: true });
  await expect(appealMessage).toHaveValue('My wording captures the same rule');
  await appealMessage.press('Control+Enter');
  await expect(page.getByText(/^Updated to (Good|Easy) \(from Hard\)$/)).toBeVisible();
  await expect(page.getByText('The recall names the required rule in different words.', { exact: true })).toBeVisible();
  const ratingLine = page.getByText(/^Rating to save: (Good|Easy)$/);
  await expect(ratingLine).toBeVisible();
  const finalName = ((await ratingLine.textContent()) ?? '').replace('Rating to save: ', '').trim();
  const expectedRating = finalName === 'Easy' ? 4 : 3;
  expect(appeals).toHaveLength(1);
  expect(appeals[0]).toMatchObject({
    cardId: item.card.id,
    cardFingerprint: item.cardFingerprint,
    response,
    originalCloseness: 'close',
    originalExplanation: 'You recalled the main idea; include the named concept.',
    currentCloseness: 'close',
    history: [],
    message: 'My wording captures the same rule',
    consent: true,
  });
  expect(Object.keys(appeals[0]).sort()).toEqual([
    'cardId', 'cardFingerprint', 'response', 'originalCloseness', 'originalExplanation',
    'currentCloseness', 'history', 'message', 'consent',
  ].sort());
  // Reload reopens the saved thread and keeps the updated suggested rating.
  await page.reload();
  await page.getByRole('button', { name: 'Flashcards', exact: false }).click();
  await expect(page.getByLabel('Appeal conversation', { exact: true })).toBeVisible();
  await expect(page.getByText('Your wording names the same rule, so I will mark this correct.', { exact: true })).toBeVisible();
  await expect(page.getByText(`Updated to ${finalName} (from Hard)`, { exact: true })).toBeVisible();
  await expect(page.getByText(`Rating to save: ${finalName}`, { exact: true })).toBeVisible();
  expect(appeals).toHaveLength(1);
  const write = page.waitForRequest(request => request.url().endsWith('/native-flashcards/reviews'));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const parsed = NativeReviewSchema.parse((await write).postDataJSON());
  expect(parsed.rating).toBe(expectedRating);
  expect(parsed.telemetry).toMatchObject({
    gradeSource: 'ai',
    aiCloseness: 'close',
    aiExplanation: 'You recalled the main idea; include the named concept.',
    suggestedRating: 2,
    appealed: true,
    appealOutcome: 'changed',
    appealFinalCloseness: 'correct',
    appealFinalRating: expectedRating,
    appealReason: 'The recall names the required rule in different words.',
    appealTurns: 1,
    ratingOverridden: false,
  });
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
});

test('an upheld appeal keeps the original rating and logs the upheld outcome', async ({ page }) => {
  await mockCardCheck(page, { closeness: 'close' });
  const appeals: AppealInput[] = [];
  await page.route('**/api/flashcard-grade/appeal', async route => {
    const body = route.request().postDataJSON() as AppealInput;
    appeals.push(body);
    await route.fulfill({ json: {
      reply: 'The target answer requires the named concept, so the original grade stands.',
      decision: 'uphold',
      closeness: 'close',
      reason: 'The response omits the named concept required by the target.',
      model: 'deepseek-flash',
      remainingFlashcardRequestsToday: 48,
      warning: 'Unofficial AI appeal review. It is not an MTEL score and does not count as evidence.',
    } });
  });
  const response = 'An answer that stays close but leaves out the named idea.';
  const item = await startCheck(page, response);
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Appeal / ask why', exact: true }).click();
  await page.getByLabel('Your question or appeal', { exact: true }).fill('Why does this not count as correct?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Upheld', { exact: true })).toBeVisible();
  await expect(page.getByText('The response omits the named concept required by the target.', { exact: true })).toBeVisible();
  await expect(page.getByText('Rating to save: Hard', { exact: true })).toBeVisible();
  expect(appeals).toHaveLength(1);
  expect(appeals[0]).toMatchObject({
    cardId: item.card.id,
    currentCloseness: 'close',
    message: 'Why does this not count as correct?',
  });
  const write = page.waitForRequest(request => request.url().endsWith('/native-flashcards/reviews'));
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  const parsed = NativeReviewSchema.parse((await write).postDataJSON());
  expect(parsed.rating).toBe(2);
  expect(parsed.telemetry).toMatchObject({
    gradeSource: 'ai',
    aiCloseness: 'close',
    suggestedRating: 2,
    appealed: true,
    appealOutcome: 'upheld',
    appealFinalCloseness: 'close',
    appealFinalRating: 2,
    appealReason: 'The response omits the named concept required by the target.',
    appealTurns: 1,
    ratingOverridden: false,
  });
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
});

test('reviewing a card updates HUD XP and streak, and End session summarizes the session', async ({ page }) => {
  await openDeck(page);
  await page.getByRole('button', { name: 'Review next card', exact: true }).click();
  await page.getByLabel('Your recall', { exact: true }).fill('A session summary recall.');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();

  // The receipt and HUD both surface the calm +XP metadata; the live stats route drives the streak.
  await expect(page.getByText('+15 XP', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/^Streak: \d+ days?$/)).toBeVisible();
  await expect(page.getByText(/^\d+ XP total$/)).toBeVisible();

  await page.getByRole('button', { name: 'End session', exact: true }).click();
  const summary = page.getByRole('region', { name: 'Session summary' });
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('Cards done');
  await expect(summary).toContainText('100%');
  await expect(summary).toContainText('15 XP');
  await expect(summary).toContainText('Daily streak');
  await expect(summary.getByRole('button', { name: 'Start fresh session', exact: true })).toBeVisible();
  await expect(summary.getByRole('button', { name: 'Continue reviewing', exact: true })).toBeVisible();
});

function readyStats() {
  return {
    serverNow: new Date().toISOString(),
    gamification: {
      totalXp: 640,
      reviewedToday: 4,
      currentStreakDays: 9,
      longestStreakDays: 12,
      activeDays: 18,
      objectiveLevels: [
        {
          code: '0001', objectiveId: 'objective::0001', title: 'Foundations of sheltered instruction',
          xp: 140, level: 3, label: 'Steady', nextLevelXp: 220, xpIntoLevel: 20, xpForNextLevel: 100,
        },
      ],
    },
    schedulerData: {
      activeScheduler: 'FSRS-6', totalReviews: 420, uniqueCardsReviewed: 38, totalCatalogCards: 38,
      meanReviewsPerCard: 11.1, medianReviewsPerCard: 10, cardsWithMinReviews: 38,
      daysOfHistory: 45, activeReviewDays: 21, firstReviewAt: null, latestReviewAt: null,
      appealedReviews: 6, appealChangedReviews: 3, reviewsWithFullHistory: 400,
      readiness: {
        ready: true, status: 'ready',
        message: 'Enough review history for a fair offline RWKV-style vs FSRS-6 benchmark comparison. FSRS-6 remains the active scheduler; this is a data-readiness check, not a score or exam prediction.',
        checks: [
          { key: 'totalReviews', label: 'Total reviews', current: 420, target: 400, met: true },
          { key: 'meanReviewsPerCard', label: 'Mean reviews per reviewed card', current: 11.1, target: 5, met: true },
          { key: 'cardsWithDepth', label: 'Cards with at least 4 reviews', current: 38, target: 25, met: true },
          { key: 'daysOfHistory', label: 'Calendar days of history', current: 45, target: 30, met: true },
          { key: 'activeReviewDays', label: 'Active study days', current: 21, target: 14, met: true },
        ],
      },
    },
  };
}

test('Scheduler data shows the live collecting metrics and readiness message', async ({ page }) => {
  await openDeck(page);
  const panel = page.getByRole('region', { name: 'Scheduler data' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('FSRS-6 active', { exact: false })).toBeVisible();
  await expect(panel.getByText('Total reviews', { exact: true })).toBeVisible();
  await expect(panel.getByText('Reviews / card', { exact: true })).toBeVisible();
  await expect(panel.getByText('Days of history', { exact: true })).toBeVisible();
  await expect(panel.getByText(/cards with ≥ 4 reviews/)).toBeVisible();
  await expect(panel.getByText(/Collecting benchmark data:/)).toBeVisible();
  await expect(panel.getByText(/collecting/, { exact: false }).first()).toBeVisible();
});

test('Scheduler data renders a mocked ready benchmark state', async ({ page }) => {
  await page.route('**/api/native-flashcards/stats', route => route.fulfill({ json: readyStats() }));
  await openDeck(page);
  const panel = page.getByRole('region', { name: 'Scheduler data' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText('ready for benchmark', { exact: true })).toBeVisible();
  await expect(panel.getByText('420', { exact: true })).toBeVisible();
  await expect(panel.getByText('11.1', { exact: true })).toBeVisible();
  await expect(panel.getByText('45', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Enough review history for a fair offline RWKV-style vs FSRS-6 benchmark comparison/)).toBeVisible();
  await page.getByText(/Threshold checks \(5\/5 met\)/, { exact: false }).click();
  await expect(panel.getByText('420 / 400', { exact: true })).toBeVisible();
});

test('mobile layout keeps gamification and scheduler panels within the viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openDeck(page);
  await expect(page.getByRole('region', { name: 'Scheduler data' })).toBeVisible();
  await page.getByText('MTEL objective levels', { exact: true }).click();
  await expect(page.getByText('Obj. 0001', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await page.getByRole('button', { name: 'Review next card', exact: true }).click();
  await page.getByLabel('Your recall', { exact: true }).fill('A narrow viewport recall.');
  await page.getByRole('button', { name: 'Check answer', exact: true }).click();
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  await expect(page.getByText('Review saved. This schedules the card only; it creates no learning evidence.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'End session', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Session summary' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
