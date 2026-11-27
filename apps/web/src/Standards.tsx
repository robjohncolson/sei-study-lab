import { useMemo, useState } from 'react';
import { deriveCoverage } from '../../../packages/shared/src/coverage';
import { Badge, PageHeading } from './App';
import type { Catalog, StudyState, Task } from './types';

export function Standards({
  catalog,
  state,
  onPractice,
  onOpenTask,
}: {
  catalog: Catalog;
  state: StudyState;
  onPractice: () => void;
  onOpenTask?: (task: Task) => void;
}) {
  const coverage = useMemo(() => deriveCoverage(catalog, state), [catalog, state]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'recheck' | 'no_evidence'>('all');
  const [openAll, setOpenAll] = useState<boolean | undefined>(undefined);
  const [openNonce, setOpenNonce] = useState(0);

  const normalizedQuery = query.trim().toLowerCase();
  const visibleObjectives = useMemo(() => {
    return coverage.objectives.filter(objective => {
      const record = catalog.objectives.find(o => o.id === objective.objectiveId);
      const statements = coverage.statements.filter(s => s.objectiveId === objective.objectiveId);
      if (statusFilter === 'recheck' && !statements.some(s => s.needsRecheck)) return false;
      if (statusFilter === 'no_evidence' && !statements.some(s => s.independentEvidence.length === 0)) return false;
      if (!normalizedQuery) return true;
      if (record && (record.text.toLowerCase().includes(normalizedQuery) || record.id.toLowerCase().includes(normalizedQuery))) {
        return true;
      }
      return statements.some(
        s => s.text.toLowerCase().includes(normalizedQuery) || s.statementId.toLowerCase().includes(normalizedQuery),
      );
    });
  }, [coverage, catalog.objectives, statusFilter, normalizedQuery]);

  return (
    <>
      <PageHeading
        eyebrow="INVENTORY ≠ MASTERY"
        title="The whole framework. Visible gaps."
        text="Every official MTEL Field 56 objective and statement is tracked individually so you can see where lessons, practice checks, and your own independent observations exist—and where gaps remain."
      />
      <section className="panel" aria-label="Coverage denominators">
        <h2>
          {coverage.totals.objectiveCount} objectives · {coverage.totals.statementCount} statement records
        </h2>
        <p>
          {coverage.totals.bulletCount} official descriptive bullets + {coverage.totals.referralCount} integration referral. Objective 0013 refers to objectives 0001–0012; it adds no descriptive bullet.
        </p>
        <div className="coverage-counts">
          <span>
            <strong>{coverage.totals.mappedStatementCount}</strong> mapped statements
          </span>
          <span>
            <strong>{coverage.totals.partialInstructionCount}</strong> with partial instruction
          </span>
          <span>
            <strong>{coverage.totals.reviewedPracticeCount}</strong> with scoped reviewed practice
          </span>
          <span>
            <strong>{coverage.totals.independentEvidenceCount}</strong> with independent observations
          </span>
          <span>
            <strong>{coverage.totals.pendingJudgmentCount}</strong> pending judgment
          </span>
          <span>
            <strong>{coverage.totals.gapCount}</strong> statement gaps
          </span>
        </div>
        <p className="small muted">
          These counts show where support exists out of {coverage.totals.statementCount} statements; they are not mastery percentages. Source-checked practice is model-compared, not human validated.
        </p>
        <details>
          <summary>Coverage contract limits · version {coverage.contractVersion}</summary>
          <ul className="small">
            {coverage.limitations.map((limit, index) => (
              <li key={index}>{limit}</li>
            ))}
          </ul>
        </details>
      </section>

      <section className="panel filter-bar space-top" aria-label="Filter standards">
        <div>
          <label htmlFor="standards-search">Search objectives or statements</label>
          <input
            id="standards-search"
            type="search"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="e.g., vocabulary, WIDA, screening, 0004…"
          />
        </div>
        <div>
          <label htmlFor="standards-filter">Focus view</label>
          <select
            id="standards-filter"
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as 'all' | 'recheck' | 'no_evidence')}
          >
            <option value="all">All objectives ({coverage.objectives.length})</option>
            <option value="no_evidence">Missing independent evidence</option>
            <option value="recheck">Needs recheck</option>
          </select>
        </div>
        <div className="filter-actions">
          <button
            type="button"
            onClick={() => {
              setOpenAll(true);
              setOpenNonce(n => n + 1);
            }}
          >
            Expand all
          </button>
          <button
            type="button"
            onClick={() => {
              setOpenAll(false);
              setOpenNonce(n => n + 1);
            }}
          >
            Collapse all
          </button>
        </div>
      </section>

      <div className="coverage-list space-top">
        {visibleObjectives.length === 0 ? (
          <p className="panel muted">No objectives match that filter.</p>
        ) : (
          visibleObjectives.map(objective => {
            const record = catalog.objectives.find(o => o.id === objective.objectiveId)!;
            const statements = coverage.statements.filter(s => s.objectiveId === objective.objectiveId);
            return (
              <details key={`${record.id}-${openNonce}`} open={openAll} className="panel">
                <summary>
                  <span className="objective-number">{record.id.split('.').at(-1)}</span>
                  <span>{record.text}</span>
                  <span className="badge amber">
                    {objective.gapCount} / {objective.statementCount} statement gaps
                  </span>
                </summary>
                <p className="tiny muted">
                  Objective version {String(record.version)} · source {record.sourceVersionId}
                </p>
                <div className="coverage-counts">
                  <span>
                    {objective.bulletCount} bullets + {objective.referralCount} referral
                  </span>
                  <span>{objective.partialInstructionCount} partial instruction</span>
                  <span>{objective.reviewedPracticeCount} scoped reviewed practice</span>
                  <span>{objective.independentEvidenceCount} independent observations</span>
                  <span>{objective.pendingJudgmentCount} pending judgment</span>
                </div>
                {statements.length === 0 && (
                  <p className="notice">
                    Inventory gap: this objective has no statement records. An empty objective is never complete.
                  </p>
                )}
                {statements.map(statement => (
                  <article key={statement.statementId} className="statement">
                    <div className="spread">
                      <Badge value={statement.kind} />
                      <div className="statement-chips">
                        <span className={`pill ${statement.partialInstruction.length ? 'met' : ''}`}>
                          {statement.partialInstruction.length ? '✓ Lesson' : '— No lesson'}
                        </span>
                        <span className={`pill ${statement.reviewedPractice.length ? 'met' : ''}`}>
                          {statement.reviewedPractice.length} practice {statement.reviewedPractice.length === 1 ? 'task' : 'tasks'}
                        </span>
                        <span className={`pill ${statement.independentEvidence.length ? 'met' : ''}`}>
                          {statement.independentEvidence.length} scoped unaided
                        </span>
                        {statement.needsRecheck && <span className="badge clay">needs recheck</span>}
                      </div>
                    </div>

                    <p className="statement-text">{statement.text}</p>
                    <p className="tiny muted">
                      {statement.statementId} · version {String(statement.version)} · source {statement.sourceVersionId} · source version {String(statement.sourceVersion ?? 'missing')} · {statement.sourceState.replaceAll('_', ' ')}
                    </p>

                    <p className="small">
                      <strong>Linked skills:</strong>{' '}
                      {statement.mappedSkillIds.length
                        ? statement.mappedSkillIds.map(id => catalog.skills.find(s => s.id === id)?.title ?? id).join('; ')
                        : 'none'}
                      .
                    </p>
                    <p className="small">
                      <strong>Partial instruction:</strong>{' '}
                      {statement.partialInstruction.length
                        ? statement.partialInstruction
                            .map(lesson => `${catalog.lessons.find(l => l.id === lesson.lessonId)?.title ?? lesson.lessonId} (${lesson.scope})`)
                            .join(' · ')
                        : 'No explicit lesson scope established.'}
                    </p>

                    {statement.reviewedPractice.length > 0 && (
                      <div className="statement-practice-list">
                        <p className="small">
                          <strong>Scoped practice tasks ({statement.reviewedPractice.length}):</strong>
                        </p>
                        <div className="statement-task-buttons">
                          {statement.reviewedPractice.map((item, index) => {
                            const fullTask = catalog.tasks.find(
                              t => t.id === item.taskId && String(t.version) === String(item.taskVersion),
                            );
                            return fullTask && onOpenTask ? (
                              <button
                                key={`${item.taskId}-${index}`}
                                type="button"
                                className="statement-task-button"
                                onClick={() => onOpenTask(fullTask)}
                                title={item.scope}
                              >
                                {fullTask.title} →
                              </button>
                            ) : (
                              <span key={`${item.taskId}-${index}`} className="small muted">
                                {item.taskId} · v{String(item.taskVersion)} · {item.reviewState.replaceAll('_', ' ')} — {item.scope}
                              </span>
                            );
                          })}
                        </div>
                        <details className="tiny-details">
                          <summary>Task scope and review provenance</summary>
                          {statement.reviewedPractice.map((task, index) => (
                            <p className="small" key={index}>
                              {task.taskId} · v{String(task.taskVersion)} · {task.reviewState.replaceAll('_', ' ')} — {task.scope}
                            </p>
                          ))}
                        </details>
                      </div>
                    )}

                    <p className="small">
                      <strong>Independent evidence:</strong> {statement.independentEvidence.length} qualifying observations.{' '}
                      <strong>Pending judgments:</strong> {statement.pendingJudgments.length}.{' '}
                      {statement.needsRecheck && (
                        <strong>Needs recheck; earlier successes do not resolve current uncertainty.</strong>
                      )}
                    </p>
                    {statement.historicalObservations.length > 0 && (
                      <p className="small">
                        {statement.historicalObservations.length} archived observations retained under their original task versions.
                      </p>
                    )}
                    {statement.independentEvidence.length > 0 && (
                      <details className="tiny-details">
                        <summary>Scoped observation identities</summary>
                        {statement.independentEvidence.map(observation => (
                          <p className="small" key={observation.attemptId}>
                            {observation.attemptId} · {observation.taskId} v{String(observation.taskVersion)}
                            {observation.historical ? ' · archived version' : ''} — {observation.scope}
                          </p>
                        ))}
                      </details>
                    )}
                    {statement.exclusions.length > 0 && (
                      <details className="tiny-details">
                        <summary>Why observations do not qualify ({statement.exclusions.length})</summary>
                        {statement.exclusions.map((exclusion, index) => (
                          <p className="small" key={index}>
                            {exclusion.attemptId}: {exclusion.reason}
                          </p>
                        ))}
                      </details>
                    )}
                    <div className="notice">
                      <strong>Remaining gaps</strong>
                      <ul>
                        {statement.gaps.map((gap, index) => (
                          <li key={index}>{gap}</li>
                        ))}
                      </ul>
                    </div>
                  </article>
                ))}
              </details>
            );
          })
        )}
      </div>

      <h2 className="space-top">Recommended learning paths</h2>
      <p className="muted">These are soft suggestions—you can jump into any diagnostic or advanced check whenever you like.</p>
      <div className="panel">
        {catalog.prerequisites.map(edge => (
          <p key={edge.id}>
            <strong>{catalog.skills.find(s => s.id === edge.fromSkillId)?.title}</strong>{' '}
            <span aria-hidden="true">→</span>{' '}
            <strong>{catalog.skills.find(s => s.id === edge.toSkillId)?.title}</strong>
            <br />
            <span className="small muted">{edge.rationale}</span>
          </p>
        ))}
        <button type="button" onClick={onPractice}>
          Bypass recommendations and practice
        </button>
      </div>

      <h2 className="space-top">Separate endorsement crosswalk</h2>
      <p className="muted">
        {catalog.competencies.length} competencies and {catalog.indicators.length} teacher indicators have separate denominators. These links are standards alignments, not prerequisite edges or evidence of full instruction.
      </p>
      {[
        { label: '603 CMR 7.14 competencies', items: catalog.competencies },
        { label: '603 CMR 7.08 teacher indicators', items: catalog.indicators },
      ].map(({ label, items }) => (
        <section className="panel space-top" key={label}>
          <h3>{label}</h3>
          {items.map(item => (
            <details key={item.id}>
              <summary>
                {item.id}
                <span className="small muted"> — {item.text.length > 90 ? `${item.text.slice(0, 90)}…` : item.text}</span>
              </summary>
              <p>{item.text}</p>
              <p className="tiny muted">Source {item.sourceVersionId}</p>
              {catalog.alignments
                .filter(a => a.statementId === item.id)
                .map(a => (
                  <p key={a.id} className="small">
                    {catalog.skills.find(s => s.id === a.skillId)?.title}: {a.rationale}
                  </p>
                ))}
            </details>
          ))}
        </section>
      ))}
    </>
  );
}
