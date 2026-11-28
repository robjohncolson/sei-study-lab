import { useCallback, useEffect, useRef, useState } from 'react';
import type { NativeControlInput, NativeQueue, NativeQueueItem, NativeReceipt, NativeReviewTelemetry } from '../../../packages/shared/src/native-fsrs';
import {
  exactRecallMatch,
  FLASHCARD_AI_PRIVACY_NOTICE,
  FLASHCARD_APPEAL_MAX_HISTORY_MESSAGES,
  FLASHCARD_APPEAL_MAX_MESSAGE_CHARS,
  FLASHCARD_APPEAL_MAX_REASON_CHARS,
  FLASHCARD_APPEAL_MAX_REPLY_CHARS,
  FLASHCARD_APPEAL_PRIVACY_NOTICE,
  formatElapsed,
  isBlankRecall,
  ratingFromCloseness,
  type Closeness,
  type FlashcardAppealResult,
  type FlashcardAppealTurn,
} from '../../../packages/shared/src/flashcard-grade';
import {
  levelForObjectiveXp,
  SCHEDULER_READINESS_THRESHOLDS,
  xpForRating,
  type FlashcardStatsResponse,
  type ObjectiveLevelProgress,
} from '../../../packages/shared/src/flashcard-stats';
import { api, download } from './api';
import { PageHeading } from './App';
import { useDraftNavigation } from './DraftNavigation';
import { flashcardTime } from './flashcard-time';
import type { Catalog } from './types';
import {
  archiveFlashcardDraft,
  draftMatchesCard,
  FLASHCARD_DRAFT_KEY,
  FlashcardDraftStorage,
  freshFlashcardDraft,
  type FlashcardCheck,
  type FlashcardDraft,
  type FlashcardDraftAppeal,
  type FlashcardDraftFile,
  type PendingFlashcardWrite,
} from './native-flashcard-draft';

const ratingNames = ['Again', 'Hard', 'Good', 'Easy'] as const;
const emptyFile: FlashcardDraftFile = { schemaVersion: 1, active: null, recovery: [] };
const consentKey = 'sei.flashcard-ai-consent.v1';

type GradeStatus = {
  available: boolean;
  reason?: string;
  model: string;
  privacyNotice: string;
  remainingFlashcardRequestsToday: number;
};
type GradePreview = {
  available: boolean;
  model: string;
  sentData: { front: string; back: string; response: string };
  previewSha256: string;
  privacyNotice: string;
};
type GradeResult = { closeness: Closeness; source: 'ai' | 'exact'; explanation: string; model?: string | null };
type PreviewState = { key: string; value?: GradePreview; error?: string };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The request could not be completed.';
}
function conflict(error: unknown): boolean {
  return error instanceof Error && 'status' in error && error.status === 409;
}
function previewKey(draft: FlashcardDraft): string {
  return JSON.stringify([draft.id, draft.cardFingerprint, draft.response]);
}
/** Session-only motivation counters. Never used as evidence, schedule state, or a score. */
type SessionLevelUp = { code: string; label: string; level: number };
type SessionStats = {
  cardsDone: number;
  accurateCount: number;
  sessionXp: number;
  levelUps: SessionLevelUp[];
  summaryOpen: boolean;
};
const sessionStatsKey = 'sei.flashcard-session-stats.v1';
function emptySessionStats(): SessionStats {
  return { cardsDone: 0, accurateCount: 0, sessionXp: 0, levelUps: [], summaryOpen: false };
}
function readSessionStats(): SessionStats {
  try {
    const raw = sessionStorage.getItem(sessionStatsKey);
    if (!raw) return emptySessionStats();
    const value = JSON.parse(raw) as Partial<SessionStats> | null;
    if (!value || typeof value !== 'object') return emptySessionStats();
    const count = (input: unknown, max: number) =>
      typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= max ? input : 0;
    const levelUps = Array.isArray(value.levelUps)
      ? value.levelUps
          .filter(
            (entry): entry is SessionLevelUp =>
              !!entry &&
              typeof entry.code === 'string' &&
              /^\d{4}$/u.test(entry.code) &&
              typeof entry.label === 'string' &&
              entry.label.length <= 60 &&
              typeof entry.level === 'number' &&
              Number.isInteger(entry.level) &&
              entry.level >= 0 &&
              entry.level <= 5,
          )
          .slice(0, 50)
      : [];
    const cardsDone = count(value.cardsDone, 1_000_000);
    return {
      cardsDone,
      accurateCount: Math.min(cardsDone, count(value.accurateCount, 1_000_000)),
      sessionXp: count(value.sessionXp, 1_000_000_000),
      levelUps,
      summaryOpen: value.summaryOpen === true,
    };
  } catch {
    return emptySessionStats();
  }
}
function writeSessionStats(value: SessionStats): void {
  try {
    sessionStorage.setItem(sessionStatsKey, JSON.stringify(value));
  } catch {
    /* Session stats are a display nicety; losing them changes nothing saved in review history. */
  }
}
function objectiveLevelMap(stats: FlashcardStatsResponse | null): Map<string, number> {
  const levels = new Map<string, number>();
  for (const objective of stats?.gamification.objectiveLevels ?? []) levels.set(objective.code, objective.level);
  return levels;
}
function detectLevelUps(before: ReadonlyMap<string, number>, after: FlashcardStatsResponse | null): SessionLevelUp[] {
  if (!after || before.size === 0) return [];
  const raised: SessionLevelUp[] = [];
  for (const objective of after.gamification.objectiveLevels) {
    const prior = before.get(objective.code);
    if (prior !== undefined && objective.level > prior) {
      raised.push({ code: objective.code, label: objective.label, level: objective.level });
    }
  }
  return raised;
}
function mergeLevelUps(existing: readonly SessionLevelUp[], raised: readonly SessionLevelUp[]): SessionLevelUp[] {
  const merged = new Map(existing.map(entry => [entry.code, entry]));
  for (const entry of raised) {
    const prior = merged.get(entry.code);
    if (!prior || entry.level > prior.level) merged.set(entry.code, entry);
  }
  return [...merged.values()].sort((left, right) => left.code.localeCompare(right.code)).slice(0, 50);
}
function objectiveLevelPercent(objective: FlashcardStatsResponse['gamification']['objectiveLevels'][number]): number {
  if (!objective.xpForNextLevel || objective.xpForNextLevel <= 0) return 100;
  return Math.max(0, Math.min(100, Math.round((objective.xpIntoLevel / objective.xpForNextLevel) * 100)));
}
function shortObjectiveTitle(title: string, code: string): string {
  const text = title.trim();
  if (!text || text === `Objective ${code}`) return `Objective ${code}`;
  return text.length > 76 ? `${text.slice(0, 75)}…` : text;
}
/**
 * The stats response already includes catalog objectives, but the prop keeps the
 * panel complete if a hosted catalog is ahead of the stats endpoint's snapshot.
 */
