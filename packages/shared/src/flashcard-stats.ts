/**
 * Pure recall-practice counters derived only from append-only native flashcard
 * review history. XP, streaks, objective levels, and scheduler readiness are
 * motivation/planning signals, never MTEL scores, pass predictions, or formal
 * learning evidence. FSRS-6 remains the sole live scheduler.
 */
import type { NativeRating } from './native-fsrs.js';

export const FLASHCARD_XP_BY_RATING: Record<NativeRating, number> = {1: 5, 2: 10, 3: 15, 4: 20};

export type ObjectiveLevelTier = {level: number; label: string; minXp: number};
export const OBJECTIVE_LEVEL_TIERS: readonly ObjectiveLevelTier[] = [
  {level: 0, label: 'Unstarted', minXp: 0},
  {level: 1, label: 'Warming up', minXp: 20},
  {level: 2, label: 'Building', minXp: 60},
  {level: 3, label: 'Steady', minXp: 120},
  {level: 4, label: 'Sharp', minXp: 220},
  {level: 5, label: 'Anchored', minXp: 360},
];

export type SchedulerReadinessThresholds = {
  minTotalReviews: number;
  minMeanReviewsPerCard: number;
  minReviewsPerCardForDepth: number;
  minCardsWithDepth: number;
  minDaysOfHistory: number;
  minActiveReviewDays: number;
};

export const SCHEDULER_READINESS_THRESHOLDS: SchedulerReadinessThresholds = {
  minTotalReviews: 400,
  minMeanReviewsPerCard: 5,
  minReviewsPerCardForDepth: 4,
  minCardsWithDepth: 25,
  minDaysOfHistory: 30,
  minActiveReviewDays: 14,
};

export type ObjectiveLevelState = {
  level: number;
  label: string;
  nextLevelXp: number | null;
  xpIntoLevel: number;
  xpForNextLevel: number | null;
};

export type ObjectiveLevelProgress = ObjectiveLevelState & {
  code: string;
  objectiveId: string;
  title: string;
  xp: number;
};

export type SchedulerReadinessCheckKey =
  | 'totalReviews' | 'meanReviewsPerCard' | 'cardsWithDepth' | 'daysOfHistory' | 'activeReviewDays';

export type SchedulerReadinessCheck = {
  key: SchedulerReadinessCheckKey;
  label: string;
  current: number;
  target: number;
  met: boolean;
};

export type SchedulerReadiness = {
  ready: boolean;
  status: 'collecting' | 'ready';
  message: string;
  checks: SchedulerReadinessCheck[];
};

export type FlashcardStatsCard = {id: string; tags: readonly string[]};
export type FlashcardStatsObjective = {id: string; text: string};

/**
 * Structural subset of the persisted native event. Keeping this local avoids a
 * shared -> server dependency while still accepting NativeEvent[] directly.
 */
export type FlashcardStatsEvent = {
  kind: string;
  cardId?: string | null;
  serverNow?: string | null;
  cardSnapshot?: {tags?: readonly string[]} | null;
  request?: {
    rating?: number | null;
    /** Control events carry an action and are ignored by the review counters. */
    action?: string;
    telemetry?: {
      activeVisibleMs?: number | null;
      appealed?: boolean | null;
      appealOutcome?: 'upheld' | 'changed' | null;
    } | null;
  } | null;
};

export type FlashcardStatsInput = {
  events: readonly FlashcardStatsEvent[];
  cards: readonly FlashcardStatsCard[];
  objectives: readonly FlashcardStatsObjective[];
  nowIso: string;
  thresholds?: Partial<SchedulerReadinessThresholds>;
};

export type FlashcardStatsResponse = {
  serverNow: string;
  gamification: {
    totalXp: number;
    reviewedToday: number;
    currentStreakDays: number;
    longestStreakDays: number;
    activeDays: number;
    objectiveLevels: ObjectiveLevelProgress[];
  };
  schedulerData: {
    activeScheduler: 'FSRS-6';
    totalReviews: number;
    uniqueCardsReviewed: number;
    totalCatalogCards: number;
    meanReviewsPerCard: number;
    medianReviewsPerCard: number;
    cardsWithMinReviews: number;
    daysOfHistory: number;
    activeReviewDays: number;
    firstReviewAt: string | null;
    latestReviewAt: string | null;
    appealedReviews: number;
    appealChangedReviews: number;
    reviewsWithFullHistory: number;
    readiness: SchedulerReadiness;
  };
};

export const FLASHCARD_STATS_NOTE = 'Recall-practice motivation counters, not MTEL scores or learning evidence.';

const DAY_MS = 86_400_000;
const ET_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const round1 = (value: number) => Math.round(value * 10) / 10;

