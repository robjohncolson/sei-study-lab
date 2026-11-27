import { useEffect, useState } from 'react';
import { planSession, type PlannerRecommendation } from '../../../packages/shared/src/planner';
import { api } from './api';
import type { Catalog, StudyState, Task } from './types';

const tracks = {
  RETRIEVAL: { label: 'Retrieval', launch: 'retrieval' },
  APPLICATION_TRANSFER: { label: 'Application / transfer', launch: 'application' },
  WRITING: { label: 'Writing', launch: 'writing' },
};

function summarizeRecommendation(item: PlannerRecommendation): { badge: string; tone: string; summary: string } {
  if (item.kind === 'gap') {
    return {
      badge: 'Research gap',
      tone: 'amber',
      summary: 'No eligible reviewed task is ready in this track right now—open the Standards map to see documented gaps or cooldowns.',
    };
  }
  if (item.independence === 'assisted') {
    return {
      badge: 'Saved draft · assisted',
      tone: 'amber',
      summary: 'You have an in-progress assisted or held draft on this task. Open it to finish practicing, or use "Start fresh retest" after the 24-hour cooldown.',
    };
  }
  if (item.independence === 'pending_review') {
    return {
      badge: 'Open response · manual review',
      tone: '',
      summary:
        item.startMode === 'resume'
          ? 'Continue your saved draft. Open responses are preserved for human or optional provisional review.'
          : 'Start a fresh open response. Submitted work stays pending review rather than auto-scoring.',
    };
  }
  return {
    badge: 'Ready for unaided check',
    tone: 'green',
    summary:
      item.startMode === 'resume'
        ? 'Resume your saved draft and submit without hints to build independent evidence.'
        : 'Answer from memory without hints—this topic family does not yet have an independent success.',
  };
}

/** Reading suggestions never submits a response, resets a draft, or creates evidence. */
export function SessionPlan({
  catalog,
  onOpenTask,
  onSeeGaps,
}: {
  catalog: Catalog;
  onOpenTask: (task: Task) => void;
  onSeeGaps: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{ state: StudyState; now: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const tasks = catalog.tasks.slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const [chosen, setChosen] = useState(tasks[0]?.id ?? '');

  useEffect(() => {
    let active = true;
    // The desk mounts after the navigation guard has finished saving drafts.
    void api<StudyState>('/state')
      .then(state => {
        if (active) setSnapshot({ state, now: new Date().toISOString() });
      })
      .catch(e => {
        if (active) setError((e as Error).message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const refresh = async () => {
    setLoading(true);
    setError('');
    try {
      setSnapshot({ state: await api<StudyState>('/state'), now: new Date().toISOString() });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const plan = snapshot ? planSession({ catalog, state: snapshot.state, now: snapshot.now }) : null;
  const taskGroups = [
    { label: 'Reasoned choices (MC)', items: tasks.filter(t => t.kind === 'mc') },
    { label: 'Short recall', items: tasks.filter(t => t.kind === 'short') },
    { label: 'Applied cases', items: tasks.filter(t => t.kind === 'case') },
    { label: 'Writing studio (5-part)', items: tasks.filter(t => t.kind === 'writing') },
  ].filter(group => group.items.length > 0);

  return (
    <section className="space-top session-plan" aria-labelledby="session-plan-title">
      <div className="section-title">
        <h2 id="session-plan-title">A short next session</h2>
        <button type="button" disabled={loading} onClick={() => void refresh()}>
          Refresh recommendations
        </button>
      </div>
      <p className="small muted">
        Suggestions chosen from your saved history and curriculum gaps—one task per track. Opening a task records nothing until you submit.
      </p>
      {loading && <p role="status">Reading saved history and drafts…</p>}
      {error && (
        <p className="error" role="alert">
          Recommendations could not be refreshed: {error}. Choose an existing task below or retry.
        </p>
      )}
      {plan && !loading && !error && (
        <>
          <p className="tiny muted">
            Evaluated at <time dateTime={plan.asOf}>{new Date(plan.asOf).toLocaleString()}</time>. Refresh after a 24-hour cooldown passes.
          </p>
          <div className="three-columns">
            {plan.recommendations.map(item => {
              const track = tracks[item.track];
              const task = catalog.tasks.find(
                t => t.id === item.taskId && String(t.version) === String(item.taskVersion),
              );
              const meta = summarizeRecommendation(item);
              return (
                <article
                  className="panel plan-card"
                  data-track={item.track}
                  key={item.track}
                  aria-labelledby={`plan-${item.track}`}
                >
                  <div className="spread">
                    <p className="eyebrow" id={`plan-${item.track}`}>
                      {track.label}
                    </p>
                    <span className={`badge ${meta.tone}`}>{meta.badge}</span>
                  </div>
                  <h3>{item.title}</h3>
                  <p className="small">{meta.summary}</p>
                  {item.availableAt && (
                    <p className="tiny muted">
                      {Date.parse(item.availableAt) <= Date.parse(plan.asOf) ? 'Eligible for fresh retest since ' : 'Earliest fresh retest: '}
                      <time dateTime={item.availableAt}>{new Date(item.availableAt).toLocaleString()}</time>
                    </p>
                  )}
                  <details className="plan-reasons">
                    <summary>Why this was suggested ({item.reasons.length} notes)</summary>
                    <ul className="small">
                      {item.reasons.map((reason, index) => (
                        <li key={index}>{reason}</li>
                      ))}
                    </ul>
                  </details>
                  <div className="plan-card-action">
                    {task && item.kind === 'task' ? (
                      <button
                        type="button"
                        className="primary"
                        aria-label={`Open recommended ${track.launch} task`}
                        onClick={() => onOpenTask(task)}
                      >
                        {item.startMode === 'resume' ? 'Open saved work' : 'Open task'}
                      </button>
                    ) : (
                      <button type="button" onClick={onSeeGaps}>
                        Review {track.label.toLowerCase()} gaps
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
          <details className="space-top">
            <summary>Recommendation limits and gaps ({plan.gaps.length} statements)</summary>
            <ul className="small">
              {plan.limitations.map((limit, index) => (
                <li key={index}>{limit}</li>
              ))}
            </ul>
            <p className="small muted">
              Per-statement scope and unsupported areas are listed in the standards map. A recommendation is not a mastery judgment.
            </p>
          </details>
        </>
      )}
      <div className="panel space-top override-panel">
        <div className="override-bar">
          <div className="override-select-group">
            <label htmlFor="session-task-override">Choose any existing task</label>
            <select id="session-task-override" value={chosen} onChange={e => setChosen(e.target.value)}>
              {taskGroups.map(group => (
                <optgroup key={group.label} label={group.label}>
                  {group.items.map(task => (
                    <option key={task.id} value={task.id}>
                      {task.title} ({task.kind === 'mc' ? 'Choice' : task.kind === 'short' ? 'Short recall' : task.kind === 'case' ? 'Applied case' : 'Writing'})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <div className="override-actions">
            <button
              type="button"
              disabled={!chosen}
              onClick={() => {
                const task = tasks.find(t => t.id === chosen);
                if (task) onOpenTask(task);
              }}
            >
              Open chosen task
            </button>
            <button type="button" onClick={onSeeGaps}>
              See statement gaps
            </button>
          </div>
        </div>
        <p className="tiny muted override-note">
          Pick any task you like. Saved drafts keep their original start time and hint history; use “Start fresh retest” inside a task when you want a clean unaided attempt after the 24-hour cooldown.
        </p>
      </div>
    </section>
  );
}
