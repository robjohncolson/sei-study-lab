type BlockKind = 'disclaimer' | 'goals' | 'example' | 'pause' | 'gaps' | 'section' | 'prose';

type LessonBlock = {
  kind: BlockKind;
  heading?: string;
  body: string;
};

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

export function estimateReadMinutes(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 210));
}

export function LessonContent({ body }: { body: string }) {
  const blocks = parseLessonBlocks(body);
  return (
    <div className="lesson-body">
      {blocks.map((block, index) => {
        if (block.kind === 'disclaimer') {
          return (
            <div key={index} className="lesson-disclaimer">
              {block.heading && <p className="eyebrow">{block.heading}</p>}
              {block.body && <p className="small muted">{block.body}</p>}
            </div>
          );
        }
        if (block.kind === 'goals') {
          return (
            <div key={index} className="lesson-goals">
              {block.heading && <h3>{block.heading}</h3>}
              <div className="prose">{block.body}</div>
            </div>
          );
        }
        if (block.kind === 'example') {
          return (
            <section key={index} className="lesson-callout lesson-example">
              {block.heading && <h3>{block.heading}</h3>}
              {block.body && <div className="prose">{block.body}</div>}
            </section>
          );
        }
        if (block.kind === 'pause') {
          return (
            <section key={index} className="lesson-callout lesson-pause">
              {block.heading && <h3>{block.heading}</h3>}
              {block.body && <div className="prose">{block.body}</div>}
            </section>
          );
        }
        if (block.kind === 'gaps') {
          return (
            <section key={index} className="lesson-callout lesson-gaps">
              {block.heading && <h3>{block.heading}</h3>}
              {block.body && <div className="prose">{block.body}</div>}
            </section>
          );
        }
        if (block.kind === 'section') {
          return (
            <section key={index} className="lesson-section">
              {block.heading && <h3>{block.heading}</h3>}
              {block.body && <div className="prose">{block.body}</div>}
            </section>
          );
        }
        return (
          <div key={index} className="prose lesson-paragraph">
            {block.body}
          </div>
        );
      })}
    </div>
  );
}
