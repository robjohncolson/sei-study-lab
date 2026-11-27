import { useEffect, useRef, useState } from 'react';
import { hasMentorQuote } from '../../../packages/shared/src/study-estimate';
import { api, printable } from './api';
import { AiFeedback } from './AiFeedback';
import { AnswerHistory, Badge, PageHeading } from './App';
import { useDraftNavigation, useVersionedDraft } from './DraftNavigation';
import type { Catalog, EventRow, StudyState, Task } from './types';

type WritingDraft = {
  mentorTextId: string;
  mentorTextVersion: string | number;
  mentorTextHash: string;
  rubricVersionId: string | null;
  parts: Record<string, string>;
  plannedMinutes: number;
  parentAttemptId?: string;
  startedAt: string;
  assistance: string[];
};

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function Writing({
  catalog,
  state,
  refresh,
  initialTaskId = '',
  initialPartId,
  hosted = false,
}: {
  catalog: Catalog;
  state: StudyState;
  refresh: () => Promise<void>;
  initialTaskId?: string;
  initialPartId?: string;
  hosted?: boolean;
}) {
  const navigation = useDraftNavigation();
  const tasks = catalog.tasks.filter(t => t.kind === 'writing');
  const [selected, setSelected] = useState(initialTaskId || tasks[0]?.id || '');
  const task = tasks.find(t => t.id === selected);

  return (
    <>
      <PageHeading
        eyebrow="ONE TEXT · FIVE CONNECTED PARTS"
        title="Think like a teacher. Write the reasoning."
        text="This is derived practice using authored mentor texts. The official public sample supplies Part I only; these five prompts are original practice exercises, not official exam prompts."
      />
      <label htmlFor="writing-task">Practice text and task</label>
      <select
        className="writing-picker"
        id="writing-task"
        value={selected}
        onChange={e => {
          const id = e.target.value;
          void navigation.leave(() => setSelected(id));
        }}
      >
        {tasks.map(t => (
          <option key={t.id} value={t.id}>
            {catalog.mentorTexts.find(m => m.id === t.mentorTextId)?.title ?? t.title}
          </option>
        ))}
      </select>
      {task ? (
        <WritingSession
          key={`${task.id}@${task.version}`}
          task={task}
          catalog={catalog}
          state={state}
          refresh={refresh}
          initialPartId={selected === initialTaskId ? initialPartId : undefined}
          hosted={hosted}
        />
      ) : (
        <section className="panel">
          <h2>Writing scaffold pending</h2>
          <p>No reviewed writing task is available in this catalog.</p>
        </section>
      )}
    </>
  );
}

