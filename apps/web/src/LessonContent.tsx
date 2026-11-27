import { useState } from 'react';

type BlockKind = 'disclaimer' | 'goals' | 'example' | 'pause' | 'gaps' | 'section' | 'prose';

type LessonBlock = {
  kind: BlockKind;
  heading?: string;
  body: string;
};

type GuidedPauseParts = {
  prompt: string;
  label: string;
  labelName: string;
  comparisonBody: string;
};

type WorkedExampleParts = {
  scenario: string;
  reasoning?: string;
  counterexample?: string;
};

type OutlineItem = {
  id: string;
  label: string;
  fullTitle: string;
};

const GUIDED_LABEL_RE =
  /(?:^|\s)(Feedback:|Assisted comparison:|Assisted response:|Assisted answer:|Worked guidance:)/;

function isSectionHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 105) return false;
  if (/^(ORIGINAL UNOFFICIAL|LEARNING GOALS|CONTENT GOAL:|STAGE \d+|WORKED EXAMPLE \d+|GUIDED (PAUSE|PRACTICE|CHECK)|REMAINING GAPS|SELF-CHECK)/i.test(trimmed)) {
    return true;
  }
  return trimmed.length <= 85 && /^[A-Z0-9][A-Z0-9\s—–\-:/().,]+$/.test(trimmed);
}

function classifyHeading(heading: string): BlockKind {
  if (/^ORIGINAL UNOFFICIAL/i.test(heading)) return 'disclaimer';
  if (/^(LEARNING GOALS|CONTENT GOAL:)/i.test(heading)) return 'goals';
  if (/^WORKED EXAMPLE/i.test(heading)) return 'example';
  if (/^GUIDED (PAUSE|PRACTICE|CHECK)|^SELF-CHECK/i.test(heading)) return 'pause';
  if (/^REMAINING GAPS/i.test(heading)) return 'gaps';
  return 'section';
}

function parseLessonBlocks(body: string): LessonBlock[] {
  const paragraphs = body
    .split(/\n{2,}/)
    .map(part => part.trim())
    .filter(Boolean);

  const blocks: LessonBlock[] = [];

  for (let i = 0; i < paragraphs.length; i++) {
    const paragraph = paragraphs[i]!;
    const lines = paragraph.split('\n');
    const first = lines[0]!.trim();
    const rest = lines.slice(1).join('\n').trim();

    if (/^ORIGINAL UNOFFICIAL/i.test(first)) {
      const next = !rest && i + 1 < paragraphs.length && !isSectionHeading(paragraphs[i + 1]!.split('\n')[0]!)
        ? paragraphs[++i]!
        : rest;
      blocks.push({ kind: 'disclaimer', heading: first, body: next });
      continue;
    }

    if (/^(CONTENT GOAL:|Content goal:)/.test(first)) {
      blocks.push({ kind: 'goals', heading: 'Learning goals', body: paragraph });
      continue;
    }

    if (isSectionHeading(first)) {
      const kind = classifyHeading(first);
      let sectionBody = rest;
      if (!sectionBody && i + 1 < paragraphs.length && !isSectionHeading(paragraphs[i + 1]!.split('\n')[0]!)) {
        sectionBody = paragraphs[++i]!;
      }
      blocks.push({ kind, heading: first, body: sectionBody });
      continue;
    }

    const previous = blocks.at(-1);
    if (previous && (previous.kind === 'example' || previous.kind === 'pause' || previous.kind === 'gaps')) {
      previous.body = previous.body ? `${previous.body}\n\n${paragraph}` : paragraph;
    } else {
      blocks.push({ kind: 'prose', body: paragraph });
    }
  }

  return blocks;
}

function parseGuidedPause(body: string): GuidedPauseParts | null {
  const match = GUIDED_LABEL_RE.exec(body);
  if (!match || !match[1]) return null;
  const label = match[1];
  const labelStart = match.index + match[0].length - label.length;
  return {
    prompt: body.slice(0, labelStart).trim(),
    label,
    labelName: label.slice(0, -1),
    comparisonBody: body.slice(labelStart + label.length).trim(),
  };
}