function withObjectiveFallbacks(
  levels: readonly ObjectiveLevelProgress[],
  objectives: Catalog['objectives'],
): ObjectiveLevelProgress[] {
  const byCode = new Map(levels.map(level => [level.code, level]));
  for (const objective of objectives) {
    const match = /^objective::(\d{4})$/u.exec(objective.id);
    if (!match || byCode.has(match[1])) continue;
    byCode.set(match[1], {
      code: match[1],
      objectiveId: objective.id,
      title: objective.text,
      xp: 0,
      ...levelForObjectiveXp(0),
    });
  }
  return [...byCode.values()].sort((left, right) => left.code.localeCompare(right.code));
}
const appealStarterChips = ['Why wasn\u2019t this marked correct?', 'My wording captures the same rule'] as const;
const appealMaxUserTurns = Math.floor(FLASHCARD_APPEAL_MAX_HISTORY_MESSAGES / 2);
function userAppealTurns(turns: readonly FlashcardAppealTurn[]): number {
  return turns.filter(turn => turn.role === 'user').length;
}
function appealChanged(appeal: FlashcardDraftAppeal): boolean {
  return appeal.finalSuggestedRating !== appeal.originalSuggestedRating || appeal.finalCloseness !== appeal.originalCloseness;
}
function appealRulingLabel(appeal: FlashcardDraftAppeal): string {
  return appeal.decision === 'change'
    ? `Updated to ${ratingNames[appeal.finalSuggestedRating - 1]} (from ${ratingNames[appeal.originalSuggestedRating - 1]})`
    : 'Upheld';
}
function appealBadgeLabel(appeal: FlashcardDraftAppeal): string {
  return appeal.decision === 'change'
    ? `Appealed \u00b7 Updated to ${ratingNames[appeal.finalSuggestedRating - 1]}`
    : 'Appealed \u00b7 Upheld';
}
/** The AI reply is display/chat text; keep the same bounds the draft decoder enforces. */
function validAppealResult(value: FlashcardAppealResult): boolean {
  if (typeof value.reply !== 'string' || value.reply.trim().length === 0 || value.reply.length > FLASHCARD_APPEAL_MAX_REPLY_CHARS) return false;
  if (/\p{Cc}/u.test(value.reply.replace(/\n/gu, ''))) return false;
  if (typeof value.reason !== 'string' || value.reason.trim().length === 0 || value.reason.length > FLASHCARD_APPEAL_MAX_REASON_CHARS) return false;
  if (/\p{Cc}/u.test(value.reason)) return false;
  if (value.decision !== 'uphold' && value.decision !== 'change') return false;
  if (value.closeness !== 'correct' && value.closeness !== 'close' && value.closeness !== 'incorrect') return false;
  return typeof value.model === 'string';
}
function wallElapsedMs(draft: FlashcardDraft, nowMs = Date.now()): number {
  const endMs = draft.revealedAt ? Date.parse(draft.revealedAt) : nowMs;
  return Math.max(0, endMs - Date.parse(draft.startedAt));
}
function effectiveElapsedMs(draft: FlashcardDraft, nowMs = Date.now()): number {
  if (draft.activeVisibleMs === undefined) return wallElapsedMs(draft, nowMs);
  if (draft.revealedAt || !draft.lastVisibleAt) return Math.max(0, draft.activeVisibleMs);
  return Math.max(0, draft.activeVisibleMs + Math.max(0, nowMs - Date.parse(draft.lastVisibleAt)));
}
function checkedDraft(
  draft: FlashcardDraft,
  closeness: Closeness | 'empty',
  source: 'ai' | 'exact' | 'empty' | 'dont_know',
  explanation: string | null,
  model: string | null = null,
): FlashcardCheck {
  return {
    closeness,
    source,
    explanation,
    ...(model ? { model } : {}),
    suggestedRating: ratingFromCloseness({
      closeness,
      elapsedMs: wallElapsedMs(draft),
      activeVisibleMs: draft.activeVisibleMs,
      back: draft.card.back,
      response: draft.response,
      assistance: draft.assistance,
      hintCount: draft.hintCount,
    }).rating,
  };
}
function verdict(check: Exclude<FlashcardCheck, { fallback: true }>): string {
  if (check.source === 'dont_know') return "You chose I don't know";
  if (check.closeness === 'empty') return 'No recall entered';
  if (check.source === 'exact') return 'Correct (exact match)';
  return `${check.closeness === 'correct' ? 'Correct' : check.closeness === 'close' ? 'Close' : 'Not yet'} — unofficial AI check`;
}
function ratingReason(draft: FlashcardDraft, check: Exclude<FlashcardCheck, { fallback: true }>): string {
  const mapped = ratingFromCloseness({
    closeness: check.closeness,
    elapsedMs: wallElapsedMs(draft),
    activeVisibleMs: draft.activeVisibleMs,
    back: draft.card.back,
    response: draft.response,
    assistance: draft.assistance,
    hintCount: draft.hintCount,
  });
  if (mapped.capped) return 'Help or hints used, capped at Hard.';
  if (check.closeness === 'empty') return 'No recall to schedule yet; revisit with Again.';
  if (check.closeness === 'incorrect') return 'Recall did not match the target; revisit with Again.';
  if (check.closeness === 'close') return 'Close to the target; revisit with Hard.';
  return mapped.speed === 'fast'
    ? 'Correct and fast.'
    : mapped.speed === 'slow'
      ? 'Correct but slower than expected.'
      : 'Correct at a typical pace.';
}
function fallbackGradeSource(reason: string): NonNullable<NativeReviewTelemetry['gradeSource']> {
  if (reason === 'AI checking is off; choose a rating.') return 'manual_ai_off';
  if (/timed out/i.test(reason)) return 'manual_timeout';
  return 'manual_error';
}
function buildReviewTelemetry(
  draft: FlashcardDraft,
  rating: 1 | 2 | 3 | 4,
  aiStatus: GradeStatus | null,
): NativeReviewTelemetry {
  const check = draft.check;
  const appeal = draft.appeal;
  const appealed = Boolean(appeal && appeal.turns.length > 0);
  const original = appealed && appeal ? appeal : null;
  let gradeSource: NonNullable<NativeReviewTelemetry['gradeSource']> = 'manual_recovered';
  let aiModel: string | null = null;
  let aiCloseness: 'correct' | 'close' | 'incorrect' | null = null;
  let aiExplanation: string | null = null;
  let suggestedRating: 1 | 2 | 3 | 4 | null = null;

  if (check) {
    if ('fallback' in check) {
      gradeSource = fallbackGradeSource(check.reason);
    } else {
      suggestedRating = check.suggestedRating;
      if (check.source === 'ai') {
        gradeSource = 'ai';
        const rawModel = check.model ?? (aiStatus?.model || null);
        aiModel = rawModel ? rawModel.slice(0, 100) : null;
        // Keep the original AI verdict even after an appeal changes the saved rating.
        aiCloseness = original ? original.originalCloseness : check.closeness === 'empty' ? null : check.closeness;
        aiExplanation = original ? original.originalExplanation : check.explanation ? check.explanation.slice(0, 300) : null;
        suggestedRating = original ? original.originalSuggestedRating : check.suggestedRating;
      } else if (check.source === 'exact') {
        gradeSource = 'exact';
      } else if (check.source === 'empty') {
        gradeSource = 'blank';
      } else if (check.source === 'dont_know') {
        gradeSource = 'dont_know';
      }
    }
  }

  const finalSuggestedRating = original ? original.finalSuggestedRating : suggestedRating;
  return {
    firstKeystrokeAt: draft.firstKeystrokeAt ?? null,
    activeVisibleMs: Math.min(86_400_000, Math.max(0, Math.round(draft.activeVisibleMs ?? wallElapsedMs(draft)))),
    ...(draft.tabHiddenCount !== undefined
      ? { tabHiddenCount: Math.min(10_000, Math.max(0, Math.round(draft.tabHiddenCount))) }
      : {}),
    gradeSource,
    aiModel,
    aiCloseness,
    aiExplanation,
    suggestedRating,
    ratingOverridden: finalSuggestedRating !== null && rating !== finalSuggestedRating,
    appealed,
    ...(original
      ? {
          appealOutcome: appealChanged(original) ? ('changed' as const) : ('upheld' as const),
          appealReason: original.reason,
          appealFinalCloseness: original.finalCloseness,
          appealFinalRating: original.finalSuggestedRating,
          appealTurns: userAppealTurns(original.turns),
        }
      : {}),
  };
}
async function timedCheck<T>(request: (waiting: () => boolean) => Promise<T>): Promise<T> {
  let waiting = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request(() => waiting),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          waiting = false;
          reject(new Error('The AI check timed out. Choose a rating yourself.'));
        }, 55_000);
      }),
    ]);
  } finally {
    waiting = false;
    clearTimeout(timer);
  }
}

const ratingTones = ['again', 'hard', 'good', 'easy'] as const;
const autoAdvanceKey = 'sei.flashcard-auto-advance.v1';
const momentumKey = 'sei.flashcard-session-momentum.v1';
const autoAdvanceDelayMs = 900;
const shortcutCooldownMs = 350;
const momentumPipCount = 10;

type SendResult = { receipt: NativeReceipt; queue: NativeQueue };
type BatchProgress = { total: number; done: number; stopping: boolean };
type BatchSummary = { kept: number; total: number; receipts: string[] };
type Phase = 'recall' | 'revealed' | 'pending' | 'held';

/** Session-only UI preferences. Never used as evidence or schedule state. */
function readSessionFlag(key: string): boolean {
  try {
    return sessionStorage.getItem(key) === 'true';
  } catch {
    return false;
  }
}
/** Session momentum counts confirmed review receipts in this tab only. It is not mastery or a pass prediction. */
function readMomentum(): number {
  try {
    const value = Number(sessionStorage.getItem(momentumKey));
    return Number.isInteger(value) && value > 0 ? Math.min(value, 100_000) : 0;
  } catch {
    return 0;
  }
}
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}
function isControlTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    !!target.closest('button, a[href], summary, label, [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"]')
  );
}
function verdictTone(check: FlashcardCheck | undefined, checking: boolean): string {
  if (checking) return 'checking';
  if (!check || 'fallback' in check) return 'manual';
  if (check.source === 'dont_know' || check.closeness === 'empty') return 'empty';
  return check.closeness;
}

function ShortcutLegend({ start = false }: { start?: boolean }) {
  return (
    <p className="fc-legend">
      <span className="fc-legend-title">Keys</span>
      {start ? (
        <span>
          <kbd>Space</kbd> start next card
        </span>
      ) : (
        <>
          <span>
            <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd> check
          </span>
          <span>
            <kbd>Enter</kbd> continue
          </span>
          <span>
            <kbd>1</kbd>–<kbd>4</kbd> rate
          </span>
          <span>
            <kbd>Space</kbd> next card
          </span>
        </>
      )}
    </p>
  );
}

