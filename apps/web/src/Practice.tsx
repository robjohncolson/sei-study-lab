import { useEffect, useMemo, useRef, useState } from 'react';
import { getReadiness } from '../../../packages/shared/src/index';
import {
  PRACTICE_AI_PRIVACY_NOTICE,
  PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGES,
  PRACTICE_FOLLOWUP_MAX_QUESTION_CHARS,
  PRACTICE_VERDICT_LABELS,
  type PracticeFollowupResult,
  type PracticeFollowupTurn,
  type PracticeVerdict,
} from '../../../packages/shared/src/practice-feedback';
import { api, printable } from './api';
import { AnswerHistory, Badge, PageHeading } from './App';
import { useDraftNavigation, useVersionedDraft } from './DraftNavigation';
import { estimateReadMinutes, LessonContent } from './LessonContent';
import type { Catalog, EventRow, StudyState, Task } from './types';

type PracticeDraft = {
  response: string;
  hintCount: number;
  assistance: string[];
  parentAttemptId?: string;
  startedAt: string;
};

type TaskOutcome = 'correct' | 'assisted_correct' | 'incorrect' | 'pending' | 'unseen';

function readPracticeDraft(value: unknown): PracticeDraft | null {
  if (typeof value === 'string') {
    return { response: value, hintCount: 0, assistance: [], startedAt: new Date().toISOString() };
  }
  if (!value || typeof value !== 'object' || !('response' in value) || typeof value.response !== 'string') {
    return null;
  }
  const d = value as Partial<PracticeDraft>;
  return {
    response: d.response!,
    hintCount: d.hintCount ?? 0,
    assistance: d.assistance ?? [],
    parentAttemptId: d.parentAttemptId,
    startedAt: d.startedAt ?? new Date().toISOString(),
  };
}

function latestTaskOutcome(taskId: string, state: StudyState): TaskOutcome {
  const attempts = state.attempts.filter(a => a.taskId === taskId);
  if (attempts.length === 0) return 'unseen';
  const latest = attempts.at(-1)!;
  const judgments = state.judgments.filter(j => j.attemptId === latest.id);
  const superseded = new Set(judgments.map(j => j.supersedesId).filter(Boolean));
  const active = judgments.filter(j => !superseded.has(j.id)).at(-1);
  const status = (active?.result as { status?: string } | undefined)?.status;
  if (status === 'correct') {
    const assisted = Number(latest.hintCount ?? 0) > 0 || (Array.isArray(latest.assistance) && latest.assistance.length > 0);
    return assisted ? 'assisted_correct' : 'correct';
  }
  if (status === 'incorrect') return 'incorrect';
  return 'pending';
}

const outcomeSymbol: Record<TaskOutcome, { mark: string; label: string; tone: string }> = {
  correct: { mark: '✓', label: 'Answered correctly (unaided)', tone: 'green' },
  assisted_correct: { mark: '✓', label: 'Answered correctly (with hints)', tone: 'amber' },
  incorrect: { mark: '✗', label: 'Missed — revisit', tone: 'clay' },
  pending: { mark: '◷', label: 'Saved for review', tone: 'amber' },
  unseen: { mark: '○', label: 'Not tried yet', tone: 'muted' },
};

const kindLabel: Record<string, string> = {
  mc: 'CHOICE',
  short: 'SHORT RECALL',
  case: 'APPLIED CASE',
};