function parseWorkedExample(body: string): WorkedExampleParts {
  const markers: { kind: 'reasoning' | 'counterexample'; start: number; labelLength: number }[] = [];
  const rMatch = /(?:^|\s)(Reasoning:)/.exec(body);
  if (rMatch && rMatch[1]) {
    markers.push({
      kind: 'reasoning',
      start: rMatch.index + rMatch[0].length - rMatch[1].length,
      labelLength: rMatch[1].length,
    });
  }
  const cMatch = /(?:^|\s)(Counterexample:)/.exec(body);
  if (cMatch && cMatch[1]) {
    markers.push({
      kind: 'counterexample',
      start: cMatch.index + cMatch[0].length - cMatch[1].length,
      labelLength: cMatch[1].length,
    });
  }
  markers.sort((a, b) => a.start - b.start);

  if (markers.length === 0) {
    return { scenario: body.trim() };
  }

  const scenario = body.slice(0, markers[0]!.start).trim();
  const result: WorkedExampleParts = { scenario };

  for (let i = 0; i < markers.length; i++) {
    const current = markers[i]!;
    const end = i + 1 < markers.length ? markers[i + 1]!.start : body.length;
    const content = body.slice(current.start + current.labelLength, end).trim();
    if (current.kind === 'reasoning') {
      result.reasoning = content;
    } else {
      result.counterexample = content;
    }
  }

  return result;
}

function blockDomId(lessonKey: string | undefined, index: number): string {
  const slug =
    (lessonKey ?? 'active')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'active';
  const prefix = /^[a-zA-Z]/.test(slug) ? slug : `lesson-${slug}`;
  return `${prefix}-block-${index}`;
}

function buildOutline(blocks: LessonBlock[], lessonKey?: string): OutlineItem[] {
  const structuredCount = blocks.filter(
    b => b.kind === 'section' || b.kind === 'example' || b.kind === 'pause' || b.kind === 'gaps',
  ).length;
  if (structuredCount < 3) return [];

  const items: OutlineItem[] = [];
  let goalsAdded = false;
  let firstExample: { id: string; heading?: string } | undefined;
  let exampleCount = 0;
  let firstPause: { id: string; heading?: string } | undefined;
  let pauseCount = 0;
  let firstGaps: { id: string; heading?: string } | undefined;

  blocks.forEach((block, index) => {
    const id = blockDomId(lessonKey, index);
    if (block.kind === 'goals' && !goalsAdded) {
      goalsAdded = true;
      items.push({ id, label: 'Goals', fullTitle: block.heading ?? 'Learning goals' });
    } else if (block.kind === 'section') {
      const stageMatch = /^STAGE\s+(\d+)/i.exec(block.heading ?? '');
      const label = stageMatch ? `Stage ${stageMatch[1]}` : (block.heading ?? 'Section');
      items.push({ id, label, fullTitle: block.heading ?? label });
    } else if (block.kind === 'example') {
      exampleCount += 1;
      if (!firstExample) firstExample = { id, heading: block.heading };
    } else if (block.kind === 'pause') {
      pauseCount += 1;
      if (!firstPause) firstPause = { id, heading: block.heading };
    } else if (block.kind === 'gaps' && !firstGaps) {
      firstGaps = { id, heading: block.heading };
    }
  });

  if (firstExample) {
    items.push({
      id: firstExample.id,
      label: exampleCount > 1 ? 'Worked examples' : 'Worked example',
      fullTitle: firstExample.heading ?? 'Worked examples',
    });
  }
  if (firstPause) {
    const isCheck = /^GUIDED CHECK/i.test(firstPause.heading ?? '');
    const label = isCheck
      ? (pauseCount > 1 ? 'Guided checks' : 'Guided check')
      : (pauseCount > 1 ? 'Guided pauses' : 'Guided pause');
    items.push({
      id: firstPause.id,
      label,
      fullTitle: firstPause.heading ?? label,
    });
  }
  if (firstGaps) {
    items.push({
      id: firstGaps.id,
      label: 'Gaps',
      fullTitle: firstGaps.heading ?? 'Remaining gaps',
    });
  }

  return items;
}

