import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, initializeSession, onSignInRequired, printable, type SessionInfo } from './api';
import { AuthScreen } from './AuthScreen';
import type { Catalog, EventRow, Readiness, StudyState, Task } from './types';
import { Practice } from './Practice';
import { Writing } from './Writing';
import { Standards } from './Standards';
import { SessionPlan } from './SessionPlan';
import { StudyProgress } from './StudyProgress';
import { getSkillFreshness, type StudySlice } from '../../../packages/shared/src/study-estimate';
import { Exchange } from './Exchange';
import { Flashcards } from './Flashcards';
import { getReadiness } from '../../../packages/shared/src/index';
import { useDraftNavigation } from './DraftNavigation';
import { dateLabel } from './date-label';
export { dateLabel } from './date-label';

type View = 'desk' | 'practice' | 'writing' | 'flashcards' | 'evidence' | 'coverage' | 'sources' | 'exchange';

const navigation: { id: View; label: string; mark: string; group: 'study' | 'reference' }[] = [
  { id: 'desk', label: 'Study desk', mark: '01', group: 'study' },
  { id: 'practice', label: 'Learn & practice', mark: '02', group: 'study' },
  { id: 'flashcards', label: 'Flashcards', mark: '03', group: 'study' },
  { id: 'writing', label: 'Writing studio', mark: '04', group: 'study' },
  { id: 'evidence', label: 'Learning evidence', mark: '05', group: 'reference' },
  { id: 'coverage', label: 'Standards map', mark: '06', group: 'reference' },
  { id: 'sources', label: 'Source library', mark: '07', group: 'reference' },
  { id: 'exchange', label: 'Take it with you', mark: '08', group: 'reference' },
];

const badgeHelp: Record<string, string> = {
  source_checked: 'Model-assisted check against official sources; not yet human-reviewed.',
  source_compared: 'Excerpts compared against the recorded official source; not yet human-reviewed.',
  human_reviewed: 'Reviewed directly by a human reviewer.',
  unverified: 'Source could not be verified yet; treat as a research gap.',
  superseded: 'Replaced by a newer source or judgment.',
  draft: 'Working draft; not yet reviewed.',
  needs_recheck: 'A recent miss or updated source means revisit before relying on earlier successes.',
  independent_evidence: 'At least 2 unaided successes from different question families, 24+ hours apart.',
  transfer_evidence: 'Independent evidence including success on an unfamiliar scenario.',
  practicing: 'Some unaided progress recorded, not yet two spaced question families.',
  exposed: 'Tried with hints, assistance, or pending review.',
  unseen: 'No recorded attempts yet.',
  hint_assisted: 'Hints or assistance were used; great for learning, excluded from independent evidence.',
  submitted: 'Submitted without recorded hints.',
  correct: 'Matched the authored answer key.',
  incorrect: 'Did not match the authored answer key; review feedback and revisit later.',
  needs_review: 'Open or unmatched wording preserved for human or optional provisional review.',
  pending_review: 'Waiting for review; never auto-scored on keywords.',
  descriptive_bullet: 'Official descriptive bullet from the MTEL Field 56 framework.',
  integration_referral: 'Objective 0013 refers across objectives 0001–0012 rather than adding a new bullet.',
};

export function statusName(value: string) {
  return value.replaceAll('_', ' ');
}

export function Badge({ value }: { value: string }) {
  const tone =
    value === 'needs_recheck' || value === 'incorrect'
      ? 'clay'
      : value === 'draft' || value === 'unverified' || value === 'hint_assisted' || value === 'needs_review' || value === 'pending_review'
        ? 'amber'
        : value.includes('evidence') || value === 'source_checked' || value === 'source_compared' || value === 'human_reviewed' || value === 'correct'
          ? 'green'
          : '';
  return (
    <span className={`badge ${tone}`} title={badgeHelp[value]}>
      {statusName(value)}
    </span>
  );
}

