import {describe, expect, it} from 'vitest';
import type {NativeRating} from '../packages/shared/src/native-fsrs.js';
import {
  computeFlashcardStats, dayEtFromIso, FLASHCARD_XP_BY_RATING, levelForObjectiveXp,
  objectiveCodesFromTags, OBJECTIVE_LEVEL_TIERS, SCHEDULER_READINESS_THRESHOLDS, xpForRating,
  type FlashcardStatsEvent, type SchedulerReadinessThresholds,
} from '../packages/shared/src/flashcard-stats.js';

type Telemetry = {activeVisibleMs?: number | null; appealed?: boolean | null; appealOutcome?: 'upheld' | 'changed' | null};

const review = (cardId: string, at: string, rating: NativeRating = 3, telemetry: Telemetry = {}): FlashcardStatsEvent => ({
  kind: 'review', cardId, serverNow: at,
  request: {rating, telemetry: {activeVisibleMs: 5000, appealed: false, ...telemetry}},
});
const cards = [
  {id: 'card-a', tags: ['objective::0001']},
  {id: 'card-b', tags: ['objective::0001', 'objective::0002']},
];
const objectives = [
  {id: 'mtel56.obj.0001', text: 'Analyze learner data and policies.'},
  {id: 'mtel56.obj.0002', text: 'Apply knowledge of learner diversity.'},
];
const compute = (
  events: FlashcardStatsEvent[],
  nowIso = '2026-11-27T17:00:00.000Z',
  overrides: {thresholds?: Partial<SchedulerReadinessThresholds>} = {},
) => computeFlashcardStats({events, cards, objectives, nowIso, ...overrides});

describe('flashcard XP and objective levels', () => {
  it('exposes the approved XP scale and tier constants', () => {
    expect(FLASHCARD_XP_BY_RATING).toEqual({1: 5, 2: 10, 3: 15, 4: 20});
    expect(OBJECTIVE_LEVEL_TIERS).toEqual([
      {level: 0, label: 'Unstarted', minXp: 0},
      {level: 1, label: 'Warming up', minXp: 20},
      {level: 2, label: 'Building', minXp: 60},
      {level: 3, label: 'Steady', minXp: 120},
      {level: 4, label: 'Sharp', minXp: 220},
      {level: 5, label: 'Anchored', minXp: 360},
    ]);
    expect(SCHEDULER_READINESS_THRESHOLDS).toEqual({
      minTotalReviews: 400, minMeanReviewsPerCard: 5, minReviewsPerCardForDepth: 4,
      minCardsWithDepth: 25, minDaysOfHistory: 30, minActiveReviewDays: 14,
    });
    for (const rating of [1, 2, 3, 4] as const) expect(xpForRating(rating)).toBe(FLASHCARD_XP_BY_RATING[rating]);
  });

  it('scales XP by the final saved rating, including an appealed change', () => {
    const events = [
      review('card-a', '2026-11-27T15:00:00.000Z', 1),
      review('card-a', '2026-11-27T15:01:00.000Z', 2),
      review('card-a', '2026-11-27T15:02:00.000Z', 3),
      review('card-a', '2026-11-27T15:03:00.000Z', 4, {appealed: true, appealOutcome: 'changed'}),
    ];
    expect(compute(events).gamification.totalXp).toBe(50);
  });

  it.each([
    [0, 0, 'Unstarted', 20, 0, 20],
    [19, 0, 'Unstarted', 20, 19, 20],
    [20, 1, 'Warming up', 60, 0, 40],
    [59, 1, 'Warming up', 60, 39, 40],
    [60, 2, 'Building', 120, 0, 60],
    [119, 2, 'Building', 120, 59, 60],
    [120, 3, 'Steady', 220, 0, 100],
    [219, 3, 'Steady', 220, 99, 100],
    [220, 4, 'Sharp', 360, 0, 140],
    [359, 4, 'Sharp', 360, 139, 140],
    [360, 5, 'Anchored', null, 0, null],
    [1000, 5, 'Anchored', null, 640, null],
  ] as const)('maps %i XP to level %i', (xp, level, label, nextLevelXp, xpIntoLevel, xpForNextLevel) => {
    expect(levelForObjectiveXp(xp)).toEqual({level, label, nextLevelXp, xpIntoLevel, xpForNextLevel});
  });

  it('extracts sorted unique objective codes and aggregates XP per tagged card', () => {
    expect(objectiveCodesFromTags(['objective::0013', 'objective::0001', 'objective::0001', 'other'])).toEqual(['0001', '0013']);
    const events = [
      review('card-a', '2026-11-27T15:00:00.000Z', 4),
      review('card-a', '2026-11-27T15:01:00.000Z', 4),
      review('card-b', '2026-11-27T15:02:00.000Z', 3),
      review('card-b', '2026-11-27T15:03:00.000Z', 2),
    ];
    const levels = compute(events).gamification.objectiveLevels;
    expect(levels.map(level => level.code)).toEqual(['0001', '0002']);
    expect(levels[0]).toMatchObject({
      objectiveId: 'mtel56.obj.0001', title: 'Analyze learner data and policies.', xp: 65,
      level: 2, label: 'Building', nextLevelXp: 120, xpIntoLevel: 5, xpForNextLevel: 60,
    });
    expect(levels[1]).toMatchObject({
      objectiveId: 'mtel56.obj.0002', title: 'Apply knowledge of learner diversity.', xp: 25,
      level: 1, label: 'Warming up', nextLevelXp: 60, xpIntoLevel: 5, xpForNextLevel: 40,
    });
  });

  it('retains earned objective XP for retired cards via their card snapshot tags', () => {
    const events: FlashcardStatsEvent[] = [
      {
        kind: 'review', cardId: 'retired-card', serverNow: '2026-11-27T15:00:00.000Z',
        cardSnapshot: {tags: ['objective::0013', 'objective::0013']},
        request: {rating: 4, telemetry: {activeVisibleMs: 4000, appealed: false}},
      },
      {
        kind: 'review', cardId: 'card-a', serverNow: '2026-11-27T15:01:00.000Z',
        cardSnapshot: {tags: ['objective::0013']},
        request: {rating: 3, telemetry: {activeVisibleMs: 4000, appealed: false}},
      },
    ];
    const levels = compute(events).gamification.objectiveLevels;
    expect(levels.map(level => level.code)).toEqual(['0001', '0002', '0013']);
    expect(levels[0]).toMatchObject({xp: 15, level: 0, label: 'Unstarted'});
    expect(levels[1]).toMatchObject({xp: 0, level: 0});
    expect(levels[2]).toMatchObject({
      code: '0013', objectiveId: 'objective::0013', title: 'Objective 0013',
      xp: 20, level: 1, label: 'Warming up',
    });
  });
});