export function Practice({
  catalog,
  state,
  refresh,
  initialTaskId,
  initialLessonId,
}: {
  catalog: Catalog;
  state: StudyState;
  refresh: () => Promise<void>;
  initialTaskId: string;
  initialLessonId?: string;
}) {
  const navigation = useDraftNavigation();
  const tasks = useMemo(() => catalog.tasks.filter(t => t.kind !== 'writing'), [catalog.tasks]);
  const initialLesson = catalog.lessons.find(l => l.id === initialLessonId);
  const initialTask = tasks.find(t => t.id === initialTaskId);
  const derivedLessonId = initialLesson?.id
    ?? (initialTask?.lessonId ? catalog.lessons.find(l => l.id === initialTask.lessonId)?.id : undefined)
    ?? catalog.lessons[0]?.id
    ?? '';

  const [selected, setSelected] = useState(initialTaskId || (initialLesson ? '' : tasks[0]?.id) || '');
  const [lessonId, setLessonId] = useState(derivedLessonId);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [lessonHidden, setLessonHidden] = useState(false);

  const task = tasks.find(t => t.id === selected);
  const lesson = catalog.lessons.find(l => l.id === lessonId);
  const lessonTasks = useMemo(
    () => (lesson ? tasks.filter(t => t.lessonId === lesson.id) : []),
    [lesson, tasks],
  );
  const updatedPolicyLesson = catalog.lessons.find(l => l.id === 'lesson.obj0001.identification-shared.v1');

  const outcomes = useMemo(() => {
    const map = new Map<string, TaskOutcome>();
    for (const item of tasks) map.set(item.id, latestTaskOutcome(item.id, state));
    return map;
  }, [tasks, state]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tasks.filter(t => {
      if (filter !== 'all' && t.kind !== filter) return false;
      if (!query) return true;
      return t.title.toLowerCase().includes(query) || t.prompt.toLowerCase().includes(query);
    });
  }, [tasks, filter, search]);

  const select = (id: string) => {
    void navigation.leave(() => setSelected(id));
  };

  const openLesson = (id: string, scroll = false) => {
    setLessonId(id);
    setLessonHidden(false);
    if (scroll) {
      requestAnimationFrame(() => {
        document.getElementById('lesson-heading')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  };

  const nextCheck = useMemo(() => {
    if (!task) return undefined;
    const pool = lessonTasks.some(t => t.id === task.id) ? lessonTasks : filtered;
    const index = pool.findIndex(t => t.id === task.id);
    const unseenAfter = pool.slice(index + 1).find(t => outcomes.get(t.id) === 'unseen');
    if (unseenAfter) return unseenAfter;
    const nextAfter = pool[index + 1];
    if (nextAfter) return nextAfter;
    return pool.find(t => t.id !== task.id && outcomes.get(t.id) === 'unseen');
  }, [task, lessonTasks, filtered, outcomes]);

  const completedCount = useMemo(
    () => tasks.filter(t => outcomes.get(t.id) !== 'unseen').length,
    [tasks, outcomes],
  );

  const activeTaskLesson = typeof task?.lessonId === 'string'
    ? catalog.lessons.find(l => l.id === task.lessonId)
    : undefined;
  const stripLesson = activeTaskLesson ?? lesson;

  return (
    <>
      <PageHeading
        eyebrow="RETRIEVE → REASON → REVISIT"
        title="Give the idea a little room."
        text="Try answering from memory before checking hints or the lesson. Unsure answers and revisions belong here too—they show you exactly what to revisit next."
      />
      <div className="practice-layout">
        <aside className="practice-menu">
          <div className="panel practice-browser">
            <label htmlFor="lesson-picker">Short lesson</label>
            <select
              id="lesson-picker"
              value={lessonId}
              onChange={e => openLesson(e.target.value)}
            >
              {catalog.lessons.map(l => (
                <option key={l.id} value={l.id}>{l.title}</option>
              ))}
            </select>

            <label htmlFor="kind-picker">Practice format</label>
            <select id="kind-picker" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="all">All formats ({tasks.length})</option>
              <option value="mc">Reasoned choices ({tasks.filter(t => t.kind === 'mc').length})</option>
              <option value="short">Short recall ({tasks.filter(t => t.kind === 'short').length})</option>
              <option value="case">Applied cases ({tasks.filter(t => t.kind === 'case').length})</option>
            </select>

            <label htmlFor="task-search">Find a practice check</label>
            <input
              id="task-search"
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Filter by keyword or topic…"
            />

            <div className="spread tiny muted task-list-meta">
              <span>Showing {filtered.length} of {tasks.length}</span>
              <span>{completedCount} attempted</span>
            </div>

            <div className="task-list" aria-label="Practice tasks">
              {filtered.length === 0 ? (
                <p className="small muted">No checks match that filter. Clear the search box to see all tasks.</p>
              ) : (
                filtered.map(t => {
                  const outcome = outcomes.get(t.id) ?? 'unseen';
                  const info = outcomeSymbol[outcome];
                  return (
                    <button
                      type="button"
                      className={t.id === selected ? 'selected' : ''}
                      key={t.id}
                      onClick={() => select(t.id)}
                    >
                      <span className="tiny task-list-row">
                        <span>{kindLabel[t.kind] ?? t.kind.toUpperCase()}</span>
                        <span
                          role="img"
                          className={`outcome-dot outcome-${info.tone}`}
                          title={info.label}
                          aria-label={info.label}
                        >
                          {info.mark}
                        </span>
                      </span>
                      <span>{t.title}</span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        <section className="practice-stage">
          {(task || stripLesson) && (
            <div className="practice-mode-bar">
              <div className="practice-mode-info">
                <span className="eyebrow">STUDY MODE</span>
                {task && (
                  <span className="practice-mode-title">
                    <strong>Active check:</strong> {task.title}
                  </span>
                )}
                {stripLesson && (
                  <span className="small muted practice-mode-lesson">
                    {activeTaskLesson ? 'Connected lesson:' : 'Open lesson:'} {stripLesson.title}
                  </span>
                )}
              </div>
              {stripLesson && (
                <div className="practice-mode-actions">
                  <button
                    type="button"
                    onClick={() => openLesson(stripLesson.id, true)}
                  >
                    Jump to lesson ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => setLessonHidden(value => !value)}
                    aria-expanded={!lessonHidden}
                  >
                    {lessonHidden ? 'Show lesson text' : 'Hide lesson for unaided check'}
                  </button>
                </div>
              )}
            </div>
          )}

          {task ? (
            <PracticeCard
              key={`${task.id}@${task.version}`}
              task={task}
              catalog={catalog}
              state={state}
              refresh={refresh}
              nextCheck={nextCheck}
              onSelectTask={select}
              onOpenLesson={id => openLesson(id, true)}
            />
          ) : (
            <div className="panel">
              <p>{initialLesson ? 'Review the lesson below, then choose a check when you are ready.' : 'No practice task is available.'}</p>
            </div>
          )}

          {lesson && (
            <section className="panel lesson space-top" aria-labelledby="lesson-heading">
              <div className="spread lesson-header">
                <div>
                  <p className="eyebrow">READ & CONNECT · ~{estimateReadMinutes(lesson.body)} MIN READ</p>
                  <h2 id="lesson-heading">{lesson.title}</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setLessonHidden(value => !value)}
                  aria-expanded={!lessonHidden}
                >
                  {lessonHidden ? 'Show lesson text' : 'Hide lesson for unaided check'}
                </button>
              </div>

              {lesson.id === 'lesson.current-former' && updatedPolicyLesson && (
                <div className="notice">
                  <p>
                    Archived starter lesson: its monitoring-duration research gap has been addressed by the January 2026 guidance supplied on 2026-11-08. The original lesson remains preserved for history; use the updated module for this scope.
                  </p>
                  <button type="button" onClick={() => openLesson(updatedPolicyLesson.id)}>
                    Read the updated identification module
                  </button>
                </div>
              )}

              {!lessonHidden ? (
                <>
                  <LessonContent body={lesson.body} lessonKey={lesson.id} />
                  <p className="tiny muted space-top">
                    Source references: {lesson.sourceRefs.map(ref => catalog.sources.find(s => s.id === ref)?.title ?? ref).join(' · ')}
                  </p>
                </>
              ) : (
                <p className="small muted">
                  Lesson hidden while you practice from memory. Reopen it anytime after submitting—or use the hint control if you consult it during a response.
                </p>
              )}

              <div className="lesson-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => {
                    const next = lessonTasks[0] ?? tasks.find(t => t.skillIds.some(s => lesson.skillIds.includes(s)));
                    if (next) select(next.id);
                  }}
                >
                  Try a related check
                </button>
              </div>

              {lessonTasks.length > 0 && (
                <nav className="lesson-checks" aria-label="Checks for this lesson">
                  <h3>Checks linked to this lesson ({lessonTasks.length})</h3>
                  <p className="small muted">
                    Reading and guided checks create no attempts or independent evidence. For an unaided check, put the lesson and its feedback aside. Use the hint control if consulting them during your response. Open cases remain pending judgment.
                  </p>
                  <div className="lesson-checks-grid">
                    {lessonTasks.map(t => (
                      <button
                        type="button"
                        key={t.id}
                        className={t.id === selected ? 'selected' : ''}
                        onClick={() => select(t.id)}
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                </nav>
              )}
            </section>
          )}
        </section>
      </div>
    </>
  );
}

function hintStrategy(kind: Task['kind']): string {
  if (kind === 'mc') {
    return 'Read each option skeptically: rule out choices that jump from language background to content ability, skip required screening/documentation steps, or simplify grade-level thinking instead of scaffolding access.';
  }
  if (kind === 'case') {
    return 'Structure your response in four parts: (1) what the available evidence actually shows, (2) what remains unknown, (3) both the content goal and the language demand, and (4) your next classroom or team step.';
  }
  return 'Recall the core distinction or term in your own words first—name what the evidence supports and one boundary on what it cannot prove.';
}

const PRACTICE_AI_CONSENT_KEY = 'sei.practice-ai-consent.v1';
const PRACTICE_AI_DISCLAIMER =
  'Unofficial AI coaching—your saved answer is unchanged, and this does not count as independent evidence.';

type PracticeFeedbackStatus = {
  available: boolean;
  reason?: string;
  model?: string;
  privacyNotice?: string;
  remainingPracticeRequestsToday?: number;
};

type PracticeFeedbackSentData = {
  kind?: string;
  title?: string;
  prompt: string;
  referenceGuidance?: string | null;
  skills?: string[];
  sources?: ({ title?: string; excerpt?: string } | string)[];
  response: string;
};

type PracticeFeedbackPreview = {
  available: boolean;
  model?: string;
  previewSha256: string;
  sentData: PracticeFeedbackSentData;
  privacyNotice?: string;
};

type PracticeFeedbackResult = {
  verdict: PracticeVerdict;
  feedback: string;
  nextStep: string;
  model?: string;
  warning?: string;
};

type PracticeCoachingState = {
  verdict: PracticeVerdict;
  feedback: string;
  nextStep: string;
  model?: string;
  warning?: string;
};

const FOLLOWUP_STARTERS = [
  'Why does this distinction matter in class?',
  'Give me a concrete classroom example',
  'How is this different from a common misconception?',
] as const;

type PracticePreviewState = {
  key: string;
  value?: PracticeFeedbackPreview;
  error?: string;
};

const verdictBadgeTone: Record<PracticeVerdict, 'green' | 'amber' | 'clay'> = {
  on_track: 'green',
  close: 'amber',
  needs_work: 'clay',
};

function isPracticeVerdict(value: unknown): value is PracticeVerdict {
  return value === 'on_track' || value === 'close' || value === 'needs_work';
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'The request could not be completed.';
}

function practicePreviewKey(taskId: string, taskVersion: string | number, response: string): string {
  return JSON.stringify([taskId, String(taskVersion), response]);
}

function formatSkillsAndSources(sentData: PracticeFeedbackSentData): string {
  const skills = Array.isArray(sentData.skills) ? sentData.skills : [];
  const sources = Array.isArray(sentData.sources) ? sentData.sources : [];
  const skillsLine = `Skills: ${skills.length > 0 ? skills.join(', ') : 'None'}`;
  const sourcesText =
    sources.length > 0
      ? sources
          .map(source =>
            typeof source === 'string'
              ? `- ${source}`
              : `- ${source.title ?? 'Source'}${source.excerpt ? `: ${source.excerpt}` : ''}`,
          )
          .join('\n')
      : 'None';
  return `${skillsLine}\nSources:\n${sourcesText}`;
}

async function timedPracticeCheck<T>(request: (waiting: () => boolean) => Promise<T>): Promise<T> {
  let waiting = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request(() => waiting),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          waiting = false;
          reject(new Error('The AI coaching request timed out. Review the reference notes yourself.'));
        }, 55_000);
      }),
    ]);
  } finally {
    waiting = false;
    clearTimeout(timer);
  }
}