function FormattedAnswer({ answer, task }: { answer: unknown; task?: Task }) {
  if (typeof answer === 'string') {
    const matchedOption = task?.options?.find(o => o.id === answer);
    if (matchedOption) {
      return (
        <p className="history-answer">
          <strong>{matchedOption.id.toUpperCase()}.</strong> {matchedOption.text}
        </p>
      );
    }
    return <p className="history-answer prose">{answer}</p>;
  }
  if (answer && typeof answer === 'object' && 'parts' in answer && typeof (answer as { parts?: unknown }).parts === 'object' && (answer as { parts?: unknown }).parts !== null) {
    const partsRecord = (answer as { parts: Record<string, unknown> }).parts;
    const entries = Object.entries(partsRecord);
    return (
      <div className="history-writing-parts">
        {entries.map(([partId, text], index) => {
          const partMeta = task?.parts?.find(p => p.id === partId);
          const content = typeof text === 'string' ? text.trim() : '';
          return (
            <div key={partId} className="history-writing-part">
              <strong>Part {index + 1}{partMeta ? `: ${partMeta.title}` : ''}</strong>
              <p className="prose small">{content || '(Blank)'}</p>
            </div>
          );
        })}
      </div>
    );
  }
  return <pre>{printable(answer)}</pre>;
}

function FormattedJudgment({ judgment, superseded = false }: { judgment: EventRow; superseded?: boolean }) {
  const raw = (judgment.result ?? judgment.resultJson ?? judgment) as Record<string, unknown>;
  const status = typeof raw.status === 'string' ? raw.status : undefined;
  const feedback = typeof raw.feedback === 'string' ? raw.feedback : undefined;
  const reason = typeof raw.reason === 'string' ? raw.reason : undefined;
  const provisional = raw.provisional === true;
  const holistic = raw.holisticScore !== undefined && raw.holisticScore !== null ? String(raw.holisticScore) : undefined;
  const criteriaFeedback = Array.isArray(raw.criteriaFeedback)
    ? (raw.criteriaFeedback as { criterionId?: string; comment?: string }[])
    : undefined;
  const hasStructuredText = !!(feedback || reason || (criteriaFeedback && criteriaFeedback.length > 0));
  const tone = superseded || provisional ? 'review' : status === 'correct' ? 'correct' : status === 'incorrect' ? 'incorrect' : 'review';
  const heading = superseded ? 'Superseded judgment' : provisional ? 'Provisional judgment (unofficial)' : 'Recorded judgment';

  return (
    <div className={`feedback feedback-${tone}`}>
      <div className="spread">
        <strong>{heading}</strong>
        <span className="history-badges">
          {superseded && <Badge value="superseded" />}
          {status && <Badge value={status} />}
        </span>
      </div>
      {feedback && <p>{feedback}</p>}
      {holistic && <p className="small"><strong>Provisional holistic score:</strong> {holistic}</p>}
      {reason && <p className="small">{reason}</p>}
      {criteriaFeedback && criteriaFeedback.length > 0 && (
        <ul className="small">
          {criteriaFeedback.map((item, idx) => (
            <li key={item.criterionId ?? idx}>
              <strong>{item.criterionId ? statusName(item.criterionId) : `Criterion ${idx + 1}`}:</strong> {item.comment}
            </li>
          ))}
        </ul>
      )}
      {hasStructuredText ? (
        <details className="tiny-details">
          <summary>Technical record</summary>
          <pre>{printable(raw)}</pre>
        </details>
      ) : (
        <pre>{printable(raw)}</pre>
      )}
    </div>
  );
}

export function AnswerHistory({ state, taskId, catalog }: { state: StudyState; taskId?: string; catalog?: Catalog }) {
  const attempts = state.attempts.filter(a => !taskId || a.taskId === taskId).slice().reverse();
  return (
    <div className="history">
      {attempts.length === 0 ? (
        <p className="muted">No attempts yet. Your first response will start this history.</p>
      ) : (
        attempts.map(a => {
          const task = catalog?.tasks.find(t => t.id === a.taskId);
          const judgments = state.judgments.filter(j => j.attemptId === a.id);
          const supersededIds = new Set(judgments.map(j => j.supersedesId).filter(Boolean));
          const activeJudgment = judgments.filter(j => !supersededIds.has(j.id)).at(-1);
          const latestStatus = (activeJudgment?.result as { status?: string } | undefined)?.status;
          return (
            <details key={a.id}>
              <summary>
                <span className="history-summary-main">
                  <span>{dateLabel(a.submittedAt)}</span>
                  {!taskId && task && <span className="muted small"> · {task.title}</span>}
                </span>
                <span className="history-badges">
                  {latestStatus && <Badge value={latestStatus} />}
                  <Badge value={a.hintCount ? 'hint_assisted' : 'submitted'} />
                </span>
              </summary>
              <p className="small muted">
                {task ? `${task.title} (${a.taskId})` : a.taskId} · version {String(a.taskVersion)} · {a.hintCount ?? 0} hints
              </p>
              <FormattedAnswer answer={a.originalAnswer ?? a.answer} task={task} />
              {judgments.map(j => (
                <FormattedJudgment key={j.id} judgment={j} superseded={supersededIds.has(j.id)} />
              ))}
            </details>
          );
        })
      )}
    </div>
  );
}

