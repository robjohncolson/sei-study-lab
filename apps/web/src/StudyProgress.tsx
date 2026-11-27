import { useEffect, useState } from 'react';
import { estimateStudyPlan, type StudySlice } from '../../../packages/shared/src/study-estimate';
import type { FlashcardSummary, NativeQueueResponse } from '../../../packages/shared/src/native-fsrs';
import { api } from './api';
import type { Catalog, StudyState } from './types';

const launchLabels = {
  flashcards: 'Open card reviews',
  knowledge: 'Open knowledge practice',
  essay: 'Open essay practice',
};

const trackTitles = {
  flashcards: 'Flashcards',
  knowledge: 'Knowledge',
  essay: 'Writing',
};

/** The desk only reads projections. Opening a workspace uses App's draft navigation guard. */
export function StudyProgress({ catalog, onOpenSlice }: { catalog: Catalog; onOpenSlice: (slice: StudySlice) => void }) {
  const [revision, setRevision] = useState(0);
  const [snapshot, setSnapshot] = useState<{ state: StudyState; flashcards: FlashcardSummary | null; now: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void Promise.all([
      api<StudyState>('/state'),
      api<NativeQueueResponse>('/native-flashcards')
        .then(queue => queue.summary ?? null)
        .catch(() => null),
    ])
      .then(([state, flashcards]) => {
        if (active) setSnapshot({ state, flashcards, now: new Date().toISOString() });
      })
      .catch(cause => {
        if (active) setError((cause as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [revision]);

  const estimate = snapshot
    ? estimateStudyPlan({ catalog, state: snapshot.state, flashcards: snapshot.flashcards, now: snapshot.now })
    : null;
  const totalSliceMinutes = estimate ? estimate.slices.reduce((sum, slice) => sum + slice.minutes, 0) : 40;

  return (
    <section className="panel study-progress" aria-labelledby="study-progress-title">
      <div className="section-title cockpit-header">
        <h2 id="study-progress-title">Your 40-minute plan</h2>
        <button type="button" disabled={loading} onClick={() => setRevision(value => value + 1)}>
          Refresh
        </button>
      </div>
      {loading && <p role="status">Reading saved work…</p>}
      {error && (
        <p role="alert" className="error">
          The study estimate could not be refreshed: {error}. Try Refresh.
        </p>
      )}
      {estimate && !loading && !error && (
        <>
          <div className="study-summary-row session-badge-row">
            <div className="session-status-group">
              <p className="study-session-count">
                <strong>
                  {estimate.remainingSessions === 0
                    ? 'Core plan complete: keep up flashcard maintenance'
                    : `About ${estimate.remainingSessions} more 40-minute ${estimate.remainingSessions === 1 ? 'session' : 'sessions'}`}
                </strong>
              </p>
              {estimate.sessionNumber !== undefined && (
                <p className="session-progress-line small">
                  <span className="session-badge">
                    Session {estimate.sessionNumber} of about {estimate.aboutTotal}
                  </span>{' '}
                  <span className="tiny muted">counted by study days with saved responses</span>
                </p>
              )}
            </div>
            <p className="study-countdown countdown-pill">
              <strong>{estimate.daysUntilExam} days until 16 January 2027</strong>
              {estimate.examDatePassed && (
                <span className="small muted"> · The planning date has elapsed; the final time split continues.</span>
              )}
            </p>
          </div>

          <div className="two-columns progress-grid">
            <section className="progress-track-card progress-card-knowledge">
              <div className="spread">
                <h3 id="knowledge-progress-label">Knowledge progress</h3>
                <strong className="progress-value">{estimate.knowledgePercent}%</strong>
              </div>
              <div
                className="study-progress-bar"
                role="progressbar"
                aria-labelledby="knowledge-progress-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={estimate.knowledgePercent}
              >
                <span style={{ width: `${estimate.knowledgePercent}%` }} />
              </div>
              <p className="small progress-meta">
                {estimate.objectivesStable} of {estimate.objectivesTotal} knowledge objectives stable (Obj. 0013 is the writing track) ·{' '}
                {estimate.stableCards === null || estimate.totalCards === null
                  ? 'Flashcard review counts unavailable'
                  : `${estimate.stableCards} of ${estimate.totalCards} flashcards in long-term review`}
              </p>
              {snapshot?.flashcards === null && (
                <p className="tiny muted">
                  Flashcard workload is unknown. The flashcard slice stays reserved for maintenance; no catch-up time has been added.
                </p>
              )}
              {estimate.deckNotStarted && (
                <p className="tiny muted">The deck has not been started. Its catalog cards are included in this estimate.</p>
              )}
            </section>

            <section className="progress-track-card progress-card-essay">
              <div className="spread">
                <h3 id="essay-progress-label">Written-response progress</h3>
                <strong className="progress-value">{estimate.essayPercent}%</strong>
              </div>
              <div
                className="study-progress-bar"
                role="progressbar"
                aria-labelledby="essay-progress-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={estimate.essayPercent}
              >
                <span style={{ width: `${estimate.essayPercent}%` }} />
              </div>
              <ul className="study-part-progress essay-part-tracker">
                {estimate.essay.parts.map(part => {
                  const isTarget = estimate.essay.targetPartId === part.id;
                  return (
                    <li key={part.id} className={`essay-part-row${isTarget ? ' is-next' : ''}`}>
                      <div className="essay-part-heading">
                        <span className="essay-part-num">P{part.number}</span>
                        <strong className="essay-part-title">{part.title}</strong>
                      </div>
                      <span className="part-milestones">
                        <span
                          className={`pill milestone-dot ${part.drafted ? 'met' : ''}`}
                          title={part.drafted ? 'Drafted' : 'Not yet drafted'}
                        >
                          <span aria-hidden="true">{part.drafted ? '✓' : '○'}</span> Draft
                        </span>
                        <span
                          className={`pill milestone-dot ${part.revised ? 'met' : ''}`}
                          title={part.revised ? 'Revised after feedback' : 'Not yet revised after feedback'}
                        >
                          <span aria-hidden="true">{part.revised ? '✓' : '○'}</span> Revised
                        </span>
                        <span
                          className={`pill milestone-dot ${part.evidence ? 'met' : ''}`}
                          title={part.evidence ? 'Includes mentor-text quote' : 'Needs mentor-text quote'}
                        >
                          <span aria-hidden="true">{part.evidence ? '✓' : '○'}</span> Quote
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          <div className="study-today-header">
            <h3 id="study-today-label">Today:</h3>
            <div className="session-split-bar" aria-hidden="true">
              {estimate.slices.map(slice => (
                <span
                  key={slice.track}
                  className={`split-seg split-${slice.track}`}
                  style={{ width: `${totalSliceMinutes > 0 ? (slice.minutes / totalSliceMinutes) * 100 : 33}%` }}
                  title={`${trackTitles[slice.track]}: ${slice.minutes} min`}
                >
                  {slice.minutes}m {trackTitles[slice.track]}
                </span>
              ))}
            </div>
          </div>

          <ol className="study-slices" aria-labelledby="study-today-label">
            {estimate.slices.map(slice => (
              <li
                key={slice.track}
                className="slice-card"
                data-track={slice.track}
                data-minutes={slice.minutes}
              >
                <div className="slice-body">
                  <span className={`slice-pill split-${slice.track}`}>{slice.minutes} min</span>
                  <strong>{slice.label}</strong>
                  <p className="small muted">{slice.detail}</p>
                </div>
                <button type="button" className="primary" onClick={() => onOpenSlice(slice)}>
                  {launchLabels[slice.track]}
                </button>
              </li>
            ))}
          </ol>

          <details className="space-top">
            <summary>How this estimate works</summary>
            <p className="small">
              <strong>In plain terms:</strong> Each 40-minute session balances quick flashcard recall, knowledge checks on your highest-need MTEL objective, and one focused step on your five-part written response. As the planning date approaches, more time shifts toward writing. Any finished track donates its minutes to the remaining tracks.
            </p>
            <p className="small muted">
              Knowledge work (k): {estimate.math.k} minutes, including {estimate.flashcardCatchUpMinutes} minutes of flashcard catch-up. Written-response work (e): {estimate.math.e} minutes. Today reserves {estimate.slices.find(slice => slice.track === 'flashcards')?.minutes ?? 0} minutes for flashcards, {estimate.math.K} for knowledge (K), and {estimate.math.E} for writing (E).
            </p>
            <p className="small muted">
              Both tracks progress together. Take the smaller of k divided by K and e divided by E, rounded down, as the number of shared sessions. Subtract those sessions from the longer track, then divide its remaining minutes by K plus E and round up. Add the two session counts. If no remainder is left, use the larger of the two original rounded-up track counts. If one track is empty, give all K plus E minutes to the other. If both are empty, no core sessions remain.
            </p>
            <p className="small muted">
              Empty tracks release their time. When no flashcards are due, their time goes to the track with more remaining work per minute of its slice; ties go to writing. Flashcard catch-up assumes about 30 seconds per review beyond the normal flashcard slice. Knowledge progress uses objective work remaining, excluding card catch-up. Each writing part counts drafting, revision after feedback, and a matching mentor-text quote equally.
            </p>
          </details>
          <p className="small muted study-planning-note">{estimate.planningNote}</p>
        </>
      )}
    </section>
  );
}