function feedbackTone(feedback: unknown): 'correct' | 'incorrect' | 'review' {
  if (typeof feedback === 'object' && feedback !== null && 'status' in feedback) {
    const status = String((feedback as { status?: string }).status ?? '');
    if (status === 'correct') return 'correct';
    if (status === 'incorrect') return 'incorrect';
  }
  return 'review';
}

function feedbackStatusValue(feedback: unknown): string {
  if (typeof feedback === 'object' && feedback !== null && 'status' in feedback) {
    return String((feedback as { status?: unknown }).status ?? '');
  }
  return '';
}

function needsReviewCoaching(feedback: unknown): boolean {
  const status = feedbackStatusValue(feedback);
  return status === 'needs_review' || status === 'pending_review';
}

function feedbackStatusLabel(status: string): string {
  if (status === 'correct') return 'Correct';
  if (status === 'incorrect') return 'Not quite — review feedback';
  if (status === 'needs_review' || status === 'pending_review') return 'Saved for review';
  return status.replaceAll('_', ' ');
}

function PracticeCard({
  task,
  catalog,
  state,
  refresh,
  nextCheck,
  onSelectTask,
  onOpenLesson,
}: {
  task: Task;
  catalog: Catalog;
  state: StudyState;
  refresh: () => Promise<void>;
  nextCheck?: Task;
  onSelectTask: (id: string) => void;
  onOpenLesson: (lessonId: string) => void;
}) {
  const navigation = useDraftNavigation();
  const draft = useVersionedDraft<PracticeDraft>({
    taskId: task.id,
    taskVersion: task.version,
    initial: { response: '', hintCount: 0, assistance: [], startedAt: new Date().toISOString() },
    decode: readPracticeDraft,
    recoveredText: 'Draft recovered from this device.',
    emptyText: 'No draft yet.',
    savedText: 'Draft saved on this device.',
  });
  const { response: answer, hintCount: hints, parentAttemptId } = draft.data;
  const aiEligibleTask = task.kind === 'short' || task.kind === 'case';
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<unknown>(null);
  const [submittedResponse, setSubmittedResponse] = useState('');
  const [aiStatus, setAiStatus] = useState<PracticeFeedbackStatus | null>(null);
  const [aiConsent, setAiConsent] = useState(() => {
    try {
      return sessionStorage.getItem(PRACTICE_AI_CONSENT_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [previewOpen, setPreviewOpen] = useState(false);
  const [preview, setPreview] = useState<PracticePreviewState | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiCoaching, setAiCoaching] = useState<PracticeCoachingState | null>(null);
  const [followupMessages, setFollowupMessages] = useState<PracticeFollowupTurn[]>([]);
  const [followupInput, setFollowupInput] = useState('');
  const [followupBusy, setFollowupBusy] = useState(false);
  const [followupError, setFollowupError] = useState('');
  const [followupConsentVisible, setFollowupConsentVisible] = useState(false);
  const submission = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);
  const coachingRequestId = useRef(0);
  const followupRequestId = useRef(0);
  const previewRef = useRef<PracticePreviewState | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const needsAiStatus = (aiEligibleTask || feedback !== null) && aiStatus === null;

  useEffect(() => {
    if (!needsAiStatus) return;
    let cancelled = false;
    void api<Partial<PracticeFeedbackStatus>>('/practice-feedback/status')
      .then(result => {
        if (cancelled) return;
        if (result && result.available === true) {
          setAiStatus({
            available: true,
            reason: typeof result.reason === 'string' ? result.reason : '',
            model: typeof result.model === 'string' ? result.model : '',
            privacyNotice: typeof result.privacyNotice === 'string' ? result.privacyNotice : '',
            remainingPracticeRequestsToday:
              typeof result.remainingPracticeRequestsToday === 'number'
                ? result.remainingPracticeRequestsToday
                : undefined,
          });
        } else {
          setAiStatus({
            available: false,
            reason: typeof result?.reason === 'string' ? result.reason : '',
          });
        }
      })
      .catch(() => {
        if (!cancelled) setAiStatus({ available: false, reason: '' });
      });
    return () => {
      cancelled = true;
    };
  }, [needsAiStatus, task.id, task.version]);

  useEffect(() => {
    if (feedback !== null && aiStatus?.available && !aiConsent) {
      setFollowupConsentVisible(true);
    }
  }, [feedback, aiStatus?.available, aiConsent]);

  useEffect(() => {
    if (previewOpen && !answer.trim()) setPreviewOpen(false);
  }, [previewOpen, answer]);

  useEffect(() => {
    if (!previewOpen || !aiEligibleTask || !aiStatus?.available || !answer.trim()) return;
    const key = practicePreviewKey(task.id, task.version, answer);
    if (previewRef.current?.key === key && previewRef.current.value) return;
    let cancelled = false;
    const pendingPreview = { key };
    previewRef.current = pendingPreview;
    setPreview(pendingPreview);
    void timedPracticeCheck(() =>
      api<PracticeFeedbackPreview>('/practice-feedback/preview', 'POST', {
        taskId: task.id,
        taskVersion: task.version,
        response: answer,
      }),
    )
      .then(value => {
        if (cancelled) return;
        const resolved = { key, value };
        previewRef.current = resolved;
        setPreview(resolved);
      })
      .catch(cause => {
        if (cancelled) return;
        const failed = { key, error: errorMessage(cause) };
        previewRef.current = failed;
        setPreview(failed);
      });
    return () => {
      cancelled = true;
    };
  }, [previewOpen, aiEligibleTask, aiStatus?.available, task.id, task.version, answer]);

  useEffect(
    () =>
      navigation.register({
        flush: async () => {
          if (submission.current) await submission.current;
        },
        dirty: () => submission.current !== null,
      }),
    [navigation.register],
  );

  const save = () => {
    void draft.flush().catch(() => {});
  };

  const resetFollowup = () => {
    followupRequestId.current++;
    setFollowupMessages([]);
    setFollowupInput('');
    setFollowupError('');
    setFollowupBusy(false);
    setFollowupConsentVisible(false);
  };

  const updateAiConsent = (consent: boolean) => {
    try {
      sessionStorage.setItem(PRACTICE_AI_CONSENT_KEY, String(consent));
      setAiConsent(consent);
      setFollowupError('');
    } catch {
      setAiConsent(false);
      const msg = 'Session consent could not be saved.';
      setAiError(msg);
      setFollowupError(msg);
    }
  };

  const sendFollowup = async (questionOverride?: string) => {
    const trimmedQuestion = (questionOverride ?? followupInput).trim();
    if (
      !aiConsent ||
      !aiStatus?.available ||
      followupBusy ||
      !trimmedQuestion ||
      followupMessages.length >= PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGES
    ) {
      return;
    }
    const reqId = ++followupRequestId.current;
    const initialFeedbackText =
      typeof feedback === 'object' && feedback !== null && 'feedback' in feedback && (feedback as { feedback: unknown }).feedback != null
        ? String((feedback as { feedback: unknown }).feedback).slice(0, 2000)
        : undefined;
    setFollowupBusy(true);
    setFollowupError('');
    try {
      const result = await timedPracticeCheck(async waiting => {
        const res = await api<Partial<PracticeFollowupResult>>('/practice-feedback/followup', 'POST', {
          taskId: task.id,
          taskVersion: task.version,
          submittedAnswer: submittedResponse || answer,
          ...(initialFeedbackText !== undefined ? { initialFeedback: initialFeedbackText } : {}),
          ...(aiCoaching
            ? {
                initialCoaching: {
                  verdict: aiCoaching.verdict,
                  feedback: aiCoaching.feedback,
                  nextStep: aiCoaching.nextStep,
                },
              }
            : {}),
          history: followupMessages,
          question: trimmedQuestion,
          consent: true,
        });
        if (!waiting() || !mounted.current || reqId !== followupRequestId.current) {
          throw new Error('The AI follow-up request was cancelled.');
        }
        if (!res || typeof res.reply !== 'string' || !res.reply.trim()) {
          throw new Error('The AI follow-up response could not be validated. Review the reference notes yourself.');
        }
        return res as PracticeFollowupResult;
      });
      if (!mounted.current || reqId !== followupRequestId.current) return;
      setFollowupMessages(prev => [
        ...prev,
        { role: 'user', content: trimmedQuestion },
        { role: 'assistant', content: result.reply.trim() },
      ]);
      setFollowupInput('');
    } catch (cause) {
      if (!mounted.current || reqId !== followupRequestId.current) return;
      setFollowupError(errorMessage(cause));
    } finally {
      if (mounted.current && reqId === followupRequestId.current) {
        setFollowupBusy(false);
      }
    }
  };

  const requestAiCoaching = async (submittedAnswer: string) => {
    if (!aiEligibleTask || !aiStatus?.available || !submittedAnswer.trim()) return;
    const reqId = ++coachingRequestId.current;
    setAiLoading(true);
    setAiError('');
    setAiCoaching(null);
    try {
      const result = await timedPracticeCheck(async waiting => {
        const payload = { taskId: task.id, taskVersion: task.version, response: submittedAnswer };
        const shown = await api<PracticeFeedbackPreview>('/practice-feedback/preview', 'POST', payload);
        if (!waiting() || !mounted.current || reqId !== coachingRequestId.current) {
          throw new Error('The AI coaching request was cancelled.');
        }
        if (
          !shown.available ||
          typeof shown.previewSha256 !== 'string' ||
          !shown.previewSha256 ||
          shown.sentData?.response !== submittedAnswer
        ) {
          throw new Error('The AI preview could not be validated. Review the reference notes yourself.');
        }
        const key = practicePreviewKey(task.id, task.version, submittedAnswer);
        const resolvedPreview = { key, value: shown };
        previewRef.current = resolvedPreview;
        setPreview(resolvedPreview);

        const res = await api<PracticeFeedbackResult>('/practice-feedback', 'POST', {
          ...payload,
          previewSha256: shown.previewSha256,
          consent: true,
        });
        if (!waiting() || !mounted.current || reqId !== coachingRequestId.current) {
          throw new Error('The AI coaching request was cancelled.');
        }
        if (
          !isPracticeVerdict(res.verdict) ||
          typeof res.feedback !== 'string' ||
          !res.feedback.trim() ||
          typeof res.nextStep !== 'string' ||
          !res.nextStep.trim()
        ) {
          throw new Error('The AI coaching response could not be validated. Review the reference notes yourself.');
        }
        return res;
      });
      if (!mounted.current || reqId !== coachingRequestId.current) return;
      setAiCoaching({
        verdict: result.verdict,
        feedback: result.feedback.trim(),
        nextStep: result.nextStep.trim(),
        model: typeof result.model === 'string' && result.model.trim() ? result.model.trim() : aiStatus.model || undefined,
        warning: typeof result.warning === 'string' && result.warning.trim() ? result.warning.trim() : undefined,
      });
    } catch (cause) {
      if (!mounted.current || reqId !== coachingRequestId.current) return;
      setAiError(errorMessage(cause));
    } finally {
      if (mounted.current && reqId === coachingRequestId.current) {
        setAiLoading(false);
      }
    }
  };

  const submit = (value = answer) => {
    if (submission.current) return;
    setBusy(true);
    setError('');
    const operation = (async () => {
      try {
        if (value !== draft.latest().response) draft.change(d => ({ ...d, response: value }));
        await draft.flush();
        const current = draft.latest();
        const result = await api<{ attempt: EventRow; judgment?: EventRow }>('/attempts', 'POST', {
          taskId: task.id,
          taskVersion: task.version,
          answer: current.response,
          hintCount: current.hintCount,
          assistance: [...current.assistance, ...(current.hintCount ? ['study_hint'] : [])],
          parentAttemptId: current.parentAttemptId,
          startedAt: current.startedAt,
        });
        const resolvedFeedback = result.judgment?.result ?? { status: 'needs_review', feedback: 'Response preserved for review.' };
        coachingRequestId.current++;
        setAiCoaching(null);
        setAiError('');
        setAiLoading(false);
        resetFollowup();
        setSubmittedResponse(current.response);
        setFeedback(resolvedFeedback);
        draft.change(d => ({ ...d, parentAttemptId: result.attempt.id }));
        await draft.flush();
        await refresh();
        if (
          aiEligibleTask &&
          aiStatus?.available &&
          aiConsent &&
          current.response.trim() !== "I don't know" &&
          needsReviewCoaching(resolvedFeedback)
        ) {
          void requestAiCoaching(current.response);
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    })();
    submission.current = operation;
    void operation.finally(() => {
      if (submission.current === operation) submission.current = null;
    });
  };

  const freshRetest = async () => {
    setError('');
    try {
      await draft.flush();
      const previous = state.attempts.filter(a => a.taskId === task.id).at(-1);
      draft.change({
        response: '',
        hintCount: 0,
        assistance: [],
        parentAttemptId: previous?.id ?? parentAttemptId,
        startedAt: new Date().toISOString(),
      });
      coachingRequestId.current++;
      setFeedback(null);
      setSubmittedResponse('');
      setAiCoaching(null);
      setAiError('');
      setAiLoading(false);
      resetFollowup();
      setPreviewOpen(false);
      previewRef.current = null;
      setPreview(null);
      await draft.flush();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const prerequisites = catalog.prerequisites.filter(e => task.skillIds.includes(e.toSkillId));
  const skillTitles = task.skillIds.map(id => catalog.skills.find(s => s.id === id)?.title ?? id);
  const sourceTitles = task.sourceRefs.map(id => catalog.sources.find(s => s.id === id)?.title ?? id);
  const connectedLesson = typeof task.lessonId === 'string'
    ? catalog.lessons.find(l => l.id === task.lessonId)
    : undefined;
  const tone = feedbackTone(feedback);
  const currentPreviewKey = practicePreviewKey(task.id, task.version, answer);
  const activePreview = preview?.key === currentPreviewKey ? preview : null;
  const canOfferAiCoaching =
    aiEligibleTask &&
    feedback !== null &&
    needsReviewCoaching(feedback) &&
    submittedResponse.trim() !== "I don't know" &&
    submittedResponse.trim().length > 0;

  return (
    <>
      <article className="panel practice-card">
        <div className="spread">
          <span className="eyebrow">
            {task.kind === 'mc'
              ? 'CHOOSE & REASON'
              : task.kind === 'case'
                ? 'APPLY IN A NEW CONTEXT'
                : 'RETRIEVE WITHOUT CUES'}
          </span>
          <Badge value={task.reviewState} />
        </div>
        <h2>{task.title}</h2>
        {skillTitles.length > 0 && (
          <p className="tiny muted task-skill-line">
            Skill focus: {skillTitles.join(' · ')}
            {task.noveltyKind === 'unfamiliar' ? ' · Unfamiliar scenario' : ''}
          </p>
        )}
        <p className="prompt">{task.prompt}</p>
        {task.kind === 'case' && (
          <p className="small muted">
            Applied case: open responses stay pending review rather than auto-scoring on keywords.
          </p>
        )}

        {draft.olderDrafts.length > 0 && (
          <section className="notice older-drafts">
            <h3>Drafts from earlier versions</h3>
            <p>
              These answers belong to a different prompt or identity. They have not been placed in this editor. The saved originals are retained.
            </p>
            {draft.olderDrafts.map((old, index) => (
              <details key={`${old.taskVersion}-${index}`}>
                <summary>Saved draft · version {String(old.taskVersion)}</summary>
                <pre>{printable(old.answer)}</pre>
                <p>{old.reason ?? 'Review the changed prompt before copying.'}</p>
                <button
                  type="button"
                  disabled={!draft.loaded || busy}
                  onClick={() => {
                    const previous = readPracticeDraft(old.answer);
                    if (previous) {
                      draft.change({
                        ...previous,
                        assistance: [...previous.assistance, 'copied_prior_version'],
                        startedAt: new Date().toISOString(),
                      });
                      coachingRequestId.current++;
                      setFeedback(null);
                      setSubmittedResponse('');
                      setAiCoaching(null);
                      setAiError('');
                      setAiLoading(false);
                      resetFollowup();
                    }
                  }}
                >
                  Copy this draft into version {String(task.version)}
                </button>
              </details>
            ))}
          </section>
        )}

        {prerequisites.length > 0 && (
          <details className="recommendation">
            <summary>Helpful background · optional</summary>
            {prerequisites.map(e => {
              const prereqTitle = catalog.skills.find(s => s.id === e.fromSkillId)?.title ?? e.fromSkillId;
              const prereqReadiness = getReadiness(
                e.fromSkillId,
                catalog,
                state.attempts,
                state.judgments,
                state.evidenceEvents,
                state.taskVersions,
              );
              const prereqCandidates = catalog.tasks.filter(
                t =>
                  t.id !== task.id
                  && t.kind !== 'writing'
                  && ['source_checked', 'human_reviewed'].includes(t.reviewState)
                  && t.skillIds.includes(e.fromSkillId),
              );
              const prereqTask =
                prereqCandidates.find(t => t.skillIds.length === 1 && (t.kind === 'mc' || t.kind === 'short'))
                ?? prereqCandidates.find(t => t.kind === 'mc' || t.kind === 'short')
                ?? prereqCandidates[0];
              return (
                <div key={e.id}>
                  <p>
                    <strong>{prereqTitle}:</strong> <Badge value={prereqReadiness.status} /> {e.rationale}
                  </p>
                  {prereqTask && (
                    <p>
                      <button type="button" onClick={() => onSelectTask(prereqTask.id)}>
                        Practice this foundation →
                      </button>
                    </p>
                  )}
                </div>
              );
            })}
            <p className="small muted">
              You can try this check now without completing the background skills first—use it to see what you already know.
            </p>
          </details>
        )}

        <form
          onSubmit={e => {
            e.preventDefault();
            submit();
          }}
        >
          <fieldset disabled={!draft.loaded || busy}>
            {task.options?.length ? (
              <>
                <legend>Your response</legend>
                {task.options.map(o => (
                  <label className={`choice ${answer === o.id ? 'chosen' : ''}`} key={o.id}>
                    <input
                      type="radio"
                      name={`answer-${task.id}`}
                      value={o.id}
                      checked={answer === o.id}
                      onChange={() => {
                        draft.change(d => ({ ...d, response: o.id }));
                        setFeedback(null);
                        setSubmittedResponse('');
                        resetFollowup();
                      }}
                    />
                    <span>
                      <strong>{o.id.toUpperCase()}</strong> {o.text}
                    </span>
                  </label>
                ))}
              </>
            ) : (
              <>
                <label htmlFor="practice-answer">Your response</label>
                <textarea
                  id="practice-answer"
                  rows={task.kind === 'case' ? 10 : 5}
                  value={answer}
                  onChange={e => {
                    draft.change(d => ({ ...d, response: e.target.value }));
                    coachingRequestId.current++;
                    setFeedback(null);
                    setSubmittedResponse('');
                    setAiCoaching(null);
                    setAiError('');
                    setAiLoading(false);
                    resetFollowup();
                  }}
                  placeholder={
                    task.kind === 'case'
                      ? 'Name what the evidence shows, what remains unknown, the content & language goals, and your next step…'
                      : 'Explain what you would decide and why…'
                  }
                />
              </>
            )}

            {aiEligibleTask && aiStatus?.available && (
              <div className="practice-ai-bar">
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={aiConsent}
                    disabled={aiLoading}
                    onChange={event => updateAiConsent(event.target.checked)}
                  />
                  Use AI coaching for short &amp; case responses this session
                </label>
                <p className="tiny muted">
                  {aiStatus.privacyNotice || PRACTICE_AI_PRIVACY_NOTICE}
                </p>
                <details
                  open={previewOpen}
                  onToggle={event => {
                    const opened = event.currentTarget.open;
                    if (!answer.trim()) {
                      event.currentTarget.open = false;
                      setPreviewOpen(false);
                    } else {
                      setPreviewOpen(opened);
                    }
                  }}
                >
                  <summary
                    aria-disabled={!answer.trim()}
                    onClick={event => {
                      if (!answer.trim()) event.preventDefault();
                    }}
                  >
                    Show exactly what will be sent
                  </summary>
                  {previewOpen && Boolean(answer.trim()) && (
                    <div>
                      {activePreview?.value ? (
                        <>
                          <h3>Task prompt</h3>
                          <pre aria-label="Preview task prompt">{activePreview.value.sentData.prompt}</pre>
                          <h3>Skills &amp; sources</h3>
                          <pre aria-label="Preview skills and sources">
                            {formatSkillsAndSources(activePreview.value.sentData)}
                          </pre>
                          <h3>Reference guidance</h3>
                          <pre aria-label="Preview reference guidance">
                            {feedback !== null
                              ? activePreview.value.sentData.referenceGuidance || '(No bounded answer key for this open check.)'
                              : '[Reference guidance — held until after you submit]'}
                          </pre>
                          <h3>Your response</h3>
                          <pre aria-label="Preview response">{activePreview.value.sentData.response}</pre>
                        </>
                      ) : activePreview?.error ? (
                        <p role="alert" className="error">
                          {activePreview.error}
                        </p>
                      ) : (
                        <p className="small muted" aria-live="polite">
                          Loading preview…
                        </p>
                      )}
                    </div>
                  )}
                </details>
              </div>
            )}

            <div className="button-row">
              <button className="primary" type="submit" disabled={!answer.trim()}>
                {busy ? 'Preserving response…' : parentAttemptId ? 'Submit a revision' : 'Submit response'}
              </button>
              <button type="button" onClick={() => submit("I don't know")}>
                I don't know yet
              </button>
              <button
                type="button"
                onClick={() => {
                  draft.change(d => ({ ...d, hintCount: d.hintCount + 1 }));
                  save();
                }}
              >
                Use a hint
              </button>
            </div>
          </fieldset>

          {hints > 0 && (
            <aside className="notice hint-box">
              <strong>Hint used · {hints}</strong>
              <p>{hintStrategy(task.kind)}</p>
              {skillTitles.length > 0 && (
                <p className="small">
                  <strong>Target skill:</strong> {skillTitles.join('; ')}
                </p>
              )}
              {sourceTitles.length > 0 && (
                <p className="small">
                  <strong>Grounded in:</strong> {sourceTitles.join('; ')}
                </p>
              )}
              {connectedLesson && (
                <p className="small">
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => onOpenLesson(connectedLesson.id)}
                  >
                    Open connected lesson: {connectedLesson.title}
                  </button>
                </p>
              )}
              <p className="small muted">
                This response stays marked as hint-assisted and will not count as independent evidence.
              </p>
            </aside>
          )}

          <div className="spread small muted">
            <span role="status">{draft.status}</span>
            <button type="button" className="text-button" disabled={!draft.loaded || busy} onClick={save}>
              Save draft now
            </button>
          </div>
        </form>

        {(error || draft.error) && (
          <p className="error" role="alert">
            {error || draft.error}
          </p>
        )}

        {feedback !== null && (
          <section className={`feedback feedback-${tone}`} aria-live="polite">
            <div className="spread">
              <h3>What this response shows</h3>
              {typeof feedback === 'object' && feedback !== null && 'status' in feedback && (
                <span className={`badge ${tone === 'correct' ? 'green' : tone === 'incorrect' ? 'clay' : 'amber'}`}>
                  {feedbackStatusLabel(String((feedback as { status?: string }).status ?? 'recorded'))}
                </span>
              )}
            </div>
            {typeof feedback === 'object' && feedback !== null && 'feedback' in feedback ? (
              <p>{String((feedback as { feedback: unknown }).feedback)}</p>
            ) : (
              <pre>{printable(feedback)}</pre>
            )}
            <p className="small muted">
              Your answer is preserved as written. Correcting an answer right after seeing feedback is great practice, though it does not count as a fresh independent observation.
            </p>
            {aiEligibleTask && aiLoading && (
              <div className="practice-ai-coaching">
                <p className="small muted" aria-live="polite">
                  Getting provisional AI coaching from DeepSeek…
                </p>
              </div>
            )}
            {aiEligibleTask && !aiLoading && aiCoaching && (
              <div className="practice-ai-coaching">
                <div className="spread">
                  <h4>Provisional AI coaching</h4>
                  <span className={`badge ${verdictBadgeTone[aiCoaching.verdict]}`}>
                    {PRACTICE_VERDICT_LABELS[aiCoaching.verdict]}
                  </span>
                </div>
                <p>{aiCoaching.feedback}</p>
                <p className="practice-ai-next">
                  <strong>Next step:</strong> {aiCoaching.nextStep}
                </p>
                <p className="tiny muted">{PRACTICE_AI_DISCLAIMER}</p>
              </div>
            )}
            {canOfferAiCoaching && !aiLoading && !aiCoaching && aiStatus?.available && (
              <div className="practice-ai-coaching">
                {aiError && (
                  <p className="error" role="alert">
                    {aiError}
                  </p>
                )}
                {aiConsent ? (
                  <div className="button-row">
                    <button type="button" onClick={() => void requestAiCoaching(submittedResponse)}>
                      Get provisional AI coaching
                    </button>
                  </div>
                ) : (
                  <>
                    <p className="small muted">
                      Turn on session AI coaching above, or click below to consent and check this response:
                    </p>
                    <div className="button-row">
                      <button type="button" onClick={() => void requestAiCoaching(submittedResponse)}>
                        Consent &amp; get AI coaching
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {canOfferAiCoaching && !aiLoading && !aiCoaching && aiStatus && !aiStatus.available && aiStatus.reason && (
              <p className="tiny muted">{aiStatus.reason}</p>
            )}
            {aiStatus?.available && (
              <div className="practice-followup">
                <h4>Talk this through with AI</h4>
                <p className="small muted">
                  Ask a follow-up question—DeepSeek has this check, your response, the connected lesson, and the official sources in view.
                </p>

                {followupMessages.length > 0 && (
                  <div className="followup-thread">
                    {followupMessages.map((msg, index) => (
                      <div
                        key={`${index}-${msg.role}`}
                        className={`followup-msg ${msg.role === 'user' ? 'followup-user' : 'followup-assistant'}`}
                      >
                        <span className="followup-role">{msg.role === 'user' ? 'You' : 'AI study partner'}</span>
                        <p className="followup-content">{msg.content}</p>
                      </div>
                    ))}
                  </div>
                )}

                {followupMessages.length === 0 && !followupBusy && (
                  <div className="followup-chips">
                    {FOLLOWUP_STARTERS.map(starter => (
                      <button
                        key={starter}
                        type="button"
                        className="followup-chip"
                        onClick={() => {
                          setFollowupInput(starter);
                          if (aiConsent) {
                            void sendFollowup(starter);
                          }
                        }}
                      >
                        {starter}
                      </button>
                    ))}
                  </div>
                )}

                {followupMessages.length < PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGES ? (
                  <div className="followup-form">
                    {(!aiConsent || followupConsentVisible) && (
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={aiConsent}
                          disabled={followupBusy}
                          onChange={event => updateAiConsent(event.target.checked)}
                        />
                        I consent to send this check, my response, lesson context, and follow-up questions to DeepSeek this session.
                      </label>
                    )}
                    <label htmlFor="practice-followup-input" className="small">
                      Ask a follow-up question
                    </label>
                    <textarea
                      id="practice-followup-input"
                      rows={2}
                      maxLength={PRACTICE_FOLLOWUP_MAX_QUESTION_CHARS}
                      value={followupInput}
                      disabled={followupBusy}
                      onChange={e => setFollowupInput(e.target.value)}
                      onKeyDown={e => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && aiConsent && !followupBusy && followupInput.trim()) {
                          e.preventDefault();
                          void sendFollowup();
                        }
                      }}
                      placeholder="Ask why, request an example, or test a 'what if' scenario…"
                    />
                    <div className="followup-actions">
                      <button
                        type="button"
                        disabled={!aiConsent || followupBusy || !followupInput.trim()}
                        onClick={() => void sendFollowup()}
                      >
                        {followupBusy ? 'Thinking…' : 'Ask follow-up'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="small muted">
                    Follow-up limit reached for this check—review the lesson or move to the next check.
                  </p>
                )}

                {followupError && (
                  <p className="error" role="alert">
                    {followupError}
                  </p>
                )}

                <details className="tiny-details">
                  <summary>Privacy &amp; context sent</summary>
                  <p className="tiny muted">
                    {aiStatus.privacyNotice || PRACTICE_AI_PRIVACY_NOTICE} Includes this check, your submitted response, initial feedback, the connected lesson excerpt, official source excerpts, and your follow-up questions in this thread.
                  </p>
                </details>

                <p className="tiny muted followup-disclaimer">
                  Unofficial AI study chat—stays only in this view and never counts as independent evidence.
                </p>
              </div>
            )}
            <div className="button-row">
              {nextCheck && (
                <button type="button" className="primary" onClick={() => onSelectTask(nextCheck.id)}>
                  Next check: {nextCheck.title} →
                </button>
              )}
              {connectedLesson && (
                <button type="button" onClick={() => onOpenLesson(connectedLesson.id)}>
                  Review lesson
                </button>
              )}
            </div>
          </section>
        )}

        {(parentAttemptId || state.attempts.some(a => a.taskId === task.id)) && (
          <section className="notice">
            <h3>Return for an independent retest</h3>
            <p>
              Wait at least 24 hours after your last attempt on this topic family before starting a blank retest. Only unaided attempts started after the 24-hour cooldown can count as independent evidence.
            </p>
            <button type="button" disabled={!draft.loaded || busy} onClick={() => void freshRetest()}>
              Start fresh retest
            </button>
          </section>
        )}

        <details className="space-top">
          <summary>Task provenance & review status</summary>
          <p className="tiny muted">
            {task.id} · version {String(task.version)} · review state: {task.reviewState.replaceAll('_', ' ')}
            {task.reviewState === 'source_checked' ? ' (model-assisted source check, not human validated)' : ''}
            <br />
            Question family: {task.familyId} · Novelty: {task.noveltyKind}
            <br />
            Sources: {sourceTitles.join(' · ')}
          </p>
        </details>
      </article>

      <h2 className="space-top">Your attempts on this check</h2>
      <AnswerHistory state={state} taskId={task.id} catalog={catalog} />
    </>
  );
}