function SourceLibrary({ catalog }: { catalog: Catalog }) {
  const [query, setQuery] = useState('');
  const [reviewFilter, setReviewFilter] = useState('all');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.sources.filter(s => {
      if (reviewFilter !== 'all' && s.reviewState !== reviewFilter) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.id.toLowerCase().includes(q) ||
        s.excerpt.toLowerCase().includes(q)
      );
    });
  }, [catalog.sources, query, reviewFilter]);

  return (
    <>
      <PageHeading
        eyebrow="AUTHORITY & PROVENANCE"
        title="Know what supports the content."
        text="Official source excerpts and authored practice are kept separate. Source-compared means a recorded comparison; only a real human review can earn human-reviewed status."
      />
      <section className="panel filter-bar" aria-label="Filter sources">
        <div>
          <label htmlFor="source-search">Search sources</label>
          <input
            id="source-search"
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search by title, regulation, or excerpt…"
          />
        </div>
        <div>
          <label htmlFor="source-status">Review status</label>
          <select id="source-status" value={reviewFilter} onChange={e => setReviewFilter(e.target.value)}>
            <option value="all">All statuses ({catalog.sources.length})</option>
            <option value="source_compared">Source compared</option>
            <option value="human_reviewed">Human reviewed</option>
            <option value="unverified">Unverified</option>
            <option value="superseded">Superseded</option>
          </select>
        </div>
        <p className="small muted filter-count">
          Showing {filtered.length} of {catalog.sources.length} sources
        </p>
      </section>
      <div className="two-columns space-top">
        {filtered.map(s => (
          <article className="panel source" key={s.id}>
            <Badge value={s.reviewState} />
            <h2>{s.title}</h2>
            <p className="small">
              Retrieved: {dateLabel(s.retrievedAt)}
              <br />
              Effective date: {s.effectiveDate ?? 'Not established; do not infer current legal requirements.'}
            </p>
            {s.excerpt && <blockquote>{s.excerpt}</blockquote>}
            {typeof s.error === 'string' && s.error && <p className="notice">Verification gap: {s.error}</p>}
            <details>
              <summary>Source identity</summary>
              <p className="small">
                {s.id} · version {String(s.version)}
              </p>
              <code className="hash">{s.sha256 || 'Hash unavailable'}</code>
            </details>
            <a href={s.url} target="_blank" rel="noreferrer">
              Open official source <span aria-hidden="true">↗</span>
            </a>
            <p className="tiny muted">Opens an external website only when selected.</p>
          </article>
        ))}
      </div>
      <section className="notice">
        <strong>Independent application. No official affiliation.</strong>
        <p>
          Historical law references in an exam framework do not establish current Massachusetts policy. Unverified requirements, cutoffs, durations, and accommodations remain research gaps.
        </p>
      </section>
    </>
  );
}