export function Flashcards({ objectives = [] }: { objectives?: Catalog['objectives'] }) {
  const navigation = useDraftNavigation();
  const [queue, setQueue] = useState<NativeQueue | null>(null);
  const [file, setFile] = useState<FlashcardDraftFile>(emptyFile);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('Loading the local deck…');
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<NativeReceipt | null>(null);
  const [rawRecovery, setRawRecovery] = useState<string | null>(null);
  const [queueError, setQueueError] = useState('');
  const [aiStatus, setAiStatus] = useState<GradeStatus | null>(null);
  const [aiConsent, setAiConsent] = useState(() => {
    try {
      return sessionStorage.getItem(consentKey) === 'true';
    } catch {
      return false;
    }
  });
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [changeRating, setChangeRating] = useState(false);
  const [tick, setTick] = useState(Date.now());
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [autoAdvance, setAutoAdvance] = useState(() => readSessionFlag(autoAdvanceKey));
  const [momentum, setMomentum] = useState(readMomentum);
  const [lastDue, setLastDue] = useState<number | null>(null);
  const [batch, setBatch] = useState<BatchProgress | null>(null);
  const [batchSummary, setBatchSummary] = useState<BatchSummary | null>(null);
  const [appealingId, setAppealingId] = useState<string | null>(null);
  const [appealOpen, setAppealOpen] = useState(false);
  const [appealInput, setAppealInput] = useState('');
  const [appealError, setAppealError] = useState('');
  const [stats, setStats] = useState<FlashcardStatsResponse | null>(null);
  const [sessionStats, setSessionStats] = useState<SessionStats>(readSessionStats);
  const [receiptXp, setReceiptXp] = useState<number | null>(null);
  const [receiptLevelUps, setReceiptLevelUps] = useState<SessionLevelUp[]>([]);

  const statsRef = useRef<FlashcardStatsResponse | null>(null);

  const store = useRef<FlashcardDraftStorage | null>(null);
  const latest = useRef(file);
  const unsaved = useRef(false);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const initialization = useRef<Promise<unknown> | null>(null);
  const answerHeading = useRef<HTMLHeadingElement>(null);
  const frontHeading = useRef<HTMLHeadingElement>(null);
  const queueHeading = useRef<HTMLHeadingElement>(null);
  const recallInput = useRef<HTMLTextAreaElement>(null);
  const initialFocusDone = useRef(false);
  const autoAdvanceRef = useRef(autoAdvance);
  const momentumRef = useRef(momentum);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shortcutCooldown = useRef(0);
  const batchStop = useRef(false);

  const save = useCallback((next: FlashcardDraftFile): boolean => {
    latest.current = next;
    setFile(next);
    unsaved.current = true;
    try {
      if (!store.current) throw new Error('Browser draft storage is unavailable.');
      store.current.write(next);
      unsaved.current = false;
      return true;
    } catch (cause) {
      setError(`${errorMessage(cause)} Your work remains in this editor. No new request was sent.`);
      return false;
    }
  }, []);

  const updateSessionStats = useCallback((update: (value: SessionStats) => SessionStats) => {
    setSessionStats(value => {
      const next = update(value);
      writeSessionStats(next);
      return next;
    });
  }, []);

  const loadStats = useCallback(async (): Promise<FlashcardStatsResponse | null> => {
    // Motivation and benchmark-readiness data are optional display state. A stats
    // failure must never block the due queue or raise an alert during initialization recovery.
    try {
      const value = await api<FlashcardStatsResponse>('/native-flashcards/stats');
      if (
        !value ||
        typeof value.gamification?.totalXp !== 'number' ||
        !Array.isArray(value.gamification.objectiveLevels) ||
        !value.schedulerData ||
        !Array.isArray(value.schedulerData.readiness?.checks)
      ) {
        return null;
      }
      statsRef.current = value;
      if (mounted.current) setStats(value);
      return value;
    } catch {
      return null;
    }
  }, []);

  const refresh = useCallback(async (): Promise<NativeQueue> => {
    // Entering this workspace deliberately enrolls new cards through the protected
    // command. Share the request across concurrent refreshes; a failed/lost
    // response leaves it retryable, while successful refreshes only read.
    if (!initialization.current) {
      initialization.current = api('/native-flashcards/initialize', 'POST').catch(cause => {
        initialization.current = null;
        throw cause;
      });
    }
    await initialization.current;
    const [result] = await Promise.all([api<NativeQueue>('/native-flashcards'), loadStats()]);
    if (mounted.current) {
      setQueue(result);
      setLastDue(result.summary?.due ?? result.queue.length);
      setQueueError('');
    }
    return result;
  }, [loadStats]);

  useEffect(() => {
    mounted.current = true;
    try {
      store.current = new FlashcardDraftStorage(window.localStorage);
      const recovered = store.current.read();
      latest.current = recovered;
      setFile(recovered);
      setLoaded(true);
      setStatus(recovered.active ? 'Recovered unfinished flashcard work from this browser.' : 'Choose a due card to begin.');
    } catch (cause) {
      setError(errorMessage(cause));
      try {
        setRawRecovery(window.localStorage.getItem(FLASHCARD_DRAFT_KEY));
      } catch {
        /* Storage access itself may be unavailable. */
      }
    }
    void refresh().catch(cause => {
      if (mounted.current) setQueueError(errorMessage(cause));
    });
    void api<GradeStatus>('/flashcard-grade/status')
      .then(result => {
        if (mounted.current) setAiStatus(result);
      })
      .catch(() => {
        if (mounted.current) {
          setAiStatus({
            available: false,
            reason: 'AI checking is unavailable.',
            model: '',
            privacyNotice: FLASHCARD_AI_PRIVACY_NOTICE,
            remainingFlashcardRequestsToday: 0,
          });
        }
      });
    return () => {
      mounted.current = false;
      batchStop.current = true;
      if (advanceTimer.current) {
        clearTimeout(advanceTimer.current);
        advanceTimer.current = null;
      }
    };
  }, [refresh]);

  useEffect(
    () =>
      navigation.register({
        flush: async () => {
          if (unsaved.current) {
            if (!store.current) throw new Error('Draft storage unavailable');
            store.current.write(latest.current);
            unsaved.current = false;
          }
        },
        dirty: () => unsaved.current,
      }),
    [navigation.register],
  );

  const active = file.active;
  const items = queue ? [...queue.queue, ...queue.held] : [];
  const checking = !!active && checkingId === active.id;

  useEffect(() => {
    if (!active || active.revealedAt) return;
    const timer = setInterval(() => setTick(Date.now()), 200);
    return () => clearInterval(timer);
  }, [active?.id, active?.revealedAt]);

  useEffect(() => {
    setChangeRating(false);
    setPreviewOpen(false);
    setPreview(null);
    // Reopen a restored appeal thread; a fresh card starts with the panel closed.
    setAppealOpen(!!active?.appeal && active.appeal.turns.length > 0);
    setAppealInput('');
    setAppealError('');
  }, [active?.id]);

  useEffect(() => {
    if (initialFocusDone.current || !queue || active) return;
    initialFocusDone.current = true;
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.tagName === 'MAIN' || focused.closest('nav')) {
      queueHeading.current?.focus();
    }
  }, [queue, active]);

  useEffect(() => {
    if (!previewOpen || !aiStatus?.available || !active || isBlankRecall(active.response)) return;
    const key = previewKey(active);
    let cancelled = false;
    setPreview({ key });
    void timedCheck(() =>
      api<GradePreview>('/flashcard-grade/preview', 'POST', {
        cardId: active.card.id,
        cardFingerprint: active.cardFingerprint,
        response: active.response,
      }),
    )
      .then(value => {
        if (!cancelled) setPreview({ key, value });
      })
      .catch(cause => {
        if (!cancelled) setPreview({ key, error: errorMessage(cause) });
      });
    return () => {
      cancelled = true;
    };
  }, [previewOpen, aiStatus?.available, active?.id, active?.cardFingerprint, active?.response]);

  const current = active ? items.find(item => item.card.id === active.card.id) : undefined;
  const mismatch = !!active && !!queue && !draftMatchesCard(active, current);
  const held = !!active && (!!active.heldReason || mismatch) && !active.pending;

  useEffect(() => {
    if (!loaded || !active || active.revealedAt || active.pending || held) return;
    const onVisibilityChange = () => {
      const draft = latest.current.active;
      if (!draft || draft.revealedAt || draft.pending || held || inFlight.current || !store.current) return;
      if (draft.activeVisibleMs === undefined) return;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      if (document.hidden) {
        if (draft.lastVisibleAt === null) return;
        const accumulated = Math.min(
          86_400_000,
          Math.max(0, Math.round(draft.activeVisibleMs + Math.max(0, nowMs - Date.parse(draft.lastVisibleAt ?? draft.startedAt)))),
        );
        save({
          ...latest.current,
          active: {
            ...draft,
            activeVisibleMs: accumulated,
            tabHiddenCount: Math.min(10_000, (draft.tabHiddenCount ?? 0) + 1),
            lastVisibleAt: null,
          },
        });
      } else if (draft.lastVisibleAt === null) {
        save({
          ...latest.current,
          active: {
            ...draft,
            lastVisibleAt: nowIso,
          },
        });
      }
    };
    const currentDraft = latest.current.active;
    if (
      currentDraft &&
      !currentDraft.revealedAt &&
      !currentDraft.pending &&
      !held &&
      !inFlight.current &&
      store.current &&
      currentDraft.activeVisibleMs !== undefined &&
      currentDraft.lastVisibleAt === null &&
      !document.hidden
    ) {
      save({
        ...latest.current,
        active: {
          ...currentDraft,
          lastVisibleAt: new Date().toISOString(),
        },
      });
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [active?.id, active?.revealedAt, active?.pending, held, loaded, save]);

  /** Ignore stray repeat presses right after a state change (e.g. a double Enter). */
  const holdShortcuts = () => {
    shortcutCooldown.current = Date.now() + shortcutCooldownMs;
  };
  const cancelAdvance = () => {
    if (advanceTimer.current) {
      clearTimeout(advanceTimer.current);
      advanceTimer.current = null;
    }
  };

  const change = (update: (draft: FlashcardDraft) => FlashcardDraft) => {
    const draft = latest.current.active;
    if (!draft || draft.revealedAt || draft.pending || inFlight.current) return;
    if (save({ ...latest.current, active: update(draft) })) {
      setError('');
      setStatus('Draft saved in this browser.');
    }
  };

  const begin = (item: NativeQueueItem) => {
    if (latest.current.active || inFlight.current || !loaded) return;
    cancelAdvance();
    const next = freshFlashcardDraft(item, crypto.randomUUID(), new Date().toISOString(), !document.hidden);
    if (save({ ...latest.current, active: next })) {
      setTick(Date.now());
      setReceiptXp(null);
      setReceiptLevelUps([]);
      setError('');
      setStatus('Front shown. Type what you remember, then check.');
      holdShortcuts();
      // Land directly in the recall box; the prompt is attached via aria-describedby.
      requestAnimationFrame(() => (recallInput.current ?? frontHeading.current)?.focus());
    }
  };

  const archive = () => {
    if (inFlight.current) return;
    cancelAdvance();
    if (
      save(
        archiveFlashcardDraft(
          latest.current,
          'Explicitly kept a recovery copy before closing unfinished work.',
          new Date().toISOString(),
        ),
      )
    ) {
      setError('');
      setQueue(null);
      setStatus('An exact recovery copy was kept in this browser. You may start a blank review.');
      void refresh().catch(cause => {
        if (mounted.current) setQueueError(errorMessage(cause));
      });
    }
  };

  const scheduleAdvance = (next: NativeQueue) => {
    cancelAdvance();
    const upcoming = next.queue[0];
    if (!autoAdvanceRef.current || !upcoming) return;
    advanceTimer.current = setTimeout(() => {
      advanceTimer.current = null;
      if (!mounted.current || !autoAdvanceRef.current || latest.current.active || inFlight.current) return;
      begin(upcoming);
    }, autoAdvanceDelayMs);
  };

  const send = async (pending: PendingFlashcardWrite, options: { batch?: boolean } = {}): Promise<SendResult | null> => {
    if (inFlight.current) return null;
    const draft = latest.current.active;
    if (!draft || draft.pending?.request.clientEventId !== pending.request.clientEventId) return null;
    // Snapshot before this review so a later stats refresh can detect objective level-ups.
    const priorLevels = objectiveLevelMap(statsRef.current);
    // Retry always uses these frozen bytes, including the original client time.
    if (!save(latest.current)) return null;
    inFlight.current = true;
    setBusy(true);
    setError('');
    if (!options.batch) setStatus('Saving review context and schedule…');
    let receiptSaved = false;
    let accepted: NativeReceipt | null = null;
    try {
      const result = await api<NativeReceipt>(
        `/native-flashcards/${pending.kind === 'review' ? 'reviews' : 'controls'}`,
        'POST',
        pending.request,
      );
      if (
        result.clientEventId !== pending.request.clientEventId ||
        result.cardId !== pending.request.cardId ||
        result.cardFingerprint !== pending.request.cardFingerprint ||
        result.version !== pending.request.expectedVersion + 1
      ) {
        throw new Error('The receipt did not match this submission. Its frozen request remains available to retry.');
      }
      if (mounted.current && latest.current.active?.pending?.request.clientEventId === pending.request.clientEventId) {
        const next = { ...latest.current, active: null };
        if (!store.current) {
          throw new Error('The accepted receipt could not be saved in this browser. Retry the original request after restoring storage.');
        }
        store.current.write(next);
        latest.current = next;
        unsaved.current = false;
        receiptSaved = true;
        accepted = result;
        if (mounted.current) {
          setFile(next);
          setReceipt(result);
          // A batch keeps the visible list steady; its controls stay disabled until it finishes.
          if (!options.batch) setQueue(null);
          if (pending.kind === 'review') {
            const nextMomentum = momentumRef.current + 1;
            momentumRef.current = nextMomentum;
            setMomentum(nextMomentum);
            try {
              sessionStorage.setItem(momentumKey, String(nextMomentum));
            } catch {
              /* Momentum is a session-only display; losing it changes nothing saved. */
            }
            const xp = xpForRating(pending.request.rating);
            setReceiptXp(xp);
            setReceiptLevelUps([]);
            updateSessionStats(value => ({
              ...value,
              cardsDone: value.cardsDone + 1,
              accurateCount: value.accurateCount + (pending.request.rating >= 3 ? 1 : 0),
              sessionXp: value.sessionXp + xp,
            }));
          }
          if (!options.batch) {
            setStatus(
              pending.kind === 'review'
                ? 'Review saved. This schedules the card only; it creates no learning evidence.'
                : 'Card control saved. Prior reviews remain in history.',
            );
          }
        }
      }
      const refreshed = await refresh();
      if (mounted.current) {
        if (accepted && pending.kind === 'review' && !options.batch) {
          const levelUps = detectLevelUps(priorLevels, statsRef.current);
          if (levelUps.length > 0) {
            setReceiptLevelUps(levelUps);
            updateSessionStats(value => ({ ...value, levelUps: mergeLevelUps(value.levelUps, levelUps) }));
          }
          if (refreshed.queue.length === 0) {
            updateSessionStats(value => ({ ...value, summaryOpen: true }));
          }
        }
        holdShortcuts();
        if (!options.batch) requestAnimationFrame(() => queueHeading.current?.focus());
        if (accepted && pending.kind === 'review' && !options.batch) scheduleAdvance(refreshed);
      }
      return accepted ? { receipt: accepted, queue: refreshed } : null;
    } catch (cause) {
      if (mounted.current) {
        if (receiptSaved) {
          setError(
            `Your submission was accepted and its receipt saved, but due cards could not reload: ${errorMessage(cause)} Use Reload due cards to continue.`,
          );
          return null;
        }
        const message = errorMessage(cause);
        setError(message);
        const existing = latest.current.active;
        if (existing && conflict(cause)) save({ ...latest.current, active: { ...existing, heldReason: message } });
        setStatus(
          conflict(cause)
            ? 'Submission held because the saved card state conflicts. Its exact payload is retained.'
            : 'The receipt is unconfirmed. The exact pending request is retained; retry safely.',
        );
      }
      return null;
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const grade = (rating: 1 | 2 | 3 | 4) => {
    const draft = latest.current.active;
    if (!draft || !draft.revealedAt || draft.pending || inFlight.current || held || appealingId === draft.id || !current || !draftMatchesCard(draft, current)) {
      return;
    }
    holdShortcuts();
    const pending: PendingFlashcardWrite = {
      kind: 'review',
      request: {
        clientEventId: crypto.randomUUID(),
        cardId: draft.card.id,
        cardFingerprint: draft.cardFingerprint,
        expectedVersion: draft.expectedVersion,
        response: draft.response,
        hintCount: draft.hintCount,
        assistance: [...draft.assistance],
        rating,
        revealed: true,
        startedAt: draft.startedAt,
        revealedAt: draft.revealedAt,
        clientNow: new Date().toISOString(),
        telemetry: buildReviewTelemetry(draft, rating, aiStatus),
      },
    };
    if (save({ ...latest.current, active: { ...draft, pending } })) void send(pending);
  };

  const submitAppeal = async (message: string) => {
    const draft = latest.current.active;
    const check = draft?.check;
    if (
      !draft ||
      !draft.revealedAt ||
      draft.pending ||
      inFlight.current ||
      held ||
      appealingId === draft.id ||
      !check ||
      'fallback' in check ||
      check.source !== 'ai' ||
      check.closeness === 'empty'
    ) {
      return;
    }
    const text = message.replace(/\r\n?/gu, '\n').trim();
    if (!text || text.length > FLASHCARD_APPEAL_MAX_MESSAGE_CHARS) {
      setAppealError(`Write a short question of ${FLASHCARD_APPEAL_MAX_MESSAGE_CHARS} characters or fewer.`);
      return;
    }
    if (/\p{Cc}/u.test(text.replace(/\n/gu, ''))) {
      setAppealError('Use plain text only; control characters are not supported.');
      return;
    }
    const previous = draft.appeal && draft.appeal.turns.length > 0 ? draft.appeal : null;
    if (userAppealTurns(previous?.turns ?? []) >= appealMaxUserTurns) {
      setAppealError('This card has reached its appeal limit for the session.');
      return;
    }
    // The first AI verdict is frozen here and never replaced by later turns.
    const original: FlashcardDraftAppeal = previous ?? {
      originalCloseness: check.closeness,
      originalExplanation: check.explanation,
      originalSuggestedRating: check.suggestedRating,
      turns: [],
      decision: null,
      finalCloseness: check.closeness,
      finalSuggestedRating: check.suggestedRating,
      reason: null,
    };
    const history = previous ? previous.turns.slice(-FLASHCARD_APPEAL_MAX_HISTORY_MESSAGES) : [];
    setAppealingId(draft.id);
    setAppealError('');
    setStatus('Asking DeepSeek about this card\u2026');
    try {
      const result = await timedCheck(() =>
        api<FlashcardAppealResult>('/flashcard-grade/appeal', 'POST', {
          cardId: draft.card.id,
          cardFingerprint: draft.cardFingerprint,
          response: draft.response,
          originalCloseness: original.originalCloseness,
          originalExplanation: original.originalExplanation,
          currentCloseness: check.closeness,
          history,
          message: text,
          consent: true,
        }),
      );
      if (!validAppealResult(result)) throw new Error('The appeal response could not be validated. Your answer is unchanged.');
      if (!mounted.current || latest.current.active?.id !== draft.id) return;
      const live = latest.current.active;
      const liveCheck = live.check;
      if (!liveCheck || 'fallback' in liveCheck) return;
      const finalSuggestedRating = ratingFromCloseness({
        closeness: result.closeness,
        elapsedMs: wallElapsedMs(live),
        activeVisibleMs: live.activeVisibleMs,
        back: live.card.back,
        response: live.response,
        assistance: live.assistance,
        hintCount: live.hintCount,
      }).rating;
      const nextAppeal: FlashcardDraftAppeal = {
        ...original,
        turns: [...history, { role: 'user', content: text }, { role: 'assistant', content: result.reply }],
        decision: result.decision,
        finalCloseness: result.closeness,
        finalSuggestedRating,
        reason: result.reason,
      };
      if (
        save({
          ...latest.current,
          active: {
            ...live,
            appeal: nextAppeal,
            check: { ...liveCheck, closeness: result.closeness, suggestedRating: finalSuggestedRating },
          },
        })
      ) {
        setAppealInput('');
        setStatus(
          result.decision === 'change'
            ? `Appeal updated to ${ratingNames[finalSuggestedRating - 1]}. Continue saves this rating; it is not an MTEL score or evidence.`
            : 'Appeal upheld. Continue saves the original rating; it is not an MTEL score or evidence.',
        );
      }
    } catch (cause) {
      if (mounted.current && latest.current.active?.id === draft.id) {
        setAppealError(errorMessage(cause));
        setStatus('The appeal could not be completed. Your answer and saved rating are unchanged.');
      }
    } finally {
      if (mounted.current) setAppealingId(value => (value === draft.id ? null : value));
    }
  };

  const control = (
    item: NativeQueueItem,
    action: NativeControlInput['action'],
    options: { batch?: boolean } = {},
  ): Promise<SendResult | null> => {
    if (latest.current.active || inFlight.current || item.missing) return Promise.resolve(null);
    const now = new Date().toISOString();
    const draft = freshFlashcardDraft(item, crypto.randomUUID(), now);
    const pending: PendingFlashcardWrite = {
      kind: 'control',
      request: {
        clientEventId: crypto.randomUUID(),
        cardId: item.card.id,
        cardFingerprint: item.cardFingerprint,
        expectedVersion: item.version,
        action,
        clientNow: now,
      },
    };
    if (save({ ...latest.current, active: { ...draft, pending } })) return send(pending, options);
    return Promise.resolve(null);
  };

  /** Sends the existing per-card Keep control once per card, strictly in order. Each card keeps its own receipt. */
  const keepAllUpdated = async (targets: NativeQueueItem[]) => {
    if (batch || latest.current.active || inFlight.current || !loaded || targets.length < 2) return;
    cancelAdvance();
    batchStop.current = false;
    const receipts: string[] = [];
    let snapshot: NativeQueue | null = null;
    let failed = false;
    setError('');
    setBatchSummary(null);
    setBatch({ total: targets.length, done: 0, stopping: false });
    setStatus(`Keeping the schedule for ${targets.length} updated cards, one receipt at a time…`);
    for (const target of targets) {
      if (!mounted.current || batchStop.current) break;
      if (latest.current.active || inFlight.current) {
        failed = true;
        break;
      }
      // Use the freshest server copy so each request carries the card's current version.
      const item: NativeQueueItem | undefined = snapshot ? snapshot.held.find(entry => entry.card.id === target.card.id) : target;
      if (!item || !item.stale || item.missing) continue;
      const result = await control(item, 'keep', { batch: true });
      if (!result) {
        failed = true;
        break;
      }
      snapshot = result.queue;
      receipts.push(result.receipt.eventId);
      if (mounted.current) setBatch(value => (value ? { ...value, done: receipts.length } : value));
    }
    if (!mounted.current) return;
    setBatch(null);
    setBatchSummary({ kept: receipts.length, total: targets.length, receipts });
    if (!failed) {
      setStatus(
        receipts.length === targets.length
          ? `Kept the schedule for all ${receipts.length} updated cards. Each card has its own receipt; prior history is preserved.`
          : `Kept the schedule for ${receipts.length} of ${targets.length} updated cards. Each saved card has its own receipt; the rest still need a choice.`,
      );
      requestAnimationFrame(() => queueHeading.current?.focus());
    }
  };

  const stopBatch = () => {
    batchStop.current = true;
    setBatch(value => (value ? { ...value, stopping: true } : value));
  };

  const toggleAutoAdvance = (next: boolean) => {
    autoAdvanceRef.current = next;
    setAutoAdvance(next);
    if (!next) cancelAdvance();
    try {
      sessionStorage.setItem(autoAdvanceKey, String(next));
    } catch {
      /* Preference lasts for this page only. */
    }
  };

  const startFreshSession = () => {
    updateSessionStats(emptySessionStats);
    momentumRef.current = 0;
    setMomentum(0);
    try {
      sessionStorage.removeItem(momentumKey);
    } catch {
      /* Momentum is a session-only display. */
    }
    setStatus('Started a fresh session. Saved reviews and total XP are unchanged.');
  };

  const checkAnswer = async (dontKnow = false) => {
    const draft = latest.current.active;
    if (!draft || draft.revealedAt || draft.pending || held) return;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const frozenActiveVisibleMs =
      draft.activeVisibleMs !== undefined
        ? Math.min(86_400_000, Math.max(0, Math.round(effectiveElapsedMs(draft, nowMs))))
        : undefined;
    const frozen: FlashcardDraft = {
      ...draft,
      revealedAt: nowIso,
      ...(frozenActiveVisibleMs !== undefined ? { activeVisibleMs: frozenActiveVisibleMs, lastVisibleAt: null } : {}),
    };
    const useAi = aiStatus?.available && aiConsent;
    const initialCheck: FlashcardCheck = dontKnow
      ? checkedDraft(frozen, 'empty', 'dont_know', null)
      : isBlankRecall(frozen.response)
        ? checkedDraft(frozen, 'empty', 'empty', null)
        : exactRecallMatch(frozen.response, frozen.card.back)
          ? checkedDraft(frozen, 'correct', 'exact', 'Matches the target answer.')
          : {
              fallback: true,
              reason: useAi ? 'The AI check was interrupted. Choose a rating yourself.' : 'AI checking is off; choose a rating.',
            };
    if (!save({ ...latest.current, active: { ...frozen, check: initialCheck } })) return;
    setError('');
    setChangeRating(false);
    setStatus('Answer checked. Your recall and time are frozen.');
    holdShortcuts();
    requestAnimationFrame(() => answerHeading.current?.focus());
    if (!('fallback' in initialCheck) || !useAi) return;
    setCheckingId(frozen.id);
    try {
      const result = await timedCheck(async waiting => {
        const payload = { cardId: frozen.card.id, cardFingerprint: frozen.cardFingerprint, response: frozen.response };
        const shown = await api<GradePreview>('/flashcard-grade/preview', 'POST', payload);
        if (!waiting() || !mounted.current || latest.current.active?.id !== frozen.id) {
          throw new Error('The AI check was interrupted. Choose a rating yourself.');
        }
        if (
          !shown.available ||
          typeof shown.previewSha256 !== 'string' ||
          shown.sentData?.front !== frozen.card.front ||
          shown.sentData.back !== frozen.card.back ||
          shown.sentData.response !== frozen.response
        ) {
          throw new Error('The AI preview could not be validated. Choose a rating yourself.');
        }
        setPreview({ key: previewKey(frozen), value: shown });
        const checked = await api<GradeResult>('/flashcard-grade', 'POST', {
          ...payload,
          previewSha256: shown.previewSha256,
          consent: true,
        });
        if (
          !['correct', 'close', 'incorrect'].includes(checked.closeness) ||
          !['ai', 'exact'].includes(checked.source) ||
          typeof checked.explanation !== 'string' ||
          !checked.explanation.trim() ||
          checked.explanation.length > 300 ||
          /\p{Cc}/u.test(checked.explanation) ||
          (checked.model !== undefined &&
            checked.model !== null &&
            (typeof checked.model !== 'string' || checked.model.length > 100 || /\p{Cc}/u.test(checked.model)))
        ) {
          throw new Error('The AI check could not be validated. Choose a rating yourself.');
        }
        return checked;
      });
      if (mounted.current && latest.current.active?.id === frozen.id) {
        const model = result.source === 'ai' ? (result.model ?? (aiStatus?.model || null)) : null;
        save({
          ...latest.current,
          active: {
            ...latest.current.active,
            check: checkedDraft(frozen, result.closeness, result.source, result.explanation, model),
          },
        });
      }
    } catch (cause) {
      if (mounted.current && latest.current.active?.id === frozen.id) {
        save({
          ...latest.current,
          active: { ...latest.current.active, check: { fallback: true, reason: errorMessage(cause) } },
        });
      }
    } finally {
      if (mounted.current) {
        setCheckingId(value => (value === frozen.id ? null : value));
        if (latest.current.active?.id === frozen.id) requestAnimationFrame(() => answerHeading.current?.focus());
      }
    }
  };

  // Keyboard loop. Re-registered every render so it always sees current state.
  // Never fires while typing (Ctrl/Cmd+Enter in the recall box is handled there),
  // and never hijacks Enter/Space on a focused control.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (isTypingTarget(event.target)) return;
      if (Date.now() < shortcutCooldown.current || busy || inFlight.current || batch) return;
      const key = event.key;
      const draft = latest.current.active;
      // An in-flight appeal owns the keyboard; do not save a rating before its verdict arrives.
      if (draft && appealingId === draft.id) return;
      if (draft) {
        if (!draft.revealedAt || draft.pending || held || !queue || checking) return;
        const check = draft.check;
        const ratingsOpen = changeRating || !check || 'fallback' in check;
        if (ratingsOpen && /^[1-4]$/.test(key)) {
          event.preventDefault();
          grade(Number(key) as 1 | 2 | 3 | 4);
        } else if (!ratingsOpen && key === 'Enter' && check && !('fallback' in check) && !isControlTarget(event.target)) {
          event.preventDefault();
          grade(check.suggestedRating);
        }
        return;
      }
      if ((key === 'Enter' || key === ' ') && queue && queue.queue.length > 0 && loaded && !isControlTarget(event.target)) {
        event.preventDefault();
        begin(queue.queue[0]!);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  // While a batch request is in flight its transient control draft stays off-stage to avoid flicker;
  // any failure clears `busy` and the retained pending request reappears with Retry.
  const controlInFlight = !!batch && busy && active?.pending?.kind === 'control';
  const view = controlInFlight ? null : active;
  const focus = !!view && view.pending?.kind !== 'control';
  const phase: Phase | null = !view ? null : view.pending ? 'pending' : held ? 'held' : view.revealedAt ? 'revealed' : 'recall';
  const dueNow = queue?.summary?.due ?? lastDue;
  const progressTotal = momentum + (dueNow ?? 0);
  const progressPct = progressTotal > 0 ? Math.min(100, Math.round((momentum / progressTotal) * 100)) : 0;
  const staleItems = queue ? queue.held.filter(item => item.stale && !item.missing) : [];
  const tone = view ? verdictTone(view.check, checking) : 'manual';
  const phaseLabel =
    phase === 'recall' ? 'Front · recall' : phase === 'revealed' ? 'Back · verdict' : phase === 'pending' ? 'Receipt pending' : 'On hold';
  const checkIsAi = !!view && !!view.check && !('fallback' in view.check) && view.check.source === 'ai';
  const appealable = checkIsAi && view?.revealedAt != null && aiStatus?.available === true;
  const appealing = !!view && appealingId === view.id;
  const appeal = view?.appeal && view.appeal.turns.length > 0 ? view.appeal : null;
  const atAppealLimit = userAppealTurns(appeal?.turns ?? []) >= appealMaxUserTurns;
  const streakDays = stats?.gamification.currentStreakDays ?? 0;
  const totalXp = stats?.gamification.totalXp ?? 0;
  const objectiveLevels = stats ? withObjectiveFallbacks(stats.gamification.objectiveLevels, objectives) : [];
  const sessionAccuracy =
    sessionStats.cardsDone > 0 ? Math.round((sessionStats.accurateCount / sessionStats.cardsDone) * 100) : 0;
  const scheduler = stats?.schedulerData ?? null;

  const aiStrip = (
    <section className="fc-ai-strip" aria-label="AI checking">
      {aiStatus?.available ? (
        <>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={aiConsent}
              disabled={checking}
              onChange={event => {
                const consent = event.target.checked;
                try {
                  sessionStorage.setItem(consentKey, String(consent));
                  setAiConsent(consent);
                } catch {
                  setAiConsent(false);
                  setError('Session consent could not be saved. Choose a rating yourself.');
                }
              }}
            />
            Use AI checking for this session
          </label>
          <p className="fc-ai-notice">{FLASHCARD_AI_PRIVACY_NOTICE}</p>
        </>
      ) : (
        <p className="fc-ai-notice">
          {aiStatus ? `${aiStatus.reason ?? 'AI checking is unavailable.'} Ratings are chosen manually.` : 'Checking AI availability…'}
        </p>
      )}
    </section>
  );

  return (
    <div className={`fc-workspace${focus ? ' is-focus' : ''}`}>
      <PageHeading
        eyebrow="SPACED RETRIEVAL FLASHCARDS"
        title="Recall, check, revisit."
        text="Type what you remember before revealing the answer. Ratings schedule when you see each card next—they build memory, not formal evidence or a pass prediction."
      />

      <section className="fc-hud" aria-label="Session progress">
        <div className="fc-hud-main">
          <p className="fc-hud-count">
            <strong>{momentum}</strong> reviewed · <strong>{dueNow ?? '–'}</strong> due
          </p>
          <div
            className="fc-progress"
            role="progressbar"
            aria-label="Cards reviewed this session"
            aria-valuemin={0}
            aria-valuemax={Math.max(progressTotal, 1)}
            aria-valuenow={momentum}
          >
            <span style={{ width: `${progressPct}%` }} />
          </div>
          {phase === 'recall' && view && (
            <span className="fc-timer" aria-live="off">
              Time: {(effectiveElapsedMs(view, tick) / 1000).toFixed(1)} s
            </span>
          )}
        </div>
        <div className="fc-hud-meta">
          <span
            className="fc-momentum"
            title="Session momentum: cards reviewed in this browser session. Momentum only, not mastery, readiness, or an exam score."
          >
            Session momentum
            <span className="fc-pips" aria-hidden="true">
              {Array.from({ length: momentumPipCount }, (_, index) => (
                <span key={index} className={index < Math.min(momentum, momentumPipCount) ? 'fc-pip is-on' : 'fc-pip'} />
              ))}
            </span>
          </span>
          {stats && (
            <div className="fc-hud-stats">
              <span
                className="fc-stat-chip"
                title="Consecutive America/New_York days with at least one saved recall review. Motivation only, not mastery or an exam score."
              >
                Streak: {streakDays} {streakDays === 1 ? 'day' : 'days'}
              </span>
              <span
                className="fc-stat-chip"
                title="Recall-practice XP earned in this browser session. It is not an MTEL score or learning evidence."
              >
                +{sessionStats.sessionXp} XP
              </span>
              <span className="fc-stat-chip fc-stat-quiet" title="Total recall-practice XP in your saved review history.">
                {totalXp} XP total
              </span>
            </div>
          )}
          <label className="fc-toggle">
            <input
              type="checkbox"
              role="switch"
              checked={autoAdvance}
              onChange={event => toggleAutoAdvance(event.target.checked)}
            />
            Auto-advance
          </label>
          {!focus && sessionStats.cardsDone > 0 && (
            <button
              type="button"
              className="text-button fc-end-session"
              onClick={() => updateSessionStats(value => ({ ...value, summaryOpen: true }))}
            >
              End session
            </button>
          )}
        </div>
        {!focus && queue?.summary && (
          <ul className="fc-deck-pills" aria-label="Deck status">
            <li>
              <strong>{queue.summary.due}</strong> due now
            </li>
            <li>
              <strong>{queue.summary.learning}</strong> in learning
            </li>
            <li>
              <strong>{queue.summary.review}</strong> long-term review
            </li>
            <li>
              <strong>{queue.summary.total}</strong> total cards
            </li>
          </ul>
        )}
      </section>

      {!focus && aiStrip}

      <p className="fc-status" role="status" aria-live="polite">
        {status}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {queueError && (
        <p className="error" role="alert">
          {queueError}
        </p>
      )}
      {rawRecovery !== null && (
        <button type="button" onClick={() => download('flashcard-draft-recovery.json', rawRecovery)}>
          Save unreadable draft recovery copy
        </button>
      )}
      {unsaved.current && (
        <button
          type="button"
          onClick={() => download('flashcard-draft-recovery.json', JSON.stringify(latest.current, null, 2))}
        >
          Save current work as a recovery copy
        </button>
      )}
      {batch && (
        <section className="fc-batch fc-batch-live" aria-label="Keeping updated cards">
          <p className="small">
            <strong>
              Keeping schedule: {batch.done} of {batch.total} saved
            </strong>
          </p>
          <div
            className="fc-progress"
            role="progressbar"
            aria-label="Updated cards kept"
            aria-valuemin={0}
            aria-valuemax={batch.total}
            aria-valuenow={batch.done}
          >
            <span style={{ width: `${Math.round((batch.done / Math.max(batch.total, 1)) * 100)}%` }} />
          </div>
          <button type="button" className="text-button" disabled={batch.stopping} onClick={stopBatch}>
            {batch.stopping ? 'Stopping after this card…' : 'Stop after this card'}
          </button>
        </section>
      )}
      {batchSummary && !batch && !focus && (
        <details className="tiny-details fc-batch-summary">
          <summary>
            Kept {batchSummary.kept} of {batchSummary.total} updated cards · per-card receipts
          </summary>
          <ul className="fc-receipt-list">
            {batchSummary.receipts.map(id => (
              <li key={id}>
                <code>{id}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
      {receipt && (
        <section className="fc-receipt" aria-label="Latest saved receipt" key={receipt.eventId}>
          <span className="fc-receipt-icon" aria-hidden="true">
            ✓
          </span>
          <div className="fc-receipt-body">
            <strong>
              {receipt.suspended ? 'Saved schedule (card suspended)' : 'Next due'}: {flashcardTime(receipt.schedule.due)}
            </strong>
            <p>
              UTC schedule: <time dateTime={receipt.schedule.due}>{receipt.schedule.due}</time>
              <br />
              Receipt: {receipt.eventId}
            </p>
            {receiptXp !== null && (
              <p className="fc-receipt-xp">
                <strong>+{receiptXp} XP</strong> <span className="tiny muted">recall practice only, not exam credit</span>
              </p>
            )}
            {receiptLevelUps.map(levelUp => (
              <p className="fc-receipt-levelup" key={`${levelUp.code}-${levelUp.level}`}>
                Obj. {levelUp.code} reached Level {levelUp.level} · {levelUp.label}
              </p>
            ))}
          </div>
        </section>
      )}
      {!queue && (
        <button
          className="fc-reload"
          disabled={busy}
          type="button"
          onClick={() => void refresh().catch(cause => setQueueError(errorMessage(cause)))}
        >
          Reload due cards
        </button>
      )}

      {view && (
        <article className="fc-card" data-phase={phase ?? undefined} aria-label="Current flashcard" key={view.id}>
          <header className="fc-card-head">
            <p className="eyebrow">AUTHORED RECALL CARD · {view.card.id}</p>
            <span className="fc-phase-chip">{phaseLabel}</span>
          </header>
          <h2 id="flashcard-front" className="fc-prompt" tabIndex={-1} ref={frontHeading}>
            {view.card.front}
          </h2>

          {view.pending ? (
            <section className="fc-alert-card">
              <h3>{view.heldReason ? 'Held submission' : 'Pending receipt'}</h3>
              <p>
                {view.heldReason ??
                  'The exact submission is saved in this browser. A retry uses the original submission ID and cannot create a second accepted review.'}
              </p>
              {view.pending.kind === 'review' && (
                <>
                  <p>Recall rating: {ratingNames[view.pending.request.rating - 1]}</p>
                  <pre aria-label="Pending response">{view.response || '(Blank response)'}</pre>
                  <p>
                    Hints: {view.hintCount} · Assistance: {view.assistance.join(', ') || 'None reported'}
                  </p>
                </>
              )}
              {view.pending.kind === 'control' && <p>Card control: {view.pending.request.action}</p>}
              <div className="button-row">
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => view.pending && void send(view.pending)}
                >
                  {busy ? 'Waiting for receipt…' : 'Retry original submission'}
                </button>
                <button type="button" disabled={busy} onClick={archive}>
                  Keep a recovery copy and close
                </button>
              </div>
            </section>
          ) : held ? (
            <section className="fc-alert-card">
              <h3>Draft held for its original card version</h3>
              <p>
                {view.heldReason ??
                  'The card content, schedule, or availability changed. This response has not been attached to the current card.'}
              </p>
              <pre aria-label="Held response">{view.response || '(Blank response)'}</pre>
              <p>
                Hints: {view.hintCount} · Assistance: {view.assistance.join(', ') || 'None reported'}
              </p>
              <button type="button" onClick={archive}>
                Keep a recovery copy and close
              </button>
            </section>
          ) : (
            <>
              {!view.revealedAt && (
                <div className="fc-recall">
                  <label htmlFor="flashcard-response" className="fc-recall-label">
                    Your recall
                  </label>
                  <textarea
                    id="flashcard-response"
                    ref={recallInput}
                    maxLength={150000}
                    value={view.response}
                    disabled={!queue || busy}
                    onChange={event => {
                      const nextResponse = event.target.value;
                      change(draft => ({
                        ...draft,
                        response: nextResponse,
                        firstKeystrokeAt:
                          draft.firstKeystrokeAt ?? (nextResponse.length > 0 ? new Date().toISOString() : null),
                      }));
                    }}
                    onKeyDown={event => {
                      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !view.revealedAt && !busy && queue) {
                        event.preventDefault();
                        void checkAnswer();
                      }
                    }}
                    onPaste={() =>
                      change(draft => ({ ...draft, assistance: [...new Set([...draft.assistance, 'pasted_text'])] }))
                    }
                    rows={4}
                    placeholder="Type what you remember in your own words…"
                    aria-describedby="flashcard-front flashcard-recall-help"
                  />
                  <p id="flashcard-recall-help" className="fc-help">
                    Your wording is saved as written. Leave it blank if you prefer; checking freezes both your text and timer.
                    {view.assistance.includes('pasted_text') && ' Pasted text was noted; suggested rating will cap at Hard.'}
                  </p>
                  <div className="fc-actions">
                    <button type="button" className="primary" disabled={busy || !queue} onClick={() => void checkAnswer()}>
                      Check answer
                      <kbd className="fc-kbd" aria-hidden="true">
                        Ctrl ↵
                      </kbd>
                    </button>
                    <button type="button" disabled={busy || !queue} onClick={() => void checkAnswer(true)}>
                      I don't know
                    </button>
                  </div>
                </div>
              )}
              {view.revealedAt && (
                <section className="feedback fc-reveal" data-verdict={tone} aria-label="Revealed answer">
                  <div className="fc-reveal-head">
                    <h3 tabIndex={-1} ref={answerHeading}>
                      Answer checked
                    </h3>
                    <span className="fc-elapsed">You answered in {formatElapsed(effectiveElapsedMs(view))}</span>
                  </div>
                  {view.check && !('fallback' in view.check) && !checking && (
                    <span className="fc-verdict-pill" data-tone={tone}>
                      {verdict(view.check)}
                    </span>
                  )}
                  <div className="flashcard-compare">
                    <div className="fc-side">
                      <h4>Your recall</h4>
                      <pre aria-label="Frozen recall">{isBlankRecall(view.response) ? '(Blank)' : view.response}</pre>
                    </div>
                    <div className="fc-side fc-side-target">
                      <h4>Target answer</h4>
                      <p className="prose">{view.card.back}</p>
                      <p className="tiny muted">Source: {view.card.source}</p>
                    </div>
                  </div>
                  {checking ? (
                    <p role="status" className="fc-checking">
                      Checking with DeepSeek…
                    </p>
                  ) : view.check && !('fallback' in view.check) ? (
                    <>
                      {view.check.explanation && <p className="fc-explanation">{view.check.explanation}</p>}
                      {view.check.source === 'ai' && (
                        <p className="tiny muted">
                          Unofficial AI closeness check. It is not an MTEL score and does not count as evidence.
                        </p>
                      )}
                      <div className="fc-suggest" data-rating={ratingTones[view.check.suggestedRating - 1]}>
                        <div className="fc-suggest-text">
                          <strong>Rating to save: {ratingNames[view.check.suggestedRating - 1]}</strong>
                          <span className="small">{ratingReason(view, view.check)}</span>
                        </div>
                        <div className="fc-suggest-actions">
                          <button
                            type="button"
                            className="primary"
                            disabled={busy || appealing || !queue}
                            onClick={() => {
                              if (view.check && !('fallback' in view.check)) grade(view.check.suggestedRating);
                            }}
                          >
                            Continue
                            <kbd className="fc-kbd" aria-hidden="true">
                              ↵
                            </kbd>
                          </button>
                          <button type="button" className="text-button" disabled={busy || appealing} onClick={() => setChangeRating(true)}>
                            Change rating
                          </button>
                          {appealable && (
                            <button
                              type="button"
                              className="text-button"
                              aria-expanded={appealOpen}
                              aria-controls="flashcard-appeal-panel"
                              disabled={busy || appealing}
                              onClick={() => {
                                setAppealOpen(open => !open);
                                setAppealError('');
                              }}
                            >
                              Appeal / ask why
                            </button>
                          )}
                        </div>
                      </div>
                      {appealable && (
                        <div className="fc-appeal">
                          {!appealOpen && appeal && (
                            <button type="button" className="fc-appeal-badge" onClick={() => setAppealOpen(true)}>
                              {appealBadgeLabel(appeal)}
                            </button>
                          )}
                          {appealOpen && (
                            <section id="flashcard-appeal-panel" className="fc-appeal-panel" aria-label="Appeal or ask why">
                              <div className="fc-appeal-head">
                                <h4>Appeal / ask why</h4>
                                <button type="button" className="text-button" disabled={appealing} onClick={() => setAppealOpen(false)}>
                                  Close
                                </button>
                              </div>
                              <p className="tiny muted">{FLASHCARD_APPEAL_PRIVACY_NOTICE}</p>
                              {!appeal && (
                                <div className="fc-appeal-chips">
                                  {appealStarterChips.map(chip => (
                                    <button
                                      type="button"
                                      key={chip}
                                      className="fc-appeal-chip"
                                      disabled={appealing}
                                      onClick={() => {
                                        setAppealInput(chip);
                                        setAppealError('');
                                      }}
                                    >
                                      {chip}
                                    </button>
                                  ))}
                                </div>
                              )}
                              {appeal && (
                                <>
                                  <div className="fc-appeal-thread" aria-label="Appeal conversation">
                                    {appeal.turns.map((turn, index) => (
                                      <div key={`${index}-${turn.role}`} className={`fc-appeal-msg fc-appeal-${turn.role}`}>
                                        <span className="fc-appeal-role">{turn.role === 'user' ? 'You' : 'AI review'}</span>
                                        <p>{turn.content}</p>
                                      </div>
                                    ))}
                                  </div>
                                  {appeal.decision && appeal.reason && (
                                    <div className="fc-appeal-ruling" data-decision={appeal.decision}>
                                      <strong>{appealRulingLabel(appeal)}</strong>
                                      <p>{appeal.reason}</p>
                                    </div>
                                  )}
                                </>
                              )}
                              <div className="fc-appeal-form">
                                <label htmlFor="flashcard-appeal-message">Your question or appeal</label>
                                <textarea
                                  id="flashcard-appeal-message"
                                  rows={2}
                                  maxLength={FLASHCARD_APPEAL_MAX_MESSAGE_CHARS}
                                  value={appealInput}
                                  disabled={appealing || atAppealLimit}
                                  placeholder="Ask why, or explain how your wording matches the target…"
                                  onChange={event => setAppealInput(event.target.value)}
                                  onKeyDown={event => {
                                    if (event.key === 'Escape') {
                                      event.preventDefault();
                                      setAppealOpen(false);
                                      return;
                                    }
                                    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                                      event.preventDefault();
                                      if (!appealing && !atAppealLimit) void submitAppeal(appealInput);
                                    }
                                  }}
                                />
                                <div className="fc-appeal-actions">
                                  <span className="tiny muted">
                                    {atAppealLimit
                                      ? 'Appeal limit reached for this card.'
                                      : `${appealInput.length}/${FLASHCARD_APPEAL_MAX_MESSAGE_CHARS}`}
                                  </span>
                                  <button
                                    type="button"
                                    className="primary"
                                    disabled={appealing || atAppealLimit || !appealInput.trim()}
                                    onClick={() => void submitAppeal(appealInput)}
                                  >
                                    {appealing ? 'Asking…' : 'Send'}
                                  </button>
                                </div>
                                {appealError && (
                                  <p className="error" role="alert">
                                    {appealError}
                                  </p>
                                )}
                              </div>
                            </section>
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <p
                      className="fc-fallback"
                      role={
                        view.check && 'fallback' in view.check && view.check.reason !== 'AI checking is off; choose a rating.'
                          ? 'alert'
                          : undefined
                      }
                    >
                      {view.check && 'fallback' in view.check ? view.check.reason : 'Recovered answer; choose a rating yourself.'}
                    </p>
                  )}
                  {!checking && (changeRating || !view.check || 'fallback' in view.check) && (
                    <fieldset className="fc-ratings-group" disabled={busy || !queue}>
                      <legend>Choose a rating</legend>
                      <div className="flashcard-ratings">
                        {ratingNames.map((name, index) => (
                          <button
                            type="button"
                            key={name}
                            className={`fc-rate fc-rate-${ratingTones[index]}`}
                            onClick={() => grade((index + 1) as 1 | 2 | 3 | 4)}
                          >
                            <kbd className="fc-kbd" aria-hidden="true">
                              {index + 1}
                            </kbd>
                            <span>{name}</span>
                          </button>
                        ))}
                      </div>
                      <p className="tiny muted">
                        Again = didn't recall · Hard = recalled with effort or help · Good = solid recall · Easy = effortless
                      </p>
                    </fieldset>
                  )}
                </section>
              )}

              <div className="fc-utility" role="group" aria-label="Card options">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={view.assistance.includes('consulted_materials')}
                    disabled={view.assistance.includes('consulted_materials') || !!view.revealedAt || busy || !queue}
                    onChange={() =>
                      change(draft => ({
                        ...draft,
                        assistance: [...new Set([...draft.assistance, 'consulted_materials'])],
                      }))
                    }
                  />
                  I consulted materials or received help
                </label>
                {!view.revealedAt && (
                  <button
                    type="button"
                    className="fc-quiet"
                    disabled={view.hintCount >= 1000 || busy || !queue}
                    onClick={() =>
                      change(draft => ({
                        ...draft,
                        hintCount: Math.min(1000, draft.hintCount + 1),
                        assistance: [...new Set([...draft.assistance, 'study_hint'])],
                      }))
                    }
                  >
                    Use a recall hint
                  </button>
                )}
                <button type="button" className="fc-quiet" disabled={busy} onClick={archive}>
                  Keep a recovery copy and close
                </button>
              </div>
              {view.hintCount > 0 && (
                <aside className="fc-hint">
                  <strong>Hints used: {view.hintCount}</strong>
                  <p>
                    Name the core concept first, then add one clear limit or distinction (what it does <em>not</em> mean). Hint use stays attached to your response.
                  </p>
                </aside>
              )}
              {aiStatus?.available && (
                <details
                  className="fc-disclosure"
                  open={previewOpen}
                  onToggle={event => {
                    const opened = event.currentTarget.open;
                    if (isBlankRecall(view.response)) {
                      event.currentTarget.open = false;
                      setPreviewOpen(false);
                    } else setPreviewOpen(opened);
                  }}
                >
                  <summary
                    aria-disabled={isBlankRecall(view.response)}
                    onClick={event => {
                      if (isBlankRecall(view.response)) event.preventDefault();
                    }}
                  >
                    Show exactly what will be sent
                  </summary>
                  {previewOpen && !isBlankRecall(view.response) && (
                    <>
                      <p className="small">{FLASHCARD_AI_PRIVACY_NOTICE}</p>
                      {preview?.key === previewKey(view) && preview.value ? (
                        <>
                          <h3>Card prompt</h3>
                          <pre aria-label="Preview prompt">{preview.value.sentData.front}</pre>
                          <h3>Target answer</h3>
                          <pre aria-label="Preview target answer">
                            {view.revealedAt
                              ? preview.value.sentData.back
                              : '[Target answer — held until you click Check answer]'}
                          </pre>
                          {!view.revealedAt && (
                            <p className="tiny muted">
                              The card&apos;s target answer will also be sent when you click Check answer.
                            </p>
                          )}
                          <h3>Your recall</h3>
                          <pre aria-label="Preview recall">{preview.value.sentData.response}</pre>
                        </>
                      ) : preview?.key === previewKey(view) && preview.error ? (
                        <p role="alert" className="error">
                          {preview.error}
                        </p>
                      ) : (
                        <p role="status">Loading preview…</p>
                      )}
                    </>
                  )}
                </details>
              )}
              <details className="tiny-details fc-disclosure">
                <summary>Card technical details</summary>
                <p className="tiny muted flashcard-fingerprint">
                  Card version: {view.cardFingerprint} · schedule version {view.expectedVersion}
                </p>
              </details>
              <ShortcutLegend />
            </>
          )}
        </article>
      )}

      {focus && aiStrip}

      {queue && !view && (
        <section className="panel fc-ready">
          <div className="fc-ready-deck" aria-hidden="true">
            <span />
            <span />
            <span>{queue.queue.length}</span>
          </div>
          <div className="fc-ready-body">
            <h2 tabIndex={-1} ref={queueHeading}>
              {queue.queue.length ? 'Ready to review' : 'No cards due now'}
            </h2>
            <p>
              {queue.queue.length} {queue.queue.length === 1 ? 'card' : 'cards'} in this due queue. Learning and relearning cards come first.
            </p>
            <div className="button-row">
              {queue.queue.length > 0 && (
                <button
                  type="button"
                  className="primary fc-start"
                  disabled={!loaded || busy || !!batch}
                  onClick={() => begin(queue.queue[0]!)}
                >
                  Review next card
                  <kbd className="fc-kbd" aria-hidden="true">
                    Space
                  </kbd>
                </button>
              )}
              <button
                type="button"
                className="text-button"
                disabled={busy || !!batch}
                onClick={() => void refresh().catch(cause => setQueueError(errorMessage(cause)))}
              >
                Refresh due cards
              </button>
            </div>
            {queue.nextDue && (
              <p className="small muted">
                Next scheduled review: {flashcardTime(queue.nextDue)}
                <br />
                <time dateTime={queue.nextDue}>{queue.nextDue}</time> UTC
              </p>
            )}
            {queue.queue.length > 0 && <ShortcutLegend start />}
          </div>
        </section>
      )}

      {queue && !view && sessionStats.summaryOpen && sessionStats.cardsDone > 0 && (
        <section className="fc-session-summary" aria-label="Session summary">
          <div className="fc-summary-head">
            <div>
              <p className="eyebrow">THIS SESSION</p>
              <h2>Session summary</h2>
            </div>
            <button
              type="button"
              className="text-button"
              onClick={() => updateSessionStats(value => ({ ...value, summaryOpen: false }))}
            >
              Close
            </button>
          </div>
          <dl className="fc-summary-grid">
            <div>
              <dt>Cards done</dt>
              <dd>{sessionStats.cardsDone}</dd>
            </div>
            <div>
              <dt>Accuracy</dt>
              <dd>{sessionAccuracy}%</dd>
            </div>
            <div>
              <dt>Session XP</dt>
              <dd>{sessionStats.sessionXp} XP</dd>
            </div>
            <div>
              <dt>Daily streak</dt>
              <dd>
                {streakDays} {streakDays === 1 ? 'day' : 'days'}
              </dd>
            </div>
          </dl>
          {sessionStats.levelUps.length > 0 && (
            <div className="fc-summary-levelups">
              <h3>Objective level-ups</h3>
              <ul>
                {sessionStats.levelUps.map(levelUp => (
                  <li key={`${levelUp.code}-${levelUp.level}`}>
                    Obj. {levelUp.code} reached Level {levelUp.level} · {levelUp.label}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="tiny muted">
            Recall-practice motivation counters only. They are not MTEL scores, pass predictions, or formal learning evidence.
          </p>
          <div className="button-row">
            <button type="button" onClick={startFreshSession}>
              Start fresh session
            </button>
            {queue.queue.length > 0 && (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  updateSessionStats(value => ({ ...value, summaryOpen: false }));
                  requestAnimationFrame(() => queueHeading.current?.focus());
                }}
              >
                Continue reviewing
              </button>
            )}
          </div>
        </section>
      )}

      {queue && !view && (
        <section className="fc-scheduler-panel" aria-label="Scheduler data">
          <div className="fc-summary-head">
            <div>
              <p className="eyebrow">SCHEDULER READINESS</p>
              <h2>Scheduler data</h2>
            </div>
            {scheduler && (
              <span className="badge" data-status={scheduler.readiness.status}>
                {scheduler.readiness.status === 'ready' ? 'ready for benchmark' : 'collecting'}
              </span>
            )}
          </div>
          <p className="small muted">
            FSRS-6 active · {scheduler?.readiness.ready ? 'benchmark data ready' : 'collecting benchmark data'}
          </p>
          {scheduler ? (
            <>
              <div className="fc-scheduler-grid">
                <div>
                  <span>Total reviews</span>
                  <strong>{scheduler.totalReviews}</strong>
                </div>
                <div>
                  <span>Reviews / card</span>
                  <strong>{scheduler.meanReviewsPerCard}</strong>
                  <small>
                    {scheduler.cardsWithMinReviews}/{scheduler.totalCatalogCards} cards with ≥{' '}
                    {SCHEDULER_READINESS_THRESHOLDS.minReviewsPerCardForDepth} reviews
                  </small>
                </div>
                <div>
                  <span>Days of history</span>
                  <strong>{scheduler.daysOfHistory}</strong>
                  <small>{scheduler.activeReviewDays} active study days</small>
                </div>
                <div>
                  <span>Appealed reviews</span>
                  <strong>{scheduler.appealedReviews}</strong>
                  <small>{scheduler.appealChangedReviews} changed after appeal</small>
                </div>
              </div>
              <p className="fc-scheduler-readiness" data-status={scheduler.readiness.status}>
                {scheduler.readiness.message}
              </p>
              <details className="fc-scheduler-checks">
                <summary>Threshold checks ({scheduler.readiness.checks.filter(check => check.met).length}/{scheduler.readiness.checks.length} met)</summary>
                <ul>
                  {scheduler.readiness.checks.map(check => (
                    <li key={check.key} className={check.met ? 'is-met' : ''}>
                      <span>{check.met ? '✓' : '○'} {check.label}</span>
                      <strong>
                        {check.current} / {check.target}
                      </strong>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          ) : (
            <p className="small muted">Scheduler data is unavailable right now. Your due cards are unaffected.</p>
          )}
        </section>
      )}

      {queue && !view && stats && objectiveLevels.length > 0 && (
        <details className="fc-objective-levels">
          <summary>MTEL objective levels</summary>
          <p className="tiny muted">
            Recall-practice XP by objective tag. These levels are motivation only—not exam mastery, a pass prediction, or learning evidence.
          </p>
          <ul>
            {objectiveLevels.map(objective => (
              <li key={objective.code}>
                <div className="fc-objective-line">
                  <span className="fc-objective-code">Obj. {objective.code}</span>
                  <span className="fc-objective-title">{shortObjectiveTitle(objective.title, objective.code)}</span>
                  <span className="fc-objective-tier" data-level={objective.level}>
                    Level {objective.level} · {objective.label}
                  </span>
                </div>
                <div
                  className="fc-objective-bar"
                  role="progressbar"
                  aria-label={`Objective ${objective.code} recall-practice XP`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={objectiveLevelPercent(objective)}
                >
                  <span style={{ width: `${objectiveLevelPercent(objective)}%` }} />
                </div>
                <span className="fc-objective-xp">
                  {objective.xp} XP
                  {objective.nextLevelXp !== null
                    ? ` · ${objective.xpIntoLevel}/${objective.xpForNextLevel} into Level ${objective.level}`
                    : ' · top tier'}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {queue && queue.held.length > 0 && !focus && (
        <section className="fc-attention space-top" aria-labelledby="fc-attention-heading">
          <div className="fc-attention-head">
            <h2 id="fc-attention-heading">Cards needing attention</h2>
            <span className="badge amber">{queue.held.length}</span>
          </div>
          <p className="small muted">
            Changed content needs a deliberate choice. Keep retains the schedule; Reset starts fresh. Suspend pauses the card until you resume it. Prior history is always preserved.
          </p>
          {staleItems.length >= 2 && !batch && (
            <div className="fc-batch">
              <button
                type="button"
                className="primary"
                disabled={!!active || busy || !loaded}
                onClick={() => void keepAllUpdated(staleItems)}
              >
                Keep schedule for all {staleItems.length} updated cards
              </button>
              <p className="tiny muted">
                Sends the same Keep request once per card, in order. Each card gets its own receipt, and you can stop at any time.
              </p>
            </div>
          )}
          {queue.held.map(item => (
            <article className="panel fc-held-card" key={item.card.id}>
              <h3>{item.card.front}</h3>
              <p>
                {item.missing
                  ? 'This card is missing or retired. Its history is preserved and it cannot receive current reviews.'
                  : item.stale
                    ? 'The card content has changed since its acknowledged version.'
                    : item.suspended
                      ? 'This card is suspended.'
                      : ''}
              </p>
              <p className="tiny flashcard-fingerprint">
                Current content: {item.cardFingerprint}
                <br />
                Acknowledged content: {item.acknowledgedFingerprint}
              </p>
              {!item.missing && (
                <div className="button-row">
                  {item.stale && (
                    <>
                      <button type="button" disabled={!!active || busy || !loaded || !!batch} onClick={() => void control(item, 'keep')}>
                        Keep schedule and acknowledge content
                      </button>
                      <button type="button" disabled={!!active || busy || !loaded || !!batch} onClick={() => void control(item, 'reset')}>
                        Reset schedule and acknowledge content
                      </button>
                    </>
                  )}
                  {(!item.suspended || item.stale) && (
                    <button type="button" disabled={!!active || busy || !loaded || !!batch} onClick={() => void control(item, 'suspend')}>
                      Suspend card
                    </button>
                  )}
                  {item.suspended && !item.stale && (
                    <button type="button" disabled={!!active || busy || !loaded || !!batch} onClick={() => void control(item, 'resume')}>
                      Resume card
                    </button>
                  )}
                </div>
              )}
            </article>
          ))}
        </section>
      )}

      {file.recovery.length > 0 && !focus && (
        <section className="space-top">
          <h2>Browser recovery copies</h2>
          <p className="small">
            These are unfinished drafts, not accepted reviews. Their original identities and text remain here; they are never applied to another card.
          </p>
          {file.recovery.map((entry, index) => (
            <details key={`${entry.draft.id}-${index}`}>
              <summary>
                {entry.draft.card.id} · {flashcardTime(entry.archivedAt)}
              </summary>
              <p>{entry.draft.card.front}</p>
              <pre>{entry.draft.response || '(Blank response)'}</pre>
              <p className="small">{entry.reason}</p>
              <button
                type="button"
                onClick={() => download(`flashcard-recovery-${entry.draft.id}.json`, JSON.stringify(entry, null, 2))}
              >
                Save this recovery copy
              </button>
            </details>
          ))}
        </section>
      )}

      {!focus && (
        <details className="space-top">
          <summary>How flashcard storage &amp; backups work</summary>
          <p className="small muted">
            FSRS-6 schedules reviews locally. Unfinished drafts live in this browser—use one active flashcard tab at a time. Accepted review history lives in local SQLite. Anki TSV remains a one-way export (reviews are not synchronized), and legacy JSON export does not include native flashcard history; run <code>npm run db:backup</code> for a full backup.
          </p>
        </details>
      )}
    </div>
  );
}