function WritingSession({
  task,
  catalog,
  state,
  refresh,
  initialPartId,
  hosted,
}: {
  task: Task;
  catalog: Catalog;
  state: StudyState;
  refresh: () => Promise<void>;
  initialPartId?: string;
  hosted: boolean;
}) {
  const navigation = useDraftNavigation();
  const mentor = catalog.mentorTexts.find(m => m.id === task.mentorTextId);
  const rubric = catalog.rubrics.find(r => r.id === task.rubricVersionId || `${r.id}@${r.version}` === task.rubricVersionId);
  const parts = task.parts ?? [];

  const initial: WritingDraft = {
    mentorTextId: mentor?.id ?? '',
    mentorTextVersion: mentor?.version ?? '',
    mentorTextHash: mentor?.sha256 ?? '',
    rubricVersionId: task.rubricVersionId ?? null,
    parts: Object.fromEntries(parts.map(p => [p.id, ''])),
    plannedMinutes: 60,
    startedAt: new Date().toISOString(),
    assistance: [],
  };

  const decode = (value: unknown): WritingDraft | null => {
    if (!value || typeof value !== 'object') return null;
    const d = value as Partial<WritingDraft>;
    if (
      !d.parts ||
      d.mentorTextId !== mentor?.id ||
      String(d.mentorTextVersion) !== String(mentor?.version) ||
      d.mentorTextHash !== mentor?.sha256 ||
      d.rubricVersionId !== task.rubricVersionId
    ) {
      return null;
    }
    return { ...initial, ...d, parts: { ...initial.parts, ...d.parts }, assistance: d.assistance ?? [] };
  };

  const draft = useVersionedDraft<WritingDraft>({
    taskId: task.id,
    taskVersion: task.version,
    initial,
    decode,
    recoveredText: 'Draft recovered with the same mentor text and task version.',
    emptyText: 'Ready to begin.',
    savedText: 'All five parts saved on this device.',
  });

  const { parts: answers, plannedMinutes: minutes, parentAttemptId } = draft.data;
  const [partId, setPartId] = useState(parts.find(p => p.id === initialPartId)?.id ?? parts[0]?.id ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [timerRunning, setTimerRunning] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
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

  useEffect(() => {
    if (!timerRunning) return;
    const interval = setInterval(() => setElapsedSeconds(prev => prev + 1), 1000);
    return () => clearInterval(interval);
  }, [timerRunning]);

  const save = () => {
    void draft.flush().catch(() => {});
  };

  const submit = () => {
    if (submission.current) return;
    setBusy(true);
    setError('');
    const operation = (async () => {
      try {
        await draft.flush();
        const payload = draft.latest();
        const response = await api<{ attempt: EventRow }>('/attempts', 'POST', {
          taskId: task.id,
          taskVersion: task.version,
          answer: payload,
          hintCount: 0,
          assistance: payload.assistance,
          parentAttemptId: payload.parentAttemptId,
          startedAt: payload.startedAt,
        });
        draft.change(d => ({ ...d, parentAttemptId: response.attempt.id }));
        await draft.flush();
        await refresh();
        setSubmitted(true);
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

  const latestAttempt = state.attempts.findLast(
    attempt => attempt.taskId === task.id && String(attempt.taskVersion) === String(task.version),
  );
  const currentIndex = Math.max(0, parts.findIndex(p => p.id === partId));
  const current = parts[currentIndex];
  const currentText = current ? answers[current.id] ?? '' : '';
  const currentWordCount = countWords(currentText);
  const currentHasQuote = !!mentor && hasMentorQuote(currentText, mentor.text);
  const count = countWords(Object.values(answers).join(' '));
  const plannedSeconds = Math.max(5, Number.isFinite(minutes) ? minutes : 60) * 60;
  const overTime = elapsedSeconds > plannedSeconds;

  return (
    <>
      {draft.olderDrafts.length > 0 && (
        <section className="notice older-drafts">
          <h2>Drafts from earlier versions</h2>
          <p>
            The current prompt, mentor text, or rubric differs. These originals remain saved separately and have not been loaded into the current response.
          </p>
          {draft.olderDrafts.map((old, index) => (
            <details key={`${old.taskVersion}-${index}`}>
              <summary>Saved writing · version {String(old.taskVersion)}</summary>
              <pre>{printable(old.answer)}</pre>
              <p>{old.reason ?? 'Compare all five prompts and text/rubric identities before reusing any answer.'}</p>
              <button
                disabled={!draft.loaded || busy}
                onClick={() => {
                  if (old.answer && typeof old.answer === 'object' && 'parts' in old.answer) {
                    const previous = old.answer as Partial<WritingDraft>;
                    draft.change({
                      ...initial,
                      parts: Object.fromEntries(
                        parts.map(p => [p.id, typeof previous.parts?.[p.id] === 'string' ? previous.parts[p.id] : '']),
                      ),
                      plannedMinutes: previous.plannedMinutes ?? 60,
                      parentAttemptId: previous.parentAttemptId,
                      assistance: [...(previous.assistance ?? []), 'copied_prior_version'],
                    });
                    setSubmitted(false);
                  }
                }}
              >
                Copy this writing into version {String(task.version)}
              </button>
              <p className="small">
                Copying explicitly binds a new working draft to the current text/rubric and records assistance; it does not rewrite the saved original.
              </p>
            </details>
          ))}
        </section>
      )}

      <div className="writing-toolbar">
        <Badge value={task.reviewState} />
        <span>{count} words across all parts</span>
        <div className="writing-timer">
          <label htmlFor="minutes">
            Practice time{' '}
            <input
              id="minutes"
              type="number"
              min={5}
              max={480}
              disabled={!draft.loaded || busy}
              value={minutes}
              onChange={e => draft.change(d => ({ ...d, plannedMinutes: Number(e.target.value) }))}
            />{' '}
            min
          </label>
          <span className={`timer-readout ${overTime ? 'over-time' : ''}`} aria-live="off">
            {formatClock(elapsedSeconds)} / {formatClock(plannedSeconds)}
          </span>
          <button type="button" onClick={() => setTimerRunning(running => !running)}>
            {timerRunning ? 'Pause timer' : elapsedSeconds > 0 ? 'Resume timer' : 'Start timer'}
          </button>
          {elapsedSeconds > 0 && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                setTimerRunning(false);
                setElapsedSeconds(0);
              }}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      <div className="writing-layout">
        <aside className="writing-aside">
          <article className="panel mentor">
            <p className="eyebrow">AUTHORED PRACTICE TEXT</p>
            <h2>{mentor?.title ?? 'Text unavailable'}</h2>
            <p className="small muted">
              {mentor?.discipline} · version {String(mentor?.version)}
            </p>
            <div className="prose">{mentor?.text}</div>
            <details>
              <summary>Fixed text identity</summary>
              <code className="hash">
                {mentor?.id}
                <br />
                {mentor?.sha256}
              </code>
              <p className="small">
                Every part and submitted response stays bound to this exact text. Selecting another text opens a separate task and draft.
              </p>
            </details>
          </article>
          {rubric && (
            <article className="panel space-top">
              <h3>Rubric reference</h3>
              <p className="tiny muted">
                {rubric.id} · {rubric.version} · source {rubric.sourceVersionId}
              </p>
              {rubric.criteria.map(c => (
                <details key={c.id}>
                  <summary>{c.title}</summary>
                  <p>{c.text}</p>
                </details>
              ))}
              <details>
                <summary>Holistic scale</summary>
                {Object.entries(rubric.scale).map(([key, text]) => (
                  <p key={key}>
                    <strong>{key}</strong> — {text}
                  </p>
                ))}
              </details>
              <p className="small muted">Criterion feedback is diagnostic. These criteria are not an additive score.</p>
            </article>
          )}
        </aside>

        <section className="panel writing-editor">
          <p className="prompt">{task.prompt}</p>
          <nav className="part-tabs" aria-label="Writing parts">
            {parts.map((p, index) => {
              const text = answers[p.id] ?? '';
              const started = text.trim().length > 0;
              const quoted = started && !!mentor && hasMentorQuote(text, mentor.text);
              return (
                <button
                  type="button"
                  key={p.id}
                  aria-current={partId === p.id ? 'step' : undefined}
                  onClick={() => setPartId(p.id)}
                >
                  <span>Part {index + 1}</span>
                  <small>{quoted ? '✓ Drafted · Quoted' : started ? 'Draft started' : 'Not started'}</small>
                </button>
              );
            })}
          </nav>

          {current && (
            <>
              <h2>{current.title}</h2>
              <p>{current.prompt}</p>
              <div className="spread writing-part-meta">
                <label htmlFor="writing-answer">Your response for {current.title}</label>
                <span className="tiny muted">{currentWordCount} words in this part</span>
              </div>
              <textarea
                id="writing-answer"
                rows={18}
                disabled={!draft.loaded || busy}
                value={currentText}
                onChange={e => {
                  const value = e.target.value;
                  draft.change(d => ({ ...d, parts: { ...d.parts, [current.id]: value } }));
                  setSubmitted(false);
                }}
                placeholder="Connect your instructional choices to evidence from the text and the learner's needs…"
              />
              {mentor && (
                <p className={`quote-hint small ${currentHasQuote ? 'quote-met' : 'muted'}`}>
                  {currentHasQuote
                    ? '✓ Mentor-text quote detected in this part.'
                    : 'Tip: quote a short phrase (3+ words) in "double quotation marks" from the mentor text to ground your instructional choice.'}
                </p>
              )}
              <div className="spread part-stepper">
                <button
                  type="button"
                  disabled={currentIndex === 0}
                  onClick={() => {
                    const prev = parts[currentIndex - 1];
                    if (prev) setPartId(prev.id);
                  }}
                >
                  ← Previous part
                </button>
                <span className="tiny muted">
                  Part {currentIndex + 1} of {parts.length}
                </span>
                <button
                  type="button"
                  disabled={currentIndex >= parts.length - 1}
                  onClick={() => {
                    const next = parts[currentIndex + 1];
                    if (next) setPartId(next.id);
                  }}
                >
                  Next part →
                </button>
              </div>
            </>
          )}

          <div className="spread small muted space-top">
            <span role="status">{draft.status}</span>
            <button disabled={!draft.loaded || busy} className="text-button" onClick={save}>
              Save all parts now
            </button>
          </div>

          <details className="space-top">
            <summary>Task-completion checklist · separate from scoring</summary>
            <ul>
              <li>Ground each decision in a specific quote or detail from this mentor text.</li>
              <li>State both a content goal and a language goal.</li>
              <li>Explain scaffolds that support access while keeping grade-level thinking intact.</li>
              <li>Use assessment evidence without confusing grammar with content knowledge.</li>
              <li>Explain why your choices fit the learner and how you will check learning.</li>
            </ul>
          </details>

          <div className="button-row">
            <button className="primary" disabled={!draft.loaded || busy || count === 0} onClick={submit}>
              {busy ? 'Preserving response…' : parentAttemptId ? 'Preserve a revised submission' : 'Preserve all five parts'}
            </button>
          </div>
          <p className="small muted">
            Preserving locks an immutable snapshot of all five parts so you can track revisions or request feedback—you can keep editing your draft afterward. No model evaluates this writing automatically.{' '}
            {hosted
              ? 'Use manual review or the optional feedback panel below.'
              : 'Use Take it with you for a manual review packet, or the optional feedback panel below.'}
          </p>
          {submitted && (
            <p role="status" className="notice">
              All five parts were preserved together with their text identity. Feedback is pending review.
            </p>
          )}
          {(error || draft.error) && (
            <p role="alert" className="error">
              {error || draft.error}
            </p>
          )}
        </section>
      </div>

      {latestAttempt && (
        <AiFeedback key={latestAttempt.id} attemptId={latestAttempt.id} hosted={hosted} criteria={rubric?.criteria ?? []} refresh={refresh} />
      )}
      <h2 className="space-top">Writing history</h2>
      <AnswerHistory state={state} taskId={task.id} catalog={catalog} />
    </>
  );
}