export function App() {
  const draftNavigation = useDraftNavigation();
  const authGeneration = useRef(0);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const hosted = session?.storageMode === 'postgres';
  const publicHosted = hosted && session?.authMode === 'public';
  const passwordAuth = session?.authMode === 'password';
  const [signingOut, setSigningOut] = useState(false);
  const [view, setView] = useState<View>('desk');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [state, setState] = useState<StudyState>({ attempts: [], judgments: [], evidenceEvents: [] });
  const [error, setError] = useState('');
  const [taskId, setTaskId] = useState('');
  const [writingTaskId, setWritingTaskId] = useState('');
  const [lessonId, setLessonId] = useState('');
  const [writingPartId, setWritingPartId] = useState('');

  const refresh = useCallback(async () => {
    const generation = authGeneration.current;
    const value = await api<StudyState>('/state');
    if (generation === authGeneration.current) setState(value);
  }, []);

  useEffect(() => {
    let active = true;
    const generation = authGeneration.current;
    void initializeSession()
      .then(value => {
        if (active && generation === authGeneration.current) setSession(value);
      })
      .catch(e => {
        if (active && generation === authGeneration.current) setError(String(e.message));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (session?.authMode !== 'password') return;
    return onSignInRequired(() => {
      const generation = ++authGeneration.current;
      setSession(value => (value?.authMode === 'password' ? { ...value, signedIn: false, username: null } : value));
      setCatalog(null);
      setState({ attempts: [], judgments: [], evidenceEvents: [] });
      setError('');
      setView('desk');
      void initializeSession()
        .then(value => {
          if (generation === authGeneration.current) setSession(value);
        })
        .catch(() => { });
    });
  }, [session?.authMode]);

  useEffect(() => {
    if (!session || (session.authMode === 'password' && !session.signedIn)) return;
    let active = true;
    const generation = authGeneration.current;
    void Promise.all([api<Catalog>('/catalog'), api<StudyState>('/state')])
      .then(([c, s]) => {
        if (active && generation === authGeneration.current) {
          setCatalog(c);
          setState(s);
          if (session.authMode === 'password') requestAnimationFrame(() => document.getElementById('main')?.focus());
        }
      })
      .catch(e => {
        if (active && generation === authGeneration.current) setError(String(e.message));
      });
    return () => {
      active = false;
    };
  }, [session]);

  const authenticated = async () => {
    const generation = ++authGeneration.current;
    const value = await initializeSession();
    if (generation !== authGeneration.current) return;
    setCatalog(null);
    setState({ attempts: [], judgments: [], evidenceEvents: [] });
    setError('');
    setView('desk');
    setSession(value);
  };

  const signOut = async () => {
    ++authGeneration.current;
    setSigningOut(true);
    try {
      await api('/auth/logout', 'POST');
      setSession(value => (value ? { ...value, signedIn: false, username: null } : value));
      setCatalog(null);
      setState({ attempts: [], judgments: [], evidenceEvents: [] });
      setView('desk');
      setError('');
      await authenticated();
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setSigningOut(false);
    }
  };

  const navigate = (next: View) => {
    void draftNavigation.leave(() => {
      setView(next);
      setLessonId('');
      setWritingPartId('');
      setError('');
      window.scrollTo(0, 0);
    });
  };

  const practice = (task?: Task) => {
    void draftNavigation.leave(() => {
      setTaskId(task?.id ?? '');
      setLessonId('');
      setView('practice');
      setError('');
      window.scrollTo(0, 0);
    });
  };

  const openTask = (task: Task) => {
    void draftNavigation.leave(() => {
      setLessonId('');
      setWritingPartId('');
      if (task.kind === 'writing') {
        setWritingTaskId(task.id);
        setView('writing');
      } else {
        setTaskId(task.id);
        setView('practice');
      }
      setError('');
      window.scrollTo(0, 0);
      requestAnimationFrame(() => document.getElementById('main')?.focus());
    });
  };

  const openStudySlice = (slice: StudySlice) => {
    void draftNavigation.leave(() => {
      if (slice.track === 'flashcards') setView('flashcards');
      else if (slice.track === 'essay') {
        setWritingTaskId(slice.taskId ?? '');
        setWritingPartId(slice.partId ?? '');
        setView('writing');
      } else {
        setTaskId(slice.taskId ?? '');
        setLessonId(slice.lessonId ?? '');
        setView('practice');
      }
      setError('');
      window.scrollTo(0, 0);
      requestAnimationFrame(() => document.getElementById('main')?.focus());
    });
  };

  const ready = (skillId: string): Readiness =>
    catalog
      ? getReadiness(skillId, catalog, state.attempts, state.judgments, state.evidenceEvents, state.taskVersions)
      : { status: 'unseen', explanation: 'No attempts yet.' };

  const studyNav = navigation.filter(n => n.group === 'study');
  const referenceNav = navigation.filter(n => n.group === 'reference');

  const content = !catalog ? (
    <section className="panel">
      <h2>{error ? 'Could not open the study desk' : 'Opening your study desk…'}</h2>
      <p>{error || (hosted ? 'Reading the curriculum and your saved work.' : 'Reading the local curriculum and your saved work.')}</p>
      {error && <button onClick={() => window.location.reload()}>Retry</button>}
    </section>
  ) : (
    <>
      {view === 'desk' && (
        <>
          <section className="desk-header" aria-label="Study desk overview">
            <div className="desk-header-main">
              <p className="eyebrow">MTEL FIELD 56 · DAILY STUDY WORKBENCH</p>
              <h1>
                Build understanding. <em>Keep the evidence.</em>
              </h1>
              <p className="desk-subtitle">
                Sheltered English Immersion practice grounded in official sources and real classroom decisions.
              </p>
              <div className="desk-quick-meta">
                <button className="primary" onClick={() => practice(catalog.tasks.find(t => t.kind === 'mc'))}>
                  Begin a practice check <span aria-hidden="true">↗</span>
                </button>
                <div className="desk-stat-pills" aria-label="Study overview">
                  <span className="desk-stat-pill">
                    <strong>{catalog.objectives.length}</strong> objectives
                  </span>
                  <span className="desk-stat-pill">
                    <strong>{catalog.lessons.length}</strong> lessons
                  </span>
                  <span className="desk-stat-pill">
                    <strong>{state.attempts.length}</strong> saved {state.attempts.length === 1 ? 'response' : 'responses'}
                  </span>
                  <span className="desk-stat-pill">
                    <strong>
                      {catalog.tasks.filter(t => t.reviewState === 'source_checked' || t.reviewState === 'human_reviewed').length}
                      /{catalog.tasks.length}
                    </strong>{' '}
                    source-checked
                  </span>
                </div>
              </div>
            </div>
            <div className="exam-target-card">
              <p className="eyebrow">Your planning target</p>
              <strong className="exam-target-date">16 January 2027</strong>
              <p className="exam-target-meta">MTEL Field 56 · Planning target (not booked)</p>
              <span className="exam-target-note">Tracks practice evidence—never a pass prediction.</span>
            </div>
          </section>
          <StudyProgress catalog={catalog} onOpenSlice={openStudySlice} />
          <SessionPlan catalog={catalog} onOpenTask={openTask} onSeeGaps={() => navigate('coverage')} />
          <section className="quick-jump-bar" aria-label="Quick jump">
            <button type="button" className="quick-jump-link" onClick={() => practice()}>
              <span className="quick-jump-kicker">01 / Retrieve</span>
              <span className="quick-jump-sep" aria-hidden="true">—</span>
              <span className="quick-jump-action">Open practice →</span>
            </button>
            <button type="button" className="quick-jump-link" onClick={() => navigate('writing')}>
              <span className="quick-jump-kicker">02 / Apply</span>
              <span className="quick-jump-sep" aria-hidden="true">—</span>
              <span className="quick-jump-action">Enter writing studio →</span>
            </button>
            <button type="button" className="quick-jump-link" onClick={() => navigate('evidence')}>
              <span className="quick-jump-kicker">03 / Reflect</span>
              <span className="quick-jump-sep" aria-hidden="true">—</span>
              <span className="quick-jump-action">Review your evidence →</span>
            </button>
          </section>
          <section className="notice desk-boundaries">
            <strong>Honest evidence boundaries.</strong>
            <p>
              Prior conversation is context, not mastery. Source-checked tasks are model-compared rather than human-validated, and unverified legal specifics remain clearly marked as research gaps in the Standards map.
            </p>
          </section>
        </>
      )}
      {view === 'practice' && (
        <Practice catalog={catalog} state={state} refresh={refresh} initialTaskId={taskId} initialLessonId={lessonId} />
      )}
      {view === 'writing' && (
        <Writing
          catalog={catalog}
          state={state}
          refresh={refresh}
          initialTaskId={writingTaskId}
          initialPartId={writingPartId}
          hosted={hosted}
        />
      )}
      {view === 'flashcards' && <Flashcards objectives={catalog.objectives} />}
      {view === 'evidence' && (
        <>
          <PageHeading
            eyebrow="WHAT YOUR WORK SUPPORTS"
            title="Evidence, with the uncertainty intact."
            text="These stages help you see what you can recall independently over time—not just right after reading. They are learning heuristics, never pass predictions."
          />
          <section className="panel readiness-guide" aria-label="How readiness stages work">
            <h3>How a skill builds toward independent evidence</h3>
            <ol className="stage-ladder">
              <li>
                <Badge value="unseen" />
                <span>Not tried yet</span>
              </li>
              <li>
                <Badge value="exposed" />
                <span>Tried with hints or awaiting review</span>
              </li>
              <li>
                <Badge value="practicing" />
                <span>1 unaided success, or same day/topic</span>
              </li>
              <li>
                <Badge value="independent_evidence" />
                <span>2+ unaided successes, different families, 24+ hrs apart</span>
              </li>
              <li>
                <Badge value="transfer_evidence" />
                <span>Independent evidence + unfamiliar case</span>
              </li>
            </ol>
            <p className="tiny muted">
              <Badge value="needs_recheck" /> appears if a later unaided attempt misses or a source updates—revisit with a fresh unaided check after 24 hours.
            </p>
          </section>
          <div className="two-columns space-top">
            {catalog.skills.map(s => {
              const r = ready(s.id);
              const eligible = r.eligibleCount ?? 0;
              const families = r.familyCount ?? 0;
              const totalFamilies = new Set(
                catalog.tasks
                  .filter(
                    t =>
                      t.kind !== 'writing'
                      && ['source_checked', 'human_reviewed'].includes(t.reviewState)
                      && t.skillIds.includes(s.id),
                  )
                  .map(t => t.familyId),
              ).size;
              const spaced = r.status === 'independent_evidence' || r.status === 'transfer_evidence';
              const freshness = getSkillFreshness(r, Date.now());
              return (
                <section className="panel evidence-card" key={s.id}>
                  <Badge value={r.status} />
                  <h2>{s.title}</h2>
                  <ul className="milestone-chips" aria-label={`Progress checklist for ${s.title}`}>
                    <li className={eligible >= 2 ? 'met' : ''}>{eligible >= 2 ? '✓' : '○'} {eligible}/2+ unaided successes</li>
                    <li className={families >= 2 ? 'met' : ''}>{families >= 2 ? '✓' : '○'} {families}/2+ question families</li>
                    <li>{families}/{totalFamilies} question families unaided</li>
                    <li className={spaced ? 'met' : ''}>{spaced ? '✓' : '○'} 24+ hr spacing met</li>
                  </ul>
                  <p className="small">{r.explanation ?? r.reason ?? 'Insufficient evidence.'}</p>
                  {freshness.needsRefresher && (
                    <p className="notice small">
                      Worth a quick refresher: your last qualifying check was {freshness.daysSinceLastSuccess} days ago. Your saved evidence still stands, and a fresh unaided check will confirm it&apos;s still sharp.
                    </p>
                  )}
                  <p className="tiny muted">
                    {eligible} qualifying successes · {state.evidenceEvents.filter(e => e.skillId === s.id).length} total recorded events
                  </p>
                  {r.exclusions && r.exclusions.length > 0 && (
                    <details>
                      <summary>Why observations do not qualify ({r.exclusions.length})</summary>
                      {r.exclusions.map(e => (
                        <p className="small" key={e.attemptId}>
                          {e.reason} <span className="tiny muted">Attempt {e.attemptId}</span>
                        </p>
                      ))}
                    </details>
                  )}
                  {r.dates && r.dates.length > 0 && (
                    <p className="small">Qualifying dates: {r.dates.map(dateLabel).join(' · ')}</p>
                  )}
                  <div className="button-row">
                    <button
                      onClick={() => practice(catalog.tasks.find(t => t.skillIds.includes(s.id) && t.kind !== 'writing'))}
                    >
                      Practice this skill
                    </button>
                  </div>
                </section>
              );
            })}
          </div>
          <h2 className="space-top">Response archive</h2>
          <p className="muted">Original answers are preserved exactly as written. Revisions and corrected judgments add new records.</p>
          <AnswerHistory state={state} catalog={catalog} />
        </>
      )}
      {view === 'coverage' && (
        <Standards catalog={catalog} state={state} onPractice={() => practice()} onOpenTask={openTask} />
      )}
      {view === 'sources' && <SourceLibrary catalog={catalog} />}
      {view === 'exchange' && <Exchange catalog={catalog} state={state} refresh={refresh} hosted={hosted} />}
    </>
  );

  if (passwordAuth && !session.signedIn) return <AuthScreen session={session} onAuthenticated={authenticated} />;

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <aside className="sidebar">
        <button className="brand" onClick={() => navigate('desk')} aria-label="SEI Study Lab home">
          <span className="brand-symbol" aria-hidden="true">
            s<span>e</span>i
          </span>
          <span>
            STUDY LAB<small>A teacher's working notebook</small>
          </span>
        </button>
        <nav aria-label="Workspace">
          <span className="nav-group-label" aria-hidden="true">Daily study</span>
          {studyNav.map(n => (
            <button key={n.id} onClick={() => navigate(n.id)} aria-current={view === n.id ? 'page' : undefined}>
              <span className="nav-mark">{n.mark}</span>
              {n.label}
            </button>
          ))}
          <span className="nav-group-label" aria-hidden="true">Evidence & tools</span>
          {referenceNav.map(n => (
            <button key={n.id} onClick={() => navigate(n.id)} aria-current={view === n.id ? 'page' : undefined}>
              <span className="nav-mark">{n.mark}</span>
              {n.label}
            </button>
          ))}
        </nav>
        {passwordAuth && session.signedIn && (
          <div className="sidebar-account">
            <p>
              Signed in as <strong>{session.username}</strong>
            </p>
            <button
              type="button"
              disabled={signingOut || draftNavigation.pending}
              onClick={() => {
                void draftNavigation.leave(() => {
                  void signOut();
                });
              }}
            >
              {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        )}
        <div className="sidebar-bottom">
          <span className="local-dot" />{' '}
          {hosted ? (publicHosted ? 'HOSTED & PUBLIC' : passwordAuth ? 'HOSTED · SIGNED IN' : 'HOSTED STUDY') : 'LOCAL & PRIVATE'}
          <p>
            {hosted
              ? passwordAuth
                ? 'Saved to your account. Sign in on any computer to continue.'
                : 'Saved in the hosted study history.'
              : 'Saved on this device.'}
            <br />
            {publicHosted
              ? 'Anyone with this URL can read and write this study history.'
              : hosted
                ? 'Owner sign-in required. No automatic model calls.'
                : passwordAuth
                  ? 'Local accounts share this device’s study history.'
                  : 'No automatic model calls. No account needed.'}
          </p>
          <span className="tiny">MTEL 56 · Independent practice</span>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <span>
            YOUR STUDY DESK <span className="top-divider">/</span> {navigation.find(n => n.id === view)?.label}
          </span>
          <span className="local-label">
            <span className="local-dot" />{' '}
            {hosted ? (publicHosted ? 'Public hosted copy' : passwordAuth ? 'Saved to your account' : 'Hosted copy') : 'Offline core'}
          </span>
        </header>
        <main id="main" tabIndex={-1}>
          {publicHosted && (
            <p className="notice" role="status">
              Public hosted copy: anyone with this URL can read and write this study history.
            </p>
          )}
          {error && catalog && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          {content}
        </main>
        <footer>
          SEI Study Lab{' '}
          <span>
            {hosted
              ? publicHosted
                ? 'Public hosted copy. Shared study history.'
                : 'Hosted copy. Owner study history.'
              : 'Thoughtful practice. Honest evidence.'}
          </span>
        </footer>
      </div>
    </div>
  );
}

export function PageHeading({ eyebrow, title, text }: { eyebrow: string; title: string; text: string }) {
  return (
    <header className="page-heading">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      <p>{text}</p>
    </header>
  );
}