describe('flashcard streak and daily counters', () => {
  it('returns empty-history defaults without inventing progress', () => {
    const stats = compute([], '2026-11-27T17:00:00.000Z');
    expect(stats.serverNow).toBe('2026-11-27T17:00:00.000Z');
    expect(stats.gamification).toMatchObject({
      totalXp: 0, reviewedToday: 0, currentStreakDays: 0, longestStreakDays: 0, activeDays: 0,
    });
    expect(stats.gamification.objectiveLevels.map(level => level.code)).toEqual(['0001', '0002']);
    expect(stats.gamification.objectiveLevels.every(level => level.xp === 0 && level.level === 0)).toBe(true);
    expect(stats.schedulerData).toMatchObject({
      activeScheduler: 'FSRS-6', totalReviews: 0, uniqueCardsReviewed: 0, totalCatalogCards: 2,
      meanReviewsPerCard: 0, medianReviewsPerCard: 0, cardsWithMinReviews: 0, daysOfHistory: 0,
      activeReviewDays: 0, firstReviewAt: null, latestReviewAt: null,
      appealedReviews: 0, appealChangedReviews: 0, reviewsWithFullHistory: 0,
    });
    expect(stats.schedulerData.readiness).toMatchObject({ready: false, status: 'collecting'});
    expect(stats.schedulerData.readiness.checks).toHaveLength(5);
    expect(stats.schedulerData.readiness.checks.every(check => !check.met)).toBe(true);
  });

  it('uses Eastern Time across midnight and DST boundaries', () => {
    expect(dayEtFromIso('2026-11-26T04:59:00.000Z')).toBe('2026-11-25');
    expect(dayEtFromIso('2026-11-26T05:00:00.000Z')).toBe('2026-11-26');
    // US DST ends on 2026-11-01 and starts on 2026-03-08.
    expect(dayEtFromIso('2026-11-01T05:30:00.000Z')).toBe('2026-11-01');
    expect(dayEtFromIso('2026-11-01T06:30:00.000Z')).toBe('2026-11-01');
    expect(dayEtFromIso('2026-11-02T05:30:00.000Z')).toBe('2026-11-02');
    expect(dayEtFromIso('2026-03-08T07:30:00.000Z')).toBe('2026-03-08');
    expect(dayEtFromIso('2026-03-09T04:30:00.000Z')).toBe('2026-03-09');
    expect(() => dayEtFromIso('not-an-instant')).toThrow(RangeError);
  });

  it('splits review days at ET midnight rather than UTC midnight', () => {
    const events = [
      review('card-a', '2026-11-26T04:59:00.000Z'),
      review('card-a', '2026-11-26T05:00:00.000Z'),
    ];
    const stats = compute(events, '2026-11-26T12:00:00.000Z');
    expect(stats.gamification.activeDays).toBe(2);
    expect(stats.gamification.reviewedToday).toBe(1);
    expect(stats.gamification.currentStreakDays).toBe(2);
  });

  it('keeps DST days in one continuous streak', () => {
    const events = [
      review('card-a', '2026-11-01T05:30:00.000Z'),
      review('card-a', '2026-11-02T05:30:00.000Z'),
      review('card-a', '2026-03-08T07:30:00.000Z'),
      review('card-a', '2026-03-09T04:30:00.000Z'),
    ];
    const stats = compute(events, '2026-03-09T17:00:00.000Z');
    expect(stats.gamification.currentStreakDays).toBe(2);
    expect(stats.gamification.longestStreakDays).toBe(2);
  });

  it('carries a streak from yesterday, breaks after a missed day, and tracks the longest run', () => {
    const events = [
      review('card-a', '2026-11-20T15:00:00.000Z'),
      review('card-a', '2026-11-21T15:00:00.000Z'),
      review('card-a', '2026-11-22T15:00:00.000Z'),
      review('card-a', '2026-11-25T15:00:00.000Z'),
      review('card-a', '2026-11-26T15:00:00.000Z'),
    ];
    const active = compute(events, '2026-11-27T17:00:00.000Z');
    expect(active.gamification.currentStreakDays).toBe(2);
    expect(active.gamification.longestStreakDays).toBe(3);
    const broken = compute(events, '2026-11-28T17:00:00.000Z');
    expect(broken.gamification.currentStreakDays).toBe(0);
    expect(broken.gamification.longestStreakDays).toBe(3);
  });

  it('never lets future-dated events spoof the current streak', () => {
    const events = [
      review('card-a', '2026-11-26T15:00:00.000Z'),
      review('card-a', '2026-11-27T15:00:00.000Z'),
      review('card-a', '2026-11-28T15:00:00.000Z'),
      review('card-a', '2026-11-29T15:00:00.000Z'),
    ];
    const stats = compute(events, '2026-11-27T17:00:00.000Z');
    expect(stats.gamification.currentStreakDays).toBe(2);
    expect(stats.gamification.longestStreakDays).toBe(4);
    const futureOnly = compute([review('card-a', '2026-11-30T15:00:00.000Z')], '2026-11-27T17:00:00.000Z');
    expect(futureOnly.gamification.currentStreakDays).toBe(0);
  });
});

