import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type Catalog, validateCatalog } from '../packages/shared/src/index.js';
import { nativeContentVersion } from '../apps/server/src/native-scheduler.js';
import { SeiStore } from '../apps/server/src/store.js';
import { readPracticeGapsBaseline } from './practice-gaps-2026-11-baseline';

const catalog = JSON.parse(readFileSync('content/catalog.json', 'utf8')) as Catalog;
const baseline = readPracticeGapsBaseline();
const practiceGapsModule = JSON.parse(readFileSync('content/practice-gaps-2026-11-module.json', 'utf8')) as Pick<Catalog, 'cards'>;

const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v);

const sha256 = (value: unknown) => createHash('sha256').update(canonical(value), 'utf8').digest('hex');

const runtimeRoot = resolve('runtime');
const stores: SeiStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) {
    if (!dir.startsWith(runtimeRoot + sep)) throw new Error(`Unsafe temp cleanup target: ${dir}`);
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('flashcards clarity rewrite, prerequisite DAG connectivity, and SQLite upgrade flow', () => {
  it('validates the catalog and confirms DAG acyclicity across all 9 skills and 8 prerequisite edges', () => {
    expect(validateCatalog(catalog)).toEqual([]);
    expect(catalog.skills).toHaveLength(9);
    expect(catalog.prerequisites).toHaveLength(8);

    const newPrereqIds = [
      'prereq.academic-language.integrated-writing',
      'prereq.assessment-purpose.integrated-writing',
      'prereq.rigorous-scaffolds.integrated-writing',
    ];
    for (const id of newPrereqIds) {
      const edge = catalog.prerequisites.find(p => p.id === id);
      expect(edge, id).toBeDefined();
      expect(edge?.toSkillId).toBe('sei.skill.integrated-writing');
    }

    const inDegree = new Map<string, number>(catalog.skills.map(s => [s.id, 0]));
    const outDegree = new Map<string, number>(catalog.skills.map(s => [s.id, 0]));
    const adjacency = new Map<string, string[]>(catalog.skills.map(s => [s.id, []]));
    for (const edge of catalog.prerequisites) {
      outDegree.set(edge.fromSkillId, (outDegree.get(edge.fromSkillId) ?? 0) + 1);
      inDegree.set(edge.toSkillId, (inDegree.get(edge.toSkillId) ?? 0) + 1);
      adjacency.get(edge.fromSkillId)!.push(edge.toSkillId);
    }

    expect(inDegree.get('sei.skill.integrated-writing')).toBe(3);
    for (const skill of catalog.skills) {
      expect((inDegree.get(skill.id) ?? 0) + (outDegree.get(skill.id) ?? 0), skill.id).toBeGreaterThan(0);
    }

    // Topological check confirms acyclicity across all 9 skills and 8 edges.
    const remaining = new Map(inDegree);
    const ready = catalog.skills.map(s => s.id).filter(id => remaining.get(id) === 0);
    const visited: string[] = [];
    while (ready.length > 0) {
      const current = ready.shift()!;
      visited.push(current);
      for (const next of adjacency.get(current) ?? []) {
        const nextDegree = (remaining.get(next) ?? 0) - 1;
        remaining.set(next, nextDegree);
        if (nextDegree === 0) ready.push(next);
      }
    }
    expect(visited).toHaveLength(catalog.skills.length);
  });

  it('binds all 26 clarity-rewritten cards (cards[12..37]) to matching clarity reviewEvents without packet IDs or app jargon', () => {
    expect(catalog.cards).toHaveLength(38);
    expect(catalog.cards.slice(0, 12)).toEqual(baseline.cards.slice(0, 12));

    const rewritten = catalog.cards.slice(12);
    expect(rewritten).toHaveLength(26);

    for (const card of rewritten) {
      const reviewId = `review.clarity-2026-11.${card.id}`;
      const review = catalog.reviewEvents.find(e => e.id === reviewId) as {
        id: string;
        entityKind?: string;
        entityId?: string;
        reviewState?: string;
        sourceIds?: string[];
        payloadSha256?: string;
      } | undefined;

      expect(review, reviewId).toBeDefined();
      expect(review?.entityKind).toBe('card');
      expect(review?.entityId).toBe(card.id);
      expect(review?.reviewState).toBe('source_checked');
      expect(review?.payloadSha256).toBe(sha256(card));
      expect(Array.isArray(review?.sourceIds)).toBe(true);
      expect(review?.sourceIds).toContain(card.source);

      expect(card.front.trim().length).toBeGreaterThan(10);
      expect(card.back.trim().length).toBeGreaterThan(15);
      expect(card.front).not.toMatch(/\bS[1-9]\b/);
      expect(card.back).not.toMatch(/\bS[1-9]\b/);
      expect(card.front).not.toMatch(/\bthis app\b/i);
      expect(card.back).not.toMatch(/\bthis app\b/i);
    }
  });

  it('upgrades an existing 25a62bf SQLite SeiStore cleanly, flags rewritten cards stale, preserves snapshots, and supports keep or reset', async () => {
    mkdirSync(runtimeRoot, { recursive: true });
    const dir = mkdtempSync(resolve(runtimeRoot, 'test-cards-clarity-'));
    tempDirs.push(dir);
    const dbPath = resolve(dir, 'study.sqlite');

    let now = new Date('2026-11-20T12:00:00.000Z');
    const clock = () => now;

    // 25a62bf has cards[0..31]: 12 unchanged starter cards + 20 pre-rewrite cards[12..31].
    expect(baseline.cards).toHaveLength(32);
    const initialStore = await SeiStore.open(structuredClone(baseline), dbPath, clock);
    stores.push(initialStore);
    expect(initialStore.native.initialize()).toEqual({ initialized: baseline.cards.length });

    const initialQueue = initialStore.native.queue();
    const findInitial = (id: string) => initialQueue.queue.find(item => item.card.id === id)!;

    const unchangedTarget = findInitial(baseline.cards[0].id);
    const keepTarget = findInitial(baseline.cards[12].id);
    const resetTarget = findInitial(baseline.cards[13].id);

    const keepResponse = '  Original user response before clarity rewrite (keep).  ';
    const resetResponse = '  Original user response before clarity rewrite (reset).  ';

    const unchangedReceipt = initialStore.native.review({
      clientEventId: randomUUID(),
      cardId: unchangedTarget.card.id,
      cardFingerprint: unchangedTarget.cardFingerprint,
      expectedVersion: unchangedTarget.version,
      clientNow: initialQueue.serverNow,
      startedAt: initialQueue.serverNow,
      revealedAt: initialQueue.serverNow,
      revealed: true,
      response: 'Starter card response',
      hintCount: 0,
      assistance: [],
      rating: 3,
    });
    const keepPriorReceipt = initialStore.native.review({
      clientEventId: randomUUID(),
      cardId: keepTarget.card.id,
      cardFingerprint: keepTarget.cardFingerprint,
      expectedVersion: keepTarget.version,
      clientNow: initialQueue.serverNow,
      startedAt: initialQueue.serverNow,
      revealedAt: initialQueue.serverNow,
      revealed: true,
      response: keepResponse,
      hintCount: 0,
      assistance: [],
      rating: 4,
    });
    const resetPriorReceipt = initialStore.native.review({
      clientEventId: randomUUID(),
      cardId: resetTarget.card.id,
      cardFingerprint: resetTarget.cardFingerprint,
      expectedVersion: resetTarget.version,
      clientNow: initialQueue.serverNow,
      startedAt: initialQueue.serverNow,
      revealedAt: initialQueue.serverNow,
      revealed: true,
      response: resetResponse,
      hintCount: 0,
      assistance: [],
      rating: 4,
    });

    expect(keepPriorReceipt.schedule.reps).toBe(1);
    expect(keepPriorReceipt.schedule.state).toBe(2);
    expect(keepPriorReceipt.schedule.stability).toBeGreaterThan(0);
    expect(Date.parse(keepPriorReceipt.schedule.due)).toBeGreaterThan(Date.parse(initialQueue.serverNow));

    const beforeHistory = initialStore.native.history();
    initialStore.close();
    stores.splice(stores.indexOf(initialStore), 1);

    // Reopen the existing SQLite database against the updated catalog.json.
    now = new Date('2026-11-27T17:00:00.000Z');
    const upgradedStore = await SeiStore.open(structuredClone(catalog), dbPath, clock);
    stores.push(upgradedStore);

    // Prior snapshots and review events remain completely immutable.
    expect(upgradedStore.native.history()).toEqual(beforeHistory);
    expect(upgradedStore.native.history(keepTarget.card.id).at(-1)).toMatchObject({
      kind: 'review',
      cardFingerprint: keepTarget.cardFingerprint,
      cardSnapshot: baseline.cards[12],
      request: { response: keepResponse },
    });

    const upgradedQueue = upgradedStore.native.queue();
    expect(upgradedQueue.summary.total).toBe(baseline.cards.length);
    expect(upgradedQueue.summary.held).toBe(20);
    expect(upgradedQueue.held.every(item => item.stale && !item.missing && !item.suspended)).toBe(true);
    expect(upgradedQueue.held.map(item => item.card.id)).toEqual(baseline.cards.slice(12).map(c => c.id).sort());
    expect(upgradedQueue.held.some(item => item.card.id === unchangedTarget.card.id)).toBe(false);
    expect(upgradedStore.native.queue().queue.some(item => item.card.id === unchangedTarget.card.id)).toBe(true);
    expect(unchangedReceipt.schedule.due).toBe('2026-11-20T12:10:00.000Z');

    const staleKeep = upgradedQueue.held.find(item => item.card.id === keepTarget.card.id)!;
    const staleReset = upgradedQueue.held.find(item => item.card.id === resetTarget.card.id)!;
    expect(staleKeep.card).toEqual(catalog.cards[12]);
    expect(staleKeep.acknowledgedFingerprint).toBe(nativeContentVersion(baseline.cards[12]));
    expect(staleKeep.cardFingerprint).toBe(nativeContentVersion(catalog.cards[12]));
    expect(staleKeep.cardFingerprint).not.toBe(staleKeep.acknowledgedFingerprint);

    // Reviewing a stale card directly is blocked until resolved via keep/reset/suspend.
    expect(() =>
      upgradedStore.native.review({
        clientEventId: randomUUID(),
        cardId: staleKeep.card.id,
        cardFingerprint: staleKeep.cardFingerprint,
        expectedVersion: staleKeep.version,
        clientNow: upgradedQueue.serverNow,
        startedAt: upgradedQueue.serverNow,
        revealedAt: upgradedQueue.serverNow,
        revealed: true,
        response: 'Blocked stale review',
        hintCount: 0,
        assistance: [],
        rating: 3,
      }),
    ).toThrow(/Acknowledge/);

    // Resolving via keep retains the FSRS schedule while acknowledging the clarity rewrite.
    const keepReceipt = upgradedStore.native.control({
      clientEventId: randomUUID(),
      cardId: staleKeep.card.id,
      cardFingerprint: staleKeep.cardFingerprint,
      expectedVersion: staleKeep.version,
      clientNow: upgradedQueue.serverNow,
      action: 'keep',
    });
    expect(keepReceipt.schedule).toEqual(keepPriorReceipt.schedule);
    expect(keepReceipt.cardFingerprint).toBe(staleKeep.cardFingerprint);

    // Resolving via reset clears the FSRS schedule back to a fresh new-card state.
    const resetReceipt = upgradedStore.native.control({
      clientEventId: randomUUID(),
      cardId: staleReset.card.id,
      cardFingerprint: staleReset.cardFingerprint,
      expectedVersion: staleReset.version,
      clientNow: upgradedQueue.serverNow,
      action: 'reset',
    });
    expect(resetReceipt.schedule).toMatchObject({
      state: 0,
      reps: 0,
      lapses: 0,
      stability: 0,
      difficulty: 0,
      due: upgradedQueue.serverNow,
    });
    expect(resetReceipt.schedule).not.toEqual(resetPriorReceipt.schedule);
    expect(resetReceipt.cardFingerprint).toBe(staleReset.cardFingerprint);

    // Post-resolution queue removes both resolved cards from held and preserves historical snapshots.
    const afterResolution = upgradedStore.native.queue();
    expect(afterResolution.held.map(item => item.card.id)).not.toContain(staleKeep.card.id);
    expect(afterResolution.held.map(item => item.card.id)).not.toContain(staleReset.card.id);
    expect(afterResolution.queue.find(item => item.card.id === staleReset.card.id)?.schedule).toEqual(resetReceipt.schedule);

    const keepHistory = upgradedStore.native.history(staleKeep.card.id);
    expect(keepHistory.map(e => e.kind)).toEqual(['init', 'review', 'control']);
    expect(keepHistory[1].cardSnapshot).toEqual(baseline.cards[12]);
    expect(keepHistory[1].request).toMatchObject({ response: keepResponse });
    expect(keepHistory[2].cardSnapshot).toEqual(catalog.cards[12]);

    const resetHistory = upgradedStore.native.history(staleReset.card.id);
    expect(resetHistory.map(e => e.kind)).toEqual(['init', 'review', 'control']);
    expect(resetHistory[1].cardSnapshot).toEqual(baseline.cards[13]);
    expect(resetHistory[1].request).toMatchObject({ response: resetResponse });
    expect(resetHistory[2].cardSnapshot).toEqual(catalog.cards[13]);
    expect(resetHistory[2].log?.rating).toBe(0);

    // Enrolling remaining catalog cards (practice-gaps cards[32..37]) succeeds cleanly alongside resolved/held state.
    expect(upgradedStore.native.initialize()).toEqual({ initialized: 6 });
    expect(upgradedStore.native.queue().held.filter(i => i.stale)).toHaveLength(18);
    const snapshotHistory = upgradedStore.native.history();
    upgradedStore.native.rebuild();
    expect(upgradedStore.native.history()).toEqual(snapshotHistory);
  });

  it('flags all 26 rewritten cards (cards[12..37]) as stale when upgrading a pre-rewrite 38-card deck', () => {
    const preRewriteCatalog: Catalog = {
      ...structuredClone(catalog),
      cards: [...baseline.cards, ...practiceGapsModule.cards],
    };
    const s = new SeiStore(preRewriteCatalog, ':memory:', false, () => new Date('2026-11-20T12:00:00.000Z'));
    stores.push(s);
    expect(s.native.initialize()).toEqual({ initialized: 38 });

    Object.assign(preRewriteCatalog, structuredClone(catalog));
    const q = s.native.queue();
    expect(q.held).toHaveLength(26);
    expect(q.held.every(item => item.stale)).toBe(true);
    expect(q.held.map(item => item.card.id).sort()).toEqual(catalog.cards.slice(12).map(c => c.id).sort());
    expect(q.queue.map(item => item.card.id).sort()).toEqual(catalog.cards.slice(0, 12).map(c => c.id).sort());
  });
});