function instantMs(iso: string | null | undefined): number | null {
  if (typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function requiredInstant(iso: string): number {
  const ms = instantMs(iso);
  if (ms === null) throw new RangeError('A valid ISO instant is required.');
  return ms;
}

/** Calendar identity is always Eastern Time, regardless of the host zone. */
export function dayEtFromIso(iso: string): string {
  const parts = ET_FORMATTER.formatToParts(requiredInstant(iso));
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function dayIndex(day: string): number {
  return Math.round(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS);
}

function dayGap(from: string, to: string): number {
  return dayIndex(to) - dayIndex(from);
}

export function xpForRating(rating: NativeRating): number {
  return FLASHCARD_XP_BY_RATING[rating];
}

export function objectiveCodesFromTags(tags: readonly string[]): string[] {
  const codes = new Set<string>();
  for (const tag of tags) {
    const match = /^objective::(\d{4})$/u.exec(tag);
    if (match) codes.add(match[1]);
  }
  return [...codes].sort(compare);
}

function objectiveCode(objectiveId: string): string | null {
  const match = /\.(\d{4})$/u.exec(objectiveId);
  return match ? match[1] : null;
}

export function levelForObjectiveXp(xp: number): ObjectiveLevelState {
  const safeXp = Number.isFinite(xp) ? Math.max(0, xp) : 0;
  let index = 0;
  for (let candidate = 1; candidate < OBJECTIVE_LEVEL_TIERS.length; candidate += 1) {
    if (safeXp >= OBJECTIVE_LEVEL_TIERS[candidate].minXp) index = candidate;
  }
  const tier = OBJECTIVE_LEVEL_TIERS[index], next = OBJECTIVE_LEVEL_TIERS[index + 1];
  return {
    level: tier.level,
    label: tier.label,
    nextLevelXp: next ? next.minXp : null,
    xpIntoLevel: safeXp - tier.minXp,
    xpForNextLevel: next ? next.minXp - tier.minXp : null,
  };
}

function streakDays(days: readonly string[], today: string): {current: number; longest: number} {
  if (days.length === 0) return {current: 0, longest: 0};
  let longest = 1, run = 1;
  for (let index = 1; index < days.length; index += 1) {
    run = dayGap(days[index - 1], days[index]) === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
  }
  // A streak stays active when the latest review was today or yesterday (ET).
  // Future-dated events are excluded here so they cannot spoof an active streak.
  const elapsed = days.filter(day => dayGap(day, today) >= 0);
  if (elapsed.length === 0) return {current: 0, longest};
  if (dayGap(elapsed[elapsed.length - 1], today) > 1) return {current: 0, longest};
  let current = 1;
  for (let index = elapsed.length - 1; index > 0; index -= 1) {
    if (dayGap(elapsed[index - 1], elapsed[index]) !== 1) break;
    current += 1;
  }
  return {current, longest};
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((left, right) => left - right), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function plural(value: number, singular: string, pluralForm = `${singular}s`): string {
  return `${value} ${value === 1 ? singular : pluralForm}`;
}

function readinessMessage(checks: readonly SchedulerReadinessCheck[], minReviewsPerCardForDepth: number): string {
  const unmet = checks.filter(check => !check.met);
  if (unmet.length === 0) {
    return 'Enough review history for a fair offline RWKV-style vs FSRS-6 benchmark comparison. FSRS-6 remains the active scheduler; this is a data-readiness check, not a score or exam prediction.';
  }
  const remaining = unmet.map(check => {
    if (check.key === 'meanReviewsPerCard') return `${round1(check.target - check.current).toFixed(1)} more reviews per reviewed card`;
    if (check.key === 'cardsWithDepth') return `${plural(Math.ceil(check.target - check.current), 'more card')} with at least ${plural(minReviewsPerCardForDepth, 'review')}`;
    if (check.key === 'daysOfHistory') return `${plural(Math.ceil(check.target - check.current), 'more day')} of history`;
    if (check.key === 'activeReviewDays') return `${plural(Math.ceil(check.target - check.current), 'more active study day')}`;
    return `${plural(Math.ceil(check.target - check.current), 'more review')}`;
  });
  return `Collecting benchmark data: ${remaining.join(', ')}. FSRS-6 remains the active scheduler.`;
}

export function computeFlashcardStats(input: FlashcardStatsInput): FlashcardStatsResponse {
  const nowMs = requiredInstant(input.nowIso);
  const serverNow = new Date(nowMs).toISOString(), today = dayEtFromIso(input.nowIso);
  const thresholds: SchedulerReadinessThresholds = {...SCHEDULER_READINESS_THRESHOLDS, ...input.thresholds};

  const cardCodes = new Map<string, string[]>();
  for (const card of input.cards) cardCodes.set(card.id, objectiveCodesFromTags(card.tags));
  const objectiveTitles = new Map<string, string>();
  for (const objective of input.objectives) {
    const code = objectiveCode(objective.id);
    if (code) objectiveTitles.set(code, objective.text);
  }

  const reviewsPerCard = new Map<string, number>();
  const objectiveXp = new Map<string, number>();
  const reviewDays = new Set<string>();
  let totalXp = 0, reviewedToday = 0, totalReviews = 0;
  let appealedReviews = 0, appealChangedReviews = 0, reviewsWithFullHistory = 0;
  let firstMs: number | null = null, latestMs: number | null = null;

  for (const event of input.events) {
    if (event.kind !== 'review') continue;
    totalReviews += 1;
    const cardId = typeof event.cardId === 'string' ? event.cardId : '';
    const rating = event.request?.rating;
    if (cardId) reviewsPerCard.set(cardId, (reviewsPerCard.get(cardId) ?? 0) + 1);
    const ms = instantMs(event.serverNow);
    if (ms !== null) {
      if (firstMs === null || ms < firstMs) firstMs = ms;
      if (latestMs === null || ms > latestMs) latestMs = ms;
      const day = dayEtFromIso(new Date(ms).toISOString());
      reviewDays.add(day);
      if (day === today) reviewedToday += 1;
    }
    if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) continue;
    const xp = xpForRating(rating);
    totalXp += xp;
    const codes = cardCodes.get(cardId) ?? objectiveCodesFromTags(event.cardSnapshot?.tags ?? []);
    for (const code of codes) objectiveXp.set(code, (objectiveXp.get(code) ?? 0) + xp);
    const telemetry = event.request?.telemetry;
    if (telemetry?.appealed === true) {
      appealedReviews += 1;
      if (telemetry.appealOutcome === 'changed') appealChangedReviews += 1;
    }
    const hasResponseTime = typeof telemetry?.activeVisibleMs === 'number' && Number.isFinite(telemetry.activeVisibleMs) && telemetry.activeVisibleMs >= 0;
    if (cardId && ms !== null && hasResponseTime && typeof telemetry?.appealed === 'boolean') reviewsWithFullHistory += 1;
  }

  const days = [...reviewDays].sort(compare);
  const streak = streakDays(days, today);
  const counts = [...reviewsPerCard.values()];
  const uniqueCardsReviewed = counts.length;
  const meanReviewsPerCard = uniqueCardsReviewed === 0 ? 0 : round1(totalReviews / uniqueCardsReviewed);
  const cardsWithMinReviews = counts.filter(count => count >= thresholds.minReviewsPerCardForDepth).length;
  const daysOfHistory = days.length === 0 ? 0 : dayGap(days[0], days[days.length - 1]) + 1;
  const activeReviewDays = days.length;

  const codes = new Set([...objectiveTitles.keys(), ...objectiveXp.keys()]);
  const objectiveLevels: ObjectiveLevelProgress[] = [...codes].sort(compare).map(code => {
    const xp = objectiveXp.get(code) ?? 0;
    return {
      code,
      objectiveId: input.objectives.find(objective => objectiveCode(objective.id) === code)?.id ?? `objective::${code}`,
      title: objectiveTitles.get(code) ?? `Objective ${code}`,
      xp,
      ...levelForObjectiveXp(xp),
    };
  });

  const checks: SchedulerReadinessCheck[] = [
    {key: 'totalReviews', label: 'Total reviews', current: totalReviews, target: thresholds.minTotalReviews, met: totalReviews >= thresholds.minTotalReviews},
    {key: 'meanReviewsPerCard', label: 'Mean reviews per reviewed card', current: meanReviewsPerCard, target: thresholds.minMeanReviewsPerCard, met: meanReviewsPerCard >= thresholds.minMeanReviewsPerCard},
    {key: 'cardsWithDepth', label: `Cards with at least ${thresholds.minReviewsPerCardForDepth} reviews`, current: cardsWithMinReviews, target: thresholds.minCardsWithDepth, met: cardsWithMinReviews >= thresholds.minCardsWithDepth},
    {key: 'daysOfHistory', label: 'Calendar days of history', current: daysOfHistory, target: thresholds.minDaysOfHistory, met: daysOfHistory >= thresholds.minDaysOfHistory},
    {key: 'activeReviewDays', label: 'Active study days', current: activeReviewDays, target: thresholds.minActiveReviewDays, met: activeReviewDays >= thresholds.minActiveReviewDays},
  ];
  const ready = checks.every(check => check.met);

  return {
    serverNow,
    gamification: {
      totalXp,
      reviewedToday,
      currentStreakDays: streak.current,
      longestStreakDays: streak.longest,
      activeDays: activeReviewDays,
      objectiveLevels,
    },
    schedulerData: {
      activeScheduler: 'FSRS-6',
      totalReviews,
      uniqueCardsReviewed,
      totalCatalogCards: input.cards.length,
      meanReviewsPerCard,
      medianReviewsPerCard: round1(median(counts)),
      cardsWithMinReviews,
      daysOfHistory,
      activeReviewDays,
      firstReviewAt: firstMs === null ? null : new Date(firstMs).toISOString(),
      latestReviewAt: latestMs === null ? null : new Date(latestMs).toISOString(),
      appealedReviews,
      appealChangedReviews,
      reviewsWithFullHistory,
      readiness: {
        ready,
        status: ready ? 'ready' : 'collecting',
        message: readinessMessage(checks, thresholds.minReviewsPerCardForDepth),
        checks,
      },
    },
  };
}
