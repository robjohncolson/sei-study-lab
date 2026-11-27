import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {afterEach, describe, expect, it} from 'vitest';
import {getAttemptEligibility, type Catalog, validateCatalog} from '../packages/shared/src/index.js';
import {deriveCoverage} from '../packages/shared/src/coverage.js';
import {SOURCE_COVERAGE_CONTRACT} from '../packages/shared/src/coverage-contract.js';
import {planSession, type PlannerState} from '../packages/shared/src/planner.js';
import type {FlashcardSummary} from '../packages/shared/src/native-fsrs.js';
import {estimateStudyPlan} from '../packages/shared/src/study-estimate.js';
import {SeiStore} from '../apps/server/src/store.js';
import {readPracticeGapsBaseline} from './practice-gaps-2026-11-baseline';
import {SOURCE_COVERAGE_CONTRACT as baseContract} from './fixtures/coverage-contract-25a62bf452e5dcc20c2ccad40dfdcffbb377674c';

const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'));
const catalog = read('content/catalog.json') as Catalog;
const baseline = readPracticeGapsBaseline();
const module = read('content/practice-gaps-2026-11-module.json') as Pick<Catalog, 'lessons' | 'tasks' | 'cards'>;
const checks = module.tasks;
const bindings = SOURCE_COVERAGE_CONTRACT.slice(baseContract.length);
const lawStatement = 'mtel56.obj.0001.ds.02';
const empty = (): PlannerState => ({attempts: [], judgments: [], evidenceEvents: [], drafts: []});
const stores: SeiStore[] = [];
const store = (value = catalog) => {
  const s = new SeiStore(value, ':memory:', false, () => new Date('2026-11-20T12:00:00.000Z'));
  stores.push(s);
  return s;
};
afterEach(() => stores.splice(0).forEach(s => s.close()));

