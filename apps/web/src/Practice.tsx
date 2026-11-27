import { useEffect, useMemo, useRef, useState } from 'react';
import { getReadiness } from '../../../packages/shared/src/index';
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

function feedbackTone(feedback: unknown): 'correct' | 'incorrect' | 'review' {
  if (typeof feedback === 'object' && feedback !== null && 'status' in feedback) {
    const status = String((feedback as { status?: string }).status ?? '');
    if (status === 'correct') return 'correct';
    if (status === 'incorrect') return 'incorrect';
  }
  return 'review';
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
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<unknown>(null);
  const submission = useRef<Promise<void> | null>(null);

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
        setFeedback(result.judgment?.result ?? { status: 'needs_review', feedback: 'Response preserved for review.' });
        draft.change(d => ({ ...d, parentAttemptId: result.attempt.id }));
        await draft.flush();
        await refresh();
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
      setFeedback(null);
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
                      setFeedback(null);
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
            <legend>Your response</legend>
            {task.options?.length ? (
              task.options.map(o => (
                <label className={`choice ${answer === o.id ? 'chosen' : ''}`} key={o.id}>
                  <input
                    type="radio"
                    name={`answer-${task.id}`}
                    value={o.id}
                    checked={answer === o.id}
                    onChange={() => {
                      draft.change(d => ({ ...d, response: o.id }));
                      setFeedback(null);
                    }}
                  />
                  <span>
                    <strong>{o.id.toUpperCase()}</strong> {o.text}
                  </span>
                </label>
              ))
            ) : (
              <>
                <label htmlFor="practice-answer">Your response</label>
                <textarea
                  id="practice-answer"
                  rows={task.kind === 'case' ? 10 : 5}
                  value={answer}
                  onChange={e => {
                    draft.change(d => ({ ...d, response: e.target.value }));
                    setFeedback(null);
                  }}
                  placeholder={
                    task.kind === 'case'
                      ? 'Name what the evidence shows, what remains unknown, the content & language goals, and your next step…'
                      : 'Explain what you would decide and why…'
                  }
                />
              </>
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