describe('scheduler benchmark readiness', () => {
  const events = [
    review('card-a', '2026-11-01T15:00:00.000Z'),
    review('card-a', '2026-11-02T15:00:00.000Z'),
    review('card-a', '2026-11-03T15:00:00.000Z'),
    review('card-b', '2026-11-01T16:00:00.000Z'),
    review('card-b', '2026-11-03T16:00:00.000Z', 3, {appealed: true, appealOutcome: 'changed'}),
    review('card-b', '2026-11-03T17:00:00.000Z', 4, {appealed: true, appealOutcome: 'upheld'}),
  ];
  const now = '2026-11-27T17:00:00.000Z';

  it('derives review, card-depth, span, appeal, and full-history metrics from review events only', () => {
    const stats = compute(events, now, {thresholds: {minReviewsPerCardForDepth: 3}});
    expect(stats.schedulerData).toMatchObject({
      activeScheduler: 'FSRS-6', totalReviews: 6, uniqueCardsReviewed: 2, totalCatalogCards: 2,
      meanReviewsPerCard: 3, medianReviewsPerCard: 3, cardsWithMinReviews: 2,
      daysOfHistory: 3, activeReviewDays: 3,
      appealedReviews: 2, appealChangedReviews: 1, reviewsWithFullHistory: 6,
      firstReviewAt: '2026-11-01T15:00:00.000Z', latestReviewAt: '2026-11-03T17:00:00.000Z',
    });
    expect(compute(events, now).schedulerData.cardsWithMinReviews).toBe(0);
  });

  it('ignores init and control events and requires recorded response time plus appeal flag', () => {
    const mixed: FlashcardStatsEvent[] = [
      {kind: 'init', cardId: 'card-a', serverNow: '2026-11-01T15:00:00.000Z', request: null},
      {kind: 'control', cardId: 'card-a', serverNow: '2026-11-01T15:00:00.000Z', request: {}},
      ...events,
    ];
    expect(compute(mixed, now).schedulerData.totalReviews).toBe(6);
    const legacy = compute([
      review('card-a', '2026-11-01T15:00:00.000Z', 3, {activeVisibleMs: undefined, appealed: undefined}),
    ], now);
    expect(legacy.schedulerData.reviewsWithFullHistory).toBe(0);
  });

  it('flips from collecting to ready exactly when every threshold is met', () => {
    const thresholds = {
      minTotalReviews: 6, minMeanReviewsPerCard: 3, minReviewsPerCardForDepth: 2,
      minCardsWithDepth: 2, minDaysOfHistory: 3, minActiveReviewDays: 3,
    };
    const ready = compute(events, now, {thresholds});
    expect(ready.schedulerData.readiness).toMatchObject({ready: true, status: 'ready'});
    expect(ready.schedulerData.readiness.checks.every(check => check.met)).toBe(true);
    expect(ready.schedulerData.readiness.message).toContain('RWKV-style vs FSRS-6');

    const collecting = compute(events, now, {thresholds: {...thresholds, minTotalReviews: 7}});
    expect(collecting.schedulerData.readiness).toMatchObject({ready: false, status: 'collecting'});
    expect(collecting.schedulerData.readiness.checks.find(check => check.key === 'totalReviews')).toMatchObject({current: 6, target: 7, met: false});
    expect(collecting.schedulerData.readiness.message).toContain('1 more review');
  });

  it('rejects an invalid injected clock', () => {
    expect(() => compute([], 'not-an-instant')).toThrow(RangeError);
  });
});