describe('Practice-gaps slice: checks for unpractised statements and cards for Objectives 0002-0003', () => {
  it('passes offline fixture, source, review hash, key, scope and author-recipe checks', () => {
    expect(validateCatalog(catalog)).toEqual([]);
    // The child is killed after two minutes, so a stuck verifier cannot block the worker past the test timeout.
    const output = execFileSync(process.execPath, ['--experimental-strip-types', '--test-reporter=tap', 'scripts/verify-practice-gaps-2026-11.mjs'], {encoding: 'utf8', timeout: 120000});
    expect(output).toMatch(/# fail 0/);
    expect(output).toMatch(/^# pass 9$/m);
  }, 150000);

  it('gives every official statement of Objectives 0001-0012 reviewed practice while every objective stays incomplete', () => {
    const before = deriveCoverage(baseline, undefined, baseContract);
    const report = deriveCoverage(catalog);
    const official = baseline.statements.filter(s => /^mtel56\.obj\.00(?:0[1-9]|1[0-2])\./.test(s.id));
    expect(official).toHaveLength(59);
    expect(before.statements.filter(s => official.some(o => o.id === s.statementId) && s.reviewedPractice.length === 0)).toHaveLength(15);
    for (const statement of official) {
      expect(catalog.statements.find(s => s.id === statement.id)).toEqual(statement);
      const row = report.statements.find(s => s.statementId === statement.id)!;
      const earlier = before.statements.find(s => s.statementId === statement.id)!;
      expect(row.text).toBe(statement.text);
      expect(row.reviewedPractice.length).toBeGreaterThan(0);
      expect(row.gaps.length).toBeGreaterThan(0);
      expect(row).toMatchObject({independentEvidence: [], pendingJudgments: [], complete: false, needsRecheck: false});
      // Practice-only bindings add no lesson instruction and remove nothing that was reported before.
      expect(row.partialInstruction).toEqual(earlier.partialInstruction);
      for (const entry of earlier.reviewedPractice) expect(row.reviewedPractice).toContainEqual(entry);
      const bound = bindings.filter(b => b.statementId === statement.id).map(b => b.tasks[0].taskId);
      expect(row.reviewedPractice.map(t => t.taskId).sort()).toEqual([...earlier.reviewedPractice.map(t => t.taskId), ...bound].sort());
    }
    expect(report.totals.reviewedPracticeCount).toBe(before.totals.reviewedPracticeCount + 15);
    expect(report.totals.partialInstructionCount).toBe(before.totals.partialInstructionCount);
    expect(report.totals.sourceCheckedTaskCount).toBe(before.totals.sourceCheckedTaskCount + checks.length);
    expect(report.totals.independentEvidenceCount).toBe(0);
    expect(report.totals.humanReviewedTaskCount).toBe(0);
    expect(report.objectives.every(o => !o.complete && o.gaps.length > 0)).toBe(true);
    expect(store().state()).toMatchObject({attempts: [], judgments: [], evidenceEvents: [], drafts: []});
  });

  it('adds narrow law practice without lesson instruction or a claim of legal completeness', () => {
    const law = bindings.filter(b => b.statementId === lawStatement);
    expect(law.length).toBeGreaterThan(0);
    const row = deriveCoverage(catalog).statements.find(s => s.statementId === lawStatement)!;
    expect(row).toMatchObject({partialInstruction: [], complete: false, needsRecheck: false});
    expect(row.reviewedPractice.map(t => t.taskId).sort()).toEqual(law.map(b => b.tasks[0].taskId).sort());
    for (const b of law) {
      expect(row.gaps).toContain(b.remainingGap);
      const item = checks.find(t => t.id === b.tasks[0].taskId)!;
      expect(item.sourceRefs.some(id => /^source\.gaps\.(?:mgl|acts|cmr|idea)/.test(id))).toBe(true);
    }
    expect(deriveCoverage(baseline, undefined, baseContract).statements.find(s => s.statementId === lawStatement)!.reviewedPractice).toEqual([]);
  });

  it('grades every option with the authored rationale and only its narrow observation scope', () => {
    for (const item of checks) {
      const binding = bindings.find(b => b.tasks.some(t => t.taskId === item.id))!;
      for (const option of item.options!) {
        const s = store();
        const result = s.submit({taskId: item.id, taskVersion: item.version, answer: option.id, hintCount: 0}, 'synthetic-finite-choice');
        const correct = item.answerKey!.accepted.includes(option.id);
        expect(result.attempt.originalAnswer).toBe(option.id);
        expect(result.judgment.result).toMatchObject({status: correct ? 'correct' : 'incorrect', provisional: false, sourceChecked: true,
          feedback: correct ? item.answerKey!.feedback : item.answerKey!.wrongFeedback[option.id]});
        const report = deriveCoverage(catalog, s.state());
        const observations = report.statements.flatMap(row => row.independentEvidence.filter(e => e.attemptId === result.attempt.id)
          .map(e => ({statementId: row.statementId, scope: e.scope})));
        expect(observations).toEqual(correct ? [{statementId: binding.statementId, scope: binding.scope}] : []);
        expect(report.objectives.every(o => !o.complete)).toBe(true);
        s.close();
        stores.splice(stores.indexOf(s), 1);
      }
    }
  }, 180000);

  it('keeps the blank-account estimate at fourteen sessions with six more cards and no recheck flags', () => {
    // Pinned from the estimate for the 25a62bf catalog: 14, 14 and 13 sessions on these three dates.
    const notStarted: FlashcardSummary = {initialized: false, total: 0, due: 0, new: 0, learning: 0, review: 0, held: 0};
    const estimate = (now: string) => estimateStudyPlan({catalog, state: empty(), flashcards: notStarted, now});
    const today = estimate('2026-11-20T12:00:00-05:00');
    expect(today).toMatchObject({remainingSessions: 14, deckNotStarted: true, totalCards: baseline.cards.length + module.cards.length});
    expect(today.objectives.every(objective => objective.status === 'unseen' && objective.missSignals === 0)).toBe(true);
    expect(estimate('2026-12-20T12:00:00-05:00').remainingSessions).toBe(14);
    expect(estimate('2027-01-10T12:00:00-05:00').remainingSessions).toBe(13);
    expect(deriveCoverage(catalog).statements.some(statement => statement.needsRecheck)).toBe(false);
  });

  it('keeps correlated decisions in one exposure family instead of counting variants as fresh evidence', () => {
    // Five new checks repeat a decision that an existing task already tests; two pairs of new checks give away part of each other.
    const pairs = [
      ['task.obj0005.shared-proficiency-planning', 'task.obj0010.l1-transfer'],
      ['task.obj0012.supplementary-material-choice', 'task.obj0010.l1-transfer'],
      ['task.obj0008.text-comprehension-gap', 'task.social-academic'],
      ['task.obj0012.framework-anticipated-need', 'task.social-academic'],
      ['task.obj0008.iep-language-needs', 'task.shared-plan'],
      ['task.obj0012.standard-for-language-need', 'task.obj0012.social-instructional-scope'],
      ['task.obj0012.background-before-reading', 'task.obj0005.conversation-to-text-task'],
    ];
    for (const [currentId, earlierId] of pairs) {
      const current = catalog.tasks.find(t => t.id === currentId)!, earlier = catalog.tasks.find(t => t.id === earlierId)!;
      expect(current.familyId).toBe(earlier.familyId);
      const prior = {id: 'synthetic-prior', taskId: earlier.id, taskVersion: earlier.version, exposureGroupId: earlier.familyId,
        startedAt: '2026-11-01T12:00:00Z', submittedAt: '2026-11-01T12:00:00Z', hintCount: 0, assistance: []};
      const immediate = {...prior, id: 'synthetic-current', taskId: current.id, exposureGroupId: current.familyId,
        startedAt: '2026-11-01T13:00:00Z', submittedAt: '2026-11-01T13:00:00Z'};
      expect(getAttemptEligibility(immediate, [prior, immediate]).eligible).toBe(false);
      const nextDay = {...immediate, startedAt: '2026-11-02T13:00:00Z', submittedAt: '2026-11-02T13:00:00Z'};
      expect(getAttemptEligibility(nextDay, [prior, nextDay]).eligible).toBe(true);
    }
    const shared = new Set(pairs.flat());
    const others = checks.filter(t => !shared.has(t.id));
    expect(checks.length - others.length).toBe(9);
    expect(new Set(others.map(t => t.familyId)).size).toBe(others.length);
    expect(others.every(t => !baseline.tasks.some(old => old.familyId === t.familyId))).toBe(true);
  });

  it('does not convert drafts or hinted checks into independent evidence', () => {
    const s = store(), before = s.state();
    deriveCoverage(catalog, before);
    planSession({catalog, state: before, now: '2026-11-20T12:00:00Z'});
    expect(s.state()).toEqual(before);
    const item = checks[0];
    s.saveDraft(item.id, item.version, {answer: item.answerKey!.accepted[0], hintCount: 1});
    expect(s.state().attempts).toEqual([]);
    const result = s.submit({taskId: item.id, taskVersion: item.version, answer: item.answerKey!.accepted[0], hintCount: 1}, 'synthetic-assisted');
    expect(result.judgment.result.status).toBe('correct');
    expect(result.evidenceEvents.every(e => !e.eligible)).toBe(true);
    expect(deriveCoverage(catalog, s.state()).totals.independentEvidenceCount).toBe(0);
    for (const current of checks) {
      const isolated = {...catalog, tasks: [{...current, reviewState: 'draft' as const}]};
      expect(planSession({catalog: isolated, state: empty(), now: '2026-11-20T12:00:00Z'}).recommendations.every(r => r.taskId !== current.id)).toBe(true);
    }
  });

  it('preserves earlier attempts, judgments and evidence when the new checks are seeded', () => {
    const live = structuredClone(baseline), s = store(live);
    const old = baseline.tasks.find(t => t.kind === 'mc')!;
    s.submit({taskId: old.id, taskVersion: old.version, answer: old.answerKey!.accepted[0], hintCount: 0}, 'synthetic-before-gaps');
    const before = s.exportData();
    Object.assign(live, structuredClone(catalog));
    s.transaction(() => s.seedCatalog());
    s.transaction(() => s.seedCatalog());
    const after = s.exportData();
    expect(after.attempts).toEqual(before.attempts);
    expect(after.judgments).toEqual(before.judgments);
    expect(after.evidenceEvents).toEqual(before.evidenceEvents);
    for (const key of ['sources', 'tasks', 'mentorTexts', 'rubrics'] as const) {
      expect(after.catalog[key].slice(0, before.catalog[key].length)).toEqual(before.catalog[key]);
    }
    expect(after.catalog.tasks).toHaveLength(baseline.tasks.length + checks.length);
  });

  it('reviews the six new source-bound cards without producing attempts, judgments or evidence', () => {
    const s = store(), before = s.state();
    expect(s.native.initialize()).toEqual({initialized: catalog.cards.length});
    for (const card of module.cards) {
      const queue = s.native.queue(), item = queue.queue.find(i => i.card.id === card.id)!;
      const activeCard = catalog.cards.find(c => c.id === card.id)!;
      expect(item.card).toEqual(activeCard);
      expect({id: item.card.id, source: item.card.source, tags: item.card.tags}).toEqual({id: card.id, source: card.source, tags: card.tags});
      s.native.review({clientEventId: randomUUID(), cardId: card.id, cardFingerprint: item.cardFingerprint,
        expectedVersion: item.version, clientNow: queue.serverNow, startedAt: queue.serverNow,
        revealedAt: queue.serverNow, revealed: true, response: 'Synthetic recalled explanation', hintCount: 0, assistance: [], rating: 3});
    }
    const after = s.state();
    expect(after.attempts).toEqual(before.attempts);
    expect(after.judgments).toEqual(before.judgments);
    expect(after.evidenceEvents).toEqual(before.evidenceEvents);
  });

  it('enrolls the appended cards into a started deck while preserving earlier scheduler history', () => {
    const live = structuredClone(baseline), s = store(live);
    expect(s.native.initialize()).toEqual({initialized: baseline.cards.length});
    const queue = s.native.queue(), first = queue.queue[0];
    const response = '  Synthetic earlier recall\nOriginal spacing: é.  ';
    s.native.review({clientEventId: randomUUID(), cardId: first.card.id, cardFingerprint: first.cardFingerprint,
      expectedVersion: first.version, clientNow: queue.serverNow, startedAt: queue.serverNow,
      revealedAt: queue.serverNow, revealed: true, response, hintCount: 0, assistance: [], rating: 3});
    const history = s.native.history();
    Object.assign(live, structuredClone(catalog));
    expect(s.native.initialize()).toEqual({initialized: module.cards.length});
    expect(s.native.initialize()).toEqual({initialized: 0});
    s.native.rebuild();
    const after = s.native.history();
    expect(after.slice(0, history.length)).toEqual(history);
    expect(after.find(event => event.kind === 'review')?.request).toMatchObject({response});
    expect(after.filter(event => event.kind === 'init')).toHaveLength(catalog.cards.length);
    expect(s.native.queue().queue.map(i => i.card.id)).toEqual(expect.arrayContaining(module.cards.map(c => c.id)));
    expect(s.state()).toMatchObject({attempts: [], judgments: [], evidenceEvents: []});
  });
});
