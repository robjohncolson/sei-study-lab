// Offline, append-only authoring recipe. Run with Node 22.17 --experimental-strip-types.
// The installed catalog is the immutable baseline, not regenerated from templates.
// Author drafts in the module files; a separate recorded model comparison must
// approve exact payload hashes before this recipe installs source_checked tasks.
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

type RecordRow = {id: string; version?: string | number; [key: string]: unknown};
const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const canonical = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
const payloadHash = (row: RecordRow) => createHash('sha256').update(canonical(row)).digest('hex');
const catalog = read('./catalog.json');
const modules = ['obj0001', 'obj0002-0003', 'obj0004-0006', 'obj0007-0009', 'obj0010-0013', 'practice-gaps-2026-11'].map(name => ({
  ...read(`./${name}-sources.json`),
  ...read(`./${name}-module.json`),
  reviewEvents: read(`./${name}-review.json`).reviewEvents,
})) as {sources: RecordRow[]; lessons: RecordRow[]; tasks: RecordRow[]; cards?: RecordRow[]; mentorTexts?: RecordRow[]; reviewEvents: RecordRow[]}[];
const sources = modules.flatMap(m => m.sources);
const lessons = modules.flatMap(m => m.lessons);
const tasks = modules.flatMap(m => m.tasks);
const cards = modules.flatMap(m => m.cards ?? []);
const mentorTexts = modules.flatMap(m => m.mentorTexts ?? []);
const reviewEvents = modules.flatMap(m => m.reviewEvents);

for (const [kind, rows] of [['source', sources], ['lesson', lessons], ['task', tasks], ['card', cards], ['mentorText', mentorTexts]] as const) {
  for (const row of rows) {
    const review = reviewEvents.find(e => e.entityType === kind && e.entityId === row.id);
    if (!review || review.reviewerKind !== 'model' || review.payloadSha256 !== payloadHash(row)) {
      throw new Error(`Missing or stale model comparison for ${row.id}; do not promote a draft automatically.`);
    }
    if (kind === 'task' && row.reviewState !== 'source_checked') throw new Error(`Unreviewed task: ${row.id}`);
    if (kind === 'source' && row.reviewState !== 'source_compared') throw new Error(`Uncompared source: ${row.id}`);
  }
}

// A source ID is itself a snapshot key; tasks also have an explicit version.
// Refuse every same-key conflict rather than rewriting evidence used by history.
const additions = {sources, lessons, tasks, cards, mentorTexts, reviewEvents};
for (const [table, rows] of Object.entries(additions)) {
  const installed = catalog[table] as RecordRow[];
  for (const row of rows) {
    const old = installed.find(x => x.id === row.id && (table !== 'tasks' || String(x.version) === String(row.version)));
    if (old) {
      if (canonical(old) !== canonical(row)) throw new Error(`Immutable catalog conflict: ${table}/${row.id}`);
    } else installed.push(row);
  }
}
writeFileSync(new URL('./catalog.json', import.meta.url), JSON.stringify(catalog, null, 2) + '\n');
console.log('Appended reviewed Objective 0001 through 0013 slices; all installed records preserved.');