export function estimateReadMinutes(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 210));
}

export function LessonContent({ body, lessonKey }: { body: string; lessonKey?: string }) {
  const [scratchpads, setScratchpads] = useState<Record<string, string>>({});
  const blocks = parseLessonBlocks(body);
  const outline = buildOutline(blocks, lessonKey);

  return (
    <div className="lesson-body">
      {outline.length > 0 && (
        <nav className="lesson-outline" aria-label="Lesson sections">
          <span className="lesson-outline-label">Jump to:</span>
          {outline.map(item => (
            <button
              type="button"
              key={item.id}
              className="lesson-outline-pill"
              title={item.fullTitle}
              onClick={() => {
                document.getElementById(item.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            >
              {item.label}
            </button>
          ))}
        </nav>
      )}

      {blocks.map((block, index) => {
        const id = blockDomId(lessonKey, index);

        if (block.kind === 'disclaimer') {
          return (
            <div key={id} id={id} className="lesson-disclaimer">
              {block.heading && <p className="eyebrow">{block.heading}</p>}
              {block.body && <p className="small muted">{block.body}</p>}
            </div>
          );
        }
        if (block.kind === 'goals') {
          return (
            <div key={id} id={id} className="lesson-goals">
              {block.heading && <h3>{block.heading}</h3>}
              <div className="prose">{block.body}</div>
            </div>
          );
        }
        if (block.kind === 'example') {
          const parsed = parseWorkedExample(block.body);
          return (
            <section key={id} id={id} className="lesson-callout lesson-example">
              {block.heading && <h3>{block.heading}</h3>}
              {parsed.scenario && <div className="prose worked-scenario">{parsed.scenario}</div>}
              {parsed.reasoning !== undefined && (
                <div className="prose worked-reasoning">
                  <strong>Reasoning:</strong> {parsed.reasoning}
                </div>
              )}
              {parsed.counterexample !== undefined && (
                <div className="prose worked-counterexample">
                  <strong>Counterexample:</strong> {parsed.counterexample}
                </div>
              )}
            </section>
          );
        }
        if (block.kind === 'pause') {
          const parsed = parseGuidedPause(block.body);
          if (!parsed) {
            return (
              <section key={id} id={id} className="lesson-callout lesson-pause">
                {block.heading && <h3>{block.heading}</h3>}
                {block.body && <div className="prose">{block.body}</div>}
              </section>
            );
          }

          const scratchpadId = `${id}-scratchpad`;
          const noteValue = scratchpads[id] ?? '';
          return (
            <section key={id} id={id} className="lesson-callout lesson-pause">
              {block.heading && <h3>{block.heading}</h3>}
              {parsed.prompt && <div className="prose guided-prompt">{parsed.prompt}</div>}
              <div className="guided-scratchpad">
                <label htmlFor={scratchpadId}>Your thinking notes (optional, never recorded)</label>
                <textarea
                  id={scratchpadId}
                  rows={2}
                  value={noteValue}
                  onChange={e => setScratchpads(prev => ({ ...prev, [id]: e.target.value }))}
                  placeholder="Jot your own thinking before peeking (stays only in this view, never recorded as evidence)…"
                />
              </div>
              <details className="guided-reveal">
                <summary>Reveal {parsed.labelName.toLowerCase()} &amp; compare</summary>
                <div className="prose guided-comparison">
                  <strong>{parsed.label}</strong> {parsed.comparisonBody}
                </div>
              </details>
            </section>
          );
        }
        if (block.kind === 'gaps') {
          return (
            <section key={id} id={id} className="lesson-callout lesson-gaps">
              {block.heading && <h3>{block.heading}</h3>}
              {block.body && <div className="prose">{block.body}</div>}
            </section>
          );
        }
        if (block.kind === 'section') {
          return (
            <section key={id} id={id} className="lesson-section">
              {block.heading && <h3>{block.heading}</h3>}
              {block.body && <div className="prose">{block.body}</div>}
            </section>
          );
        }
        return (
          <div key={id} id={id} className="prose lesson-paragraph">
            {block.body}
          </div>
        );
      })}
    </div>
  );
}
