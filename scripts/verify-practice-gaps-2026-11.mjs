// Offline checks for the practice-gaps-2026-11 slice. No Git, dependencies, network or learner files.
// node --experimental-strip-types --test-reporter=tap scripts/verify-practice-gaps-2026-11.mjs
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {resolve, sep} from 'node:path';
import {test} from 'node:test';
import {COVERAGE_CONTRACT_VERSION, SOURCE_COVERAGE_CONTRACT} from '../packages/shared/src/coverage-contract.ts';
import {SOURCE_COVERAGE_CONTRACT as baselineContract} from '../tests/fixtures/coverage-contract-25a62bf452e5dcc20c2ccad40dfdcffbb377674c.ts';
import {parsePracticeGapsBaseline, readPracticeGapsBaseline, verifyPracticeGapsContractFixture} from '../tests/practice-gaps-2026-11-baseline.ts';

const SLICE = 'practice-gaps-2026-11';
const FRAMEWORK = 'source.framework.2026-11-08';
const LABELS = [
  'Original unaided check; synthetic illustrative scenario, not an official examination item. ',
  'Original unaided check; unofficial practice question, not an official examination item. ',
];
const read = name => JSON.parse(readFileSync(name, 'utf8'));
const catalog = read('content/catalog.json');
const baseline = readPracticeGapsBaseline();
const module = read(`content/${SLICE}-module.json`);
const packet = read(`content/${SLICE}-sources.json`);
const reviewFile = read(`content/${SLICE}-review.json`);
const reviews = reviewFile.reviewEvents;
const checks = module.tasks;
const bindings = SOURCE_COVERAGE_CONTRACT.slice(baselineContract.length);
const canonical = value => JSON.stringify(value, (_key, v) => v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v);
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const objectiveOf = id => id.slice(8, 12);
const moduleLesson = objective => baseline.lessons.map(l => l.id).filter(id => id.includes(`obj${objective}`)).sort()[0];
const boundBefore = id => baselineContract.some(b => b.statementId === id && b.tasks.length > 0);

// Pinned from the approved content after independent model checks of every stem, key, distractor and citation.
const expected = {
  "taskCount": 38,
  "lawTaskCount": 3,
  "keyCounts": {
    "a": 10,
    "b": 9,
    "c": 9,
    "d": 10
  },
  "tasks": {
    "task.obj0010.text-discussion-design": {
      "key": "c",
      "statementId": "mtel56.obj.0010.ds.01",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.print-support-oral-retelling": {
      "key": "a",
      "statementId": "mtel56.obj.0010.ds.01",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.classroom-library-selection": {
      "key": "d",
      "statementId": "mtel56.obj.0010.ds.04",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.metacognitive-awareness-move": {
      "key": "b",
      "statementId": "mtel56.obj.0010.ds.04",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.after-think-aloud-modeling": {
      "key": "a",
      "statementId": "mtel56.obj.0010.ds.06",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.strategy-for-locating-facts": {
      "key": "d",
      "statementId": "mtel56.obj.0010.ds.06",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.poem-text-complexity": {
      "key": "b",
      "statementId": "mtel56.obj.0010.ds.03",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0010.fluency-practice-format": {
      "key": "c",
      "statementId": "mtel56.obj.0010.ds.05",
      "lessonId": "lesson.obj0010.reading-diagnosis.v1"
    },
    "task.obj0011.lab-procedure-feature": {
      "key": "b",
      "statementId": "mtel56.obj.0011.ds.03",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.poem-models": {
      "key": "d",
      "statementId": "mtel56.obj.0011.ds.03",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.run-on-instruction": {
      "key": "a",
      "statementId": "mtel56.obj.0011.ds.04",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.comparison-structure": {
      "key": "c",
      "statementId": "mtel56.obj.0011.ds.04",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.write-to-comprehend": {
      "key": "d",
      "statementId": "mtel56.obj.0011.ds.01",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.essay-organization": {
      "key": "a",
      "statementId": "mtel56.obj.0011.ds.02",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.technology-use": {
      "key": "c",
      "statementId": "mtel56.obj.0011.ds.05",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0011.writing-method-fit": {
      "key": "b",
      "statementId": "mtel56.obj.0011.ds.06",
      "lessonId": "lesson.obj0011.writing-process.v1"
    },
    "task.obj0012.framework-anticipated-need": {
      "key": "a",
      "statementId": "mtel56.obj.0012.ds.01",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.content-area-writing-standard": {
      "key": "c",
      "statementId": "mtel56.obj.0012.ds.01",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.social-instructional-scope": {
      "key": "b",
      "statementId": "mtel56.obj.0012.ds.02",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.standard-for-language-need": {
      "key": "d",
      "statementId": "mtel56.obj.0012.ds.02",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.level-descriptions-use": {
      "key": "c",
      "statementId": "mtel56.obj.0012.ds.02",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.language-objective-fit": {
      "key": "b",
      "statementId": "mtel56.obj.0012.ds.03",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.background-before-reading": {
      "key": "d",
      "statementId": "mtel56.obj.0012.ds.04",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0012.supplementary-material-choice": {
      "key": "a",
      "statementId": "mtel56.obj.0012.ds.05",
      "lessonId": "lesson.obj0012.content-language.v1"
    },
    "task.obj0001.endorsement-assignment-rule": {
      "key": "d",
      "statementId": "mtel56.obj.0001.ds.02",
      "lessonId": "lesson.obj0001.identification-shared.v1"
    },
    "task.obj0001.parent-program-choice": {
      "key": "b",
      "statementId": "mtel56.obj.0001.ds.02",
      "lessonId": "lesson.obj0001.identification-shared.v1"
    },
    "task.obj0001.iep-team-language": {
      "key": "a",
      "statementId": "mtel56.obj.0001.ds.02",
      "lessonId": "lesson.obj0001.identification-shared.v1"
    },
    "task.obj0005.shared-proficiency-planning": {
      "key": "c",
      "statementId": "mtel56.obj.0005.ds.01",
      "lessonId": "lesson.obj0005.profiles-environments.v1"
    },
    "task.obj0005.conversation-to-text-task": {
      "key": "b",
      "statementId": "mtel56.obj.0005.ds.01",
      "lessonId": "lesson.obj0005.profiles-environments.v1"
    },
    "task.obj0005.remark-about-verbs": {
      "key": "d",
      "statementId": "mtel56.obj.0005.ds.03",
      "lessonId": "lesson.obj0005.profiles-environments.v1"
    },
    "task.obj0005.newcomers-scheduled-apart": {
      "key": "a",
      "statementId": "mtel56.obj.0005.ds.05",
      "lessonId": "lesson.obj0005.profiles-environments.v1"
    },
    "task.obj0006.vocabulary-role-content": {
      "key": "c",
      "statementId": "mtel56.obj.0006.ds.02",
      "lessonId": "lesson.obj0006.vocabulary-talk.v1"
    },
    "task.obj0006.word-wall-use": {
      "key": "a",
      "statementId": "mtel56.obj.0006.ds.06",
      "lessonId": "lesson.obj0006.vocabulary-talk.v1"
    },
    "task.obj0006.word-guess-routine": {
      "key": "d",
      "statementId": "mtel56.obj.0006.ds.06",
      "lessonId": "lesson.obj0006.vocabulary-talk.v1"
    },
    "task.obj0007.group-role-exemption": {
      "key": "b",
      "statementId": "mtel56.obj.0007.ds.04",
      "lessonId": "lesson.obj0007.sheltered-planning.v1"
    },
    "task.obj0007.effort-standard": {
      "key": "a",
      "statementId": "mtel56.obj.0007.ds.04",
      "lessonId": "lesson.obj0007.sheltered-planning.v1"
    },
    "task.obj0008.text-comprehension-gap": {
      "key": "c",
      "statementId": "mtel56.obj.0008.ds.02",
      "lessonId": "lesson.obj0008.academic-discourse.v1"
    },
    "task.obj0008.iep-language-needs": {
      "key": "d",
      "statementId": "mtel56.obj.0008.ds.02",
      "lessonId": "lesson.obj0008.academic-discourse.v1"
    }
  },
  "cards": [
    "card.obj0002.el-status-and-disability.v1",
    "card.obj0002.slife-implications.v1",
    "card.obj0002.cultures-as-resources.v1",
    "card.obj0003.language-mixing-purposes.v1",
    "card.obj0003.first-family-meeting.v1",
    "card.obj0003.first-language-reading-at-home.v1"
  ],
  "newSources": [
    [
      "source.gaps.ela2017.2026-11-19",
      "https://www.doe.mass.edu/frameworks/ela/2017-06.pdf",
      "982bc93b255cc00864f1c6f9a25dca45d36b7900401232d6652055926721334b"
    ],
    [
      "source.gaps.mgl71a-s4.2026-11-19",
      "https://malegislature.gov/Laws/GeneralLaws/PartI/TitleXII/Chapter71A/Section4",
      "0a2aeb4fe18c875fc4ff7113eb0b1bc907c3f0dfe935a067524ad156c567b477"
    ],
    [
      "source.gaps.mgl71a-s5.2026-11-19",
      "https://malegislature.gov/Laws/GeneralLaws/PartI/TitleXII/Chapter71A/Section5",
      "52c559566043f840c276917cfac1fdb10637647593a969117bf9dbf3161142e0"
    ],
    [
      "source.gaps.acts2002-c386.2026-11-19",
      "https://malegislature.gov/Laws/SessionLaws/Acts/2002/Chapter386",
      "97ba48a3883d5278c5d6801f2e47a62afcc300d4870916678e79427b90220cbb"
    ],
    [
      "source.gaps.acts2017-c138.2026-11-19",
      "https://malegislature.gov/Laws/SessionLaws/Acts/2017/Chapter138",
      "65f29f2ec3d3669ade38d1cf61643a9865ad055c0040b4541aef1b1d768fd70f"
    ],
    [
      "source.gaps.mgl71b-s3.2026-11-19",
      "https://malegislature.gov/Laws/GeneralLaws/PartI/TitleXII/Chapter71B/Section3",
      "df39b2c9555814724d5fa13c0caead8ef0dcb13b58e838c30b0dc04ffa29fe88"
    ],
    [
      "source.gaps.cmr14.2026-11-19",
      "https://www.doe.mass.edu/lawsregs/603cmr14.html?section=all",
      "26d0229c95b61923a90e20f605e047388e6820c0704fae286bdea9fe99fdaf39"
    ],
    [
      "source.gaps.cmr7-14.2026-11-19",
      "https://www.doe.mass.edu/lawsregs/603cmr7.html?section=14",
      "e689d1ae0f8850edf6b0a2c55fc6c9c995724f3fa9742797b10437681a1f8e55"
    ],
    [
      "source.gaps.cmr7-08.2026-11-19",
      "https://www.doe.mass.edu/lawsregs/603cmr7.html?section=08",
      "81e04c5c7785c0bd361ee1140872f99f49ab18253f0e0a4f2e3597cdf4babbe7"
    ],
    [
      "source.gaps.cmr35-03.2026-11-19",
      "https://www.doe.mass.edu/lawsregs/603cmr35.html?section=03",
      "996621a5f402a0f9d9a5944e35ca71b2c39c71b210981ac3769a11718472edfb"
    ],
    [
      "source.gaps.idea-1414.2026-11-19",
      "https://sites.ed.gov/idea/statute-chapter-33/subchapter-ii/1414",
      "f0e004000bbbd2478d15bfd75d79eedc9f02b8c473e6ea9eb5a1723c828473f6"
    ],
    [
      "source.gaps.blueprint.2026-11-19",
      "https://www.doe.mass.edu/ele/blueprint/blueprint.docx",
      "2671d5e6178e8501283482028b3c4087d3bd1e2329136e6bb1c24828f00959d7"
    ],
    [
      "source.gaps.eric-ed350885.2026-11-19",
      "https://files.eric.ed.gov/fulltext/ED350885.pdf",
      "36f0c62257bb5c9219d45d46bffc6c6f134e20729ce68ace9b6426a7c9b0e403"
    ],
    [
      "source.gaps.cummins1981.2026-11-19",
      "https://files.eric.ed.gov/fulltext/ED249773.pdf",
      "2c8a466892c5c5b6f177ad783218754cc115cb0b4b83cfb193a28a59974bfc33"
    ],
    [
      "source.gaps.collier1995.2026-11-19",
      "https://files.eric.ed.gov/fulltext/ED394301.pdf",
      "d78937fa8a1b83da683a36699954b40fa9a11a1704192abc1e1f00b124c07111"
    ]
  ],
  "citedSources": [
    "source.framework.2026-11-08",
    "source.obj0001.s7.2026-11-08",
    "source.obj0001.s9.2026-11-08",
    "source.obj0002-0003.s4.2026-11-08",
    "source.obj0002-0003.s7.2026-11-08",
    "source.obj0002-0003.s8.2026-11-08",
    "source.obj0004-0006.s1.2026-11-08",
    "source.obj0004-0006.s2.2026-11-08",
    "source.obj0004-0006.s3.2026-11-08",
    "source.obj0004-0006.s5.2026-11-08",
    "source.obj0004-0006.s6.2026-11-08",
    "source.obj0004-0006.s7.2026-11-08",
    "source.obj0010-0013.s12.2026-11-08",
    "source.gaps.ela2017.2026-11-19",
    "source.gaps.mgl71a-s4.2026-11-19",
    "source.gaps.mgl71a-s5.2026-11-19",
    "source.gaps.acts2002-c386.2026-11-19",
    "source.gaps.acts2017-c138.2026-11-19",
    "source.gaps.mgl71b-s3.2026-11-19",
    "source.gaps.cmr14.2026-11-19",
    "source.gaps.cmr7-14.2026-11-19",
    "source.gaps.cmr7-08.2026-11-19",
    "source.gaps.cmr35-03.2026-11-19",
    "source.gaps.idea-1414.2026-11-19",
    "source.gaps.blueprint.2026-11-19",
    "source.gaps.eric-ed350885.2026-11-19",
    "source.gaps.cummins1981.2026-11-19",
    "source.gaps.collier1995.2026-11-19"
  ],
  "formerlyUnpractised": [
    "mtel56.obj.0001.ds.02",
    "mtel56.obj.0005.ds.01",
    "mtel56.obj.0005.ds.03",
    "mtel56.obj.0005.ds.05",
    "mtel56.obj.0006.ds.02",
    "mtel56.obj.0006.ds.06",
    "mtel56.obj.0007.ds.04",
    "mtel56.obj.0008.ds.02",
    "mtel56.obj.0010.ds.01",
    "mtel56.obj.0010.ds.04",
    "mtel56.obj.0010.ds.06",
    "mtel56.obj.0011.ds.03",
    "mtel56.obj.0011.ds.04",
    "mtel56.obj.0012.ds.01",
    "mtel56.obj.0012.ds.02"
  ],
  "familyCount": 34,
  "reusedFamilies": {
    "task.obj0005.shared-proficiency-planning": "task.obj0010.l1-transfer",
    "task.obj0012.supplementary-material-choice": "task.obj0010.l1-transfer",
    "task.obj0008.text-comprehension-gap": "task.social-academic",
    "task.obj0012.framework-anticipated-need": "task.social-academic",
    "task.obj0008.iep-language-needs": "task.shared-plan"
  },
  "sharedFamilies": [
    [
      "task.obj0012.social-instructional-scope",
      "task.obj0012.standard-for-language-need"
    ],
    [
      "task.obj0005.conversation-to-text-task",
      "task.obj0012.background-before-reading"
    ],
    [
      "task.obj0005.shared-proficiency-planning",
      "task.obj0012.supplementary-material-choice"
    ],
    [
      "task.obj0008.text-comprehension-gap",
      "task.obj0012.framework-anticipated-need"
    ]
  ],
  "reviewedFileSha256": {
    "module": "160cd3656d114d0a625a79086e7527e6f0ba1b32be4dc2d2a1e026c58702e7a6",
    "sources": "17b2677361c7311a94613f6255fbe50977fd18850736ab1dbb4ad9c6725869c2",
    "review": "931971d8ec9af95ef37344f00d4ec082112e877d7fde6559562858ec391ddcdd"
  },
  "bindingsSha256": "31be3f054d1f31dd8ffd5c570ed885c98f5e8bb495a8b36542ee98629dc1d6c9"
};

test('25a62bf fixtures preserve every earlier entity byte, order and coverage scope', () => {
  verifyPracticeGapsContractFixture();
  const bytes = readFileSync(new URL('../tests/fixtures/catalog-25a62bf452e5dcc20c2ccad40dfdcffbb377674c.json', import.meta.url));
  // Buffer.equals, not deepEqual: a deep comparison of megabyte buffers that differ widely does not terminate usefully.
  assert.ok(bytes.equals(Buffer.from(JSON.stringify(baseline, null, 2) + '\n')), 'the 25a62bf catalog fixture is not canonical two-space JSON');
  assert.ok(readFileSync('content/catalog.json').equals(Buffer.from(JSON.stringify(catalog, null, 2) + '\n')),
    'content/catalog.json is not canonical two-space JSON with LF line endings and one final newline');
  for (const changed of [Buffer.concat([bytes, Buffer.from('\n')]), Buffer.from(JSON.stringify(baseline)), Buffer.from('{')]) {
    assert.throws(() => parsePracticeGapsBaseline(changed), /integrity/);
  }
  const additions = {...module, sources: packet.sources, reviewEvents: reviews};
  for (const [key, rows] of Object.entries(baseline)) {
    if (key === 'cards') {
      assert.equal(JSON.stringify(catalog.cards.slice(0, 12)), JSON.stringify(rows.slice(0, 12)), key);
      assert.deepEqual(
        catalog.cards.slice(0, rows.length).map(({id, source, tags}) => ({id, source, tags})),
        rows.map(({id, source, tags}) => ({id, source, tags})),
        key,
      );
      const slice = catalog.cards.slice(rows.length);
      assert.deepEqual(
        slice.map(({id, source, tags}) => ({id, source, tags})),
        additions.cards.map(({id, source, tags}) => ({id, source, tags})),
        key,
      );
      assert.ok(slice.every(c => c.front.trim().length > 0 && c.back.trim().length > 0), key);
      assert.equal(catalog.cards.length, rows.length + additions.cards.length, key);
      continue;
    }
    assert.equal(JSON.stringify(Array.isArray(rows) ? catalog[key].slice(0, rows.length) : catalog[key]), JSON.stringify(rows), key);
    if (key in additions) {
      if (key === 'reviewEvents') {
        assert.deepEqual(catalog.reviewEvents.slice(rows.length, rows.length + additions.reviewEvents.length), additions.reviewEvents, key);
        const clarityEvents = catalog.reviewEvents.slice(rows.length + additions.reviewEvents.length);
        assert.equal(clarityEvents.length, 26, 'expected 26 additive clarity reviewEvents');
        assert.ok(clarityEvents.every(e => typeof e.id === 'string' && e.id.startsWith('review.clarity-2026-11.')), key);
      } else {
        assert.deepEqual(catalog[key].slice(rows.length), additions[key], key);
        assert.equal(catalog[key].length, rows.length + additions[key].length, key);
      }
    } else assert.deepEqual(key === 'prerequisites' ? catalog[key].slice(0, rows.length) : catalog[key], rows, key);
  }
  assert.deepEqual(Object.keys(catalog), Object.keys(baseline));
  assert.deepEqual(SOURCE_COVERAGE_CONTRACT.slice(0, baselineContract.length), baselineContract);
  assert.equal(COVERAGE_CONTRACT_VERSION, 3);
  // The reviewed wording itself is pinned: the three slice files byte for byte, and the appended bindings.
  for (const [name, sha] of Object.entries(expected.reviewedFileSha256)) {
    assert.equal(createHash('sha256').update(readFileSync(`content/${SLICE}-${name}.json`)).digest('hex'), sha, `${name}: file differs from the bytes that were reviewed`);
  }
  assert.equal(digest(bindings), expected.bindingsSha256, 'appended coverage bindings differ from the reviewed wording');
});

test('four-option checks and recall cards add no lessons, cases, writing tasks or learner records', () => {
  assert.deepEqual(Object.keys(module).sort(), ['cards', 'lessons', 'tasks']);
  assert.deepEqual(module.lessons, []);
  assert.deepEqual(checks.map(t => t.id), Object.keys(expected.tasks));
  assert.deepEqual(module.cards.map(c => c.id), expected.cards);
  assert.equal(checks.length, expected.taskCount);
  assert.equal(module.cards.length, 6);
  const sourceIds = packet.packetBindings.map(b => b.sourceId);
  for (const item of checks) {
    assert.deepEqual(Object.keys(item).sort(), ['answerKey', 'familyId', 'id', 'kind', 'lessonId', 'noveltyKind', 'options', 'prompt', 'reviewState', 'skillIds', 'sourceRefs', 'title', 'version'], item.id);
    assert.equal(item.kind, 'mc');
    assert.equal(item.version, 1);
    assert.equal(item.reviewState, 'source_checked');
    assert.match(item.id, /^task\.obj00(?:0[1-9]|1[0-2])\.[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.equal(item.lessonId, moduleLesson(objectiveOf(item.id)), item.id);
    assert.equal(item.lessonId, expected.tasks[item.id].lessonId, item.id);
    assert.ok(item.sourceRefs.length >= 2 && item.sourceRefs.every(id => sourceIds.includes(id)), item.id);
    assert.equal(item.sourceRefs[0], FRAMEWORK);
    assert.ok(item.skillIds.length && item.skillIds.every(id => baseline.skills.some(s => s.id === id)), item.id);
  }
});

test('source snapshots are identified by URL and by a SHA-256 computed from retrieved bytes, with honest provenance', () => {
  assert.deepEqual(packet.sources.map(s => [s.id, s.url, s.sha256]), expected.newSources);
  assert.deepEqual(packet.packetBindings.map(b => b.sourceId), expected.citedSources);
  assert.deepEqual([...new Set(checks.flatMap(t => t.sourceRefs).concat(module.cards.map(c => c.source)))].sort(), [...expected.citedSources].sort());
  for (const b of packet.packetBindings) {
    const s = catalog.sources.find(s => s.id === b.sourceId);
    assert.ok(s, b.sourceId);
    assert.equal(b.url, s.url);
    assert.equal(b.sha256, s.sha256);
    assert.ok(b.supportingExcerpts.length > 0, b.sourceId);
    const added = packet.sources.find(n => n.id === b.sourceId);
    const earlier = baseline.sources.find(old => old.id === b.sourceId);
    assert.ok(Boolean(added) !== Boolean(earlier), b.sourceId);
    if (earlier) assert.deepEqual(s, earlier, `${b.sourceId}: an existing snapshot is reused unchanged`);
    else for (const excerpt of b.supportingExcerpts) assert.ok(added.supportingExcerpts.some(e => e.id === excerpt.id && e.text === excerpt.text), `${b.sourceId}: ${excerpt.id}`);
  }
  for (const s of packet.sources) {
    assert.match(s.id, /^source\.gaps\.[a-z0-9-]+\.2026-11-19$/);
    assert.ok(!baseline.sources.some(old => old.id === s.id || (old.url === s.url && old.sha256 === s.sha256)), s.id);
    assert.equal(baseline.sources.filter(old => old.title === s.title).length + packet.sources.filter(n => n.title === s.title).length, 1, `${s.id}: title must be unique`);
    assert.match(s.sha256, /^[0-9a-f]{64}$/);
    // The logged download instant, which falls on 2026-11-19 in the recorded time zone.
    assert.match(s.retrievedAt, /^2026-11-(?:19|20)T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);
    assert.equal(s.retrievalTimezone, 'America/New_York');
    assert.equal(new Intl.DateTimeFormat('en-CA', {timeZone: s.retrievalTimezone}).format(new Date(s.retrievedAt)), '2026-11-19');
    assert.equal(s.reviewState, 'source_compared');
    assert.match(s.provenance, /Retrieved by Claude/);
    assert.match(s.provenance, /not human review/i);
    assert.doesNotMatch(s.provenance, /supplied by the user/i);
    assert.match(s.hashProvenance, /computed from the downloaded bytes/i);
    assert.ok(s.supportingExcerpts.length > 0 && s.supportingExcerpts.every(e => e.kind === 'verbatim_excerpt_machine_checked' && e.text.length > 20));
    assert.equal(s.excerpt, s.supportingExcerpts.map(e => e.text).join('\n\n'));
    for (const e of s.supportingExcerpts) assert.ok(packet.packetBindings.find(b => b.sourceId === s.id).supportingExcerpts.some(x => x.id === e.id), `${s.id}: ${e.id} is recorded but not used`);
  }
  // Only line feeds, printable ASCII and the section sign may occur: this excludes CR, tabs, a byte-order mark and encoding damage.
  for (const name of ['module', 'sources', 'review']) assert.doesNotMatch(readFileSync(`content/${SLICE}-${name}.json`, 'utf8'), /[^\n\x20-\x7e§]/, name);
});

test('model comparisons bind final sources, tasks and cards without claiming human review', () => {
  const groups = {source: packet.sources, task: module.tasks, card: module.cards};
  const entities = Object.entries(groups).flatMap(([kind, rows]) => rows.map(row => ({kind, row})));
  assert.equal(reviews.length, entities.length);
  assert.equal(new Set(reviews.map(r => r.entityId)).size, entities.length);
  assert.equal(new Set(reviews.map(r => r.id)).size, entities.length);
  assert.equal(reviewFile.packetPayloadSha256, digest(packet));
  assert.equal(reviewFile.packetId, packet.packetId);
  assert.match(reviewFile.retrievalProvenance, /Retrieved by Claude/);
  assert.match(reviewFile.reviewLimits, /not human review/i);
  for (const {kind, row} of entities) {
    const r = reviews.find(e => e.entityId === row.id);
    assert.equal(r?.entityType, kind, row.id);
    assert.equal(r.id, `review.${SLICE}.${kind}.${row.id}.v1`);
    assert.equal(r.reviewerKind, 'model');
    assert.equal(r.payloadSha256, digest(row), row.id);
    assert.match(JSON.stringify(r), /not human review/i);
    assert.doesNotMatch(JSON.stringify(r), /supplied by the user|human[- ]reviewed by/i);
    assert.ok(Date.parse(r.createdAt) <= Date.now() && Date.parse(r.createdAt) >= Date.parse('2026-11-19T00:00:00Z'), `${row.id}: review time must be a past instant`);
    assert.ok(r.comparedSourceIds.length && r.comparedSourceIds.every(id => catalog.sources.some(s => s.id === id)));
    assert.equal(r.sourceVersionId, r.comparedSourceIds[0]);
    assert.deepEqual(r.comparedSourceIds, kind === 'task' ? row.sourceRefs : [kind === 'card' ? row.source : row.id], row.id);
  }
  assert.equal(catalog.tasks.some(t => t.reviewState === 'human_reviewed'), false);
});

test('every check keeps its pinned key and gives a distinct source-cited reason for each option', () => {
  const counts = {a: 0, b: 0, c: 0, d: 0};
  for (const item of checks) {
    assert.deepEqual(item.answerKey.accepted, [expected.tasks[item.id].key], item.id);
    counts[item.answerKey.accepted[0]]++;
    assert.deepEqual(item.options.map(o => o.id), ['a', 'b', 'c', 'd'], item.id);
    assert.equal(new Set(item.options.map(o => o.text.trim().toLowerCase())).size, 4, item.id);
    assert.equal(new Set(item.options.map(o => /[.!?]$/.test(o.text.trim()))).size, 1, `${item.id}: mixed end punctuation`);
    assert.equal(item.noveltyKind, 'familiar');
    assert.ok(LABELS.some(label => item.prompt.startsWith(label)), `${item.id}: unlabeled prompt`);
    assert.match(item.prompt, /[?:]$/);
    assert.doesNotMatch(item.prompt, /\b(?:NOT|EXCEPT|LEAST)\b/, item.id);
    const wrong = item.options.filter(o => !item.answerKey.accepted.includes(o.id));
    assert.deepEqual(Object.keys(item.answerKey.wrongFeedback).sort(), wrong.map(o => o.id).sort());
    const explanations = [item.answerKey.feedback, ...Object.values(item.answerKey.wrongFeedback)];
    assert.equal(new Set(explanations).size, 4);
    for (const explanation of explanations) {
      assert.ok(explanation.length > 70);
      const cited = explanation.match(/source\.[A-Za-z0-9.-]*\d/g) ?? [];
      assert.ok(cited.length > 0 && cited.every(id => item.sourceRefs.includes(id)), `${item.id}: every cited source must be one of the task's sourceRefs`);
      assert.doesNotMatch(explanation, /\b[Oo]ption [A-Da-d]\b|\b(?:choice|answer) [A-D]\b|\b[A-D] is (?:in)?correct\b/, `${item.id}: refers to an option letter`);
    }
    for (const ref of item.sourceRefs) assert.ok(explanations.some(text => text.includes(ref)), `${item.id}: ${ref} is never cited`);
  }
  assert.deepEqual(counts, expected.keyCounts);
  assert.ok(Math.max(...Object.values(counts)) - Math.min(...Object.values(counts)) <= 2, 'answer positions stay balanced');
  assert.equal(new Set(checks.map(t => t.familyId)).size, expected.familyCount);
  for (const item of checks) {
    const earlier = expected.reusedFamilies[item.id];
    if (earlier) assert.equal(item.familyId, baseline.tasks.find(t => t.id === earlier).familyId, `${item.id}: repeats an existing decision`);
    else assert.ok(!baseline.tasks.some(t => t.familyId === item.familyId), `${item.id}: a new decision uses a new family`);
    const siblings = checks.filter(t => t.familyId === item.familyId).map(t => t.id);
    if (siblings.length > 1) assert.ok(expected.sharedFamilies.some(group => siblings.every(id => group.includes(id))), `${item.id}: unpinned shared family`);
  }
  for (const group of expected.sharedFamilies) assert.equal(new Set(group.map(id => checks.find(t => t.id === id).familyId)).size, 1);
  const titles = catalog.tasks.map(t => t.title.trim().toLowerCase());
  assert.equal(new Set(titles).size, titles.length, 'task titles stay unique');
  for (const item of checks) assert.doesNotMatch(item.title, /name the distinction|recall the responsibility/i);
});

test('new content keeps official wording, legal sourcing and non-stereotyping limits', () => {
  assert.deepEqual(catalog.statements, baseline.statements);
  assert.deepEqual(catalog.skills, baseline.skills);
  assert.deepEqual(catalog.lessons, baseline.lessons);
  const text = checks.flatMap(t => [t.prompt, ...t.options.map(o => o.text), t.answerKey.feedback, ...Object.values(t.answerKey.wrongFeedback)]).join('\n');
  for (const unsupported of [
    /therefore (?:the (?:student|learner) )?(?:has|must have) (?:low ability|a disability|trauma)/i,
    /(?:nationality|language background) (?:proves|determines|reveals) (?:ability|disability|trauma|personality|cultural traits)/i,
    /(?:all|every) (?:Spanish|Chinese|Arabic|Portuguese)[- ]speaking (?:students?|learners?) (?:are|have|prefer)/i,
    /(?:Entering|PL1|PL2) (?:means|proves|indicates) (?:low intelligence|low cognitive ability|a disability)/i,
    /research[- ]proven|proven to (?:work|raise|improve)/i,
  ]) assert.doesNotMatch(text, unsupported);
  assert.doesNotMatch(JSON.stringify(module), /\$166|effect size of \d|\b\d+ SIOP features/i);
  // JSON.stringify escapes control characters and unpaired surrogates (both rejected by hosted jsonb storage);
  // only the line break used to set off an exhibit is allowed.
  assert.doesNotMatch(JSON.stringify(module), /\\u00[01][0-9a-f]|\\ud[89a-f][0-9a-f]{2}|\\[tbfr]/i);
  const law = checks.filter(t => expected.tasks[t.id].statementId === 'mtel56.obj.0001.ds.02');
  for (const item of law) {
    const legal = item.sourceRefs.filter(id => /^source\.gaps\.(?:mgl|acts|cmr|idea)/.test(id));
    assert.ok(legal.length > 0, `${item.id}: a law item must cite a statute or regulation snapshot`);
    assert.ok(legal.some(id => item.answerKey.feedback.includes(id)), `${item.id}: the key explanation must cite the law`);
  }
});

test('six cards for Objectives 0002 and 0003 retain native shape and exact source bindings', () => {
  for (const objective of ['0002', '0003']) assert.equal(module.cards.filter(c => c.tags.includes(`objective::${objective}`)).length, 3);
  assert.equal(baseline.cards.filter(c => c.tags.includes('objective::0002') || c.tags.includes('objective::0003')).length, 0);
  for (const card of module.cards) {
    assert.deepEqual(Object.keys(card).sort(), ['back', 'front', 'id', 'source', 'tags']);
    assert.match(card.id, /^card\.obj000[23]\.[a-z0-9]+(?:-[a-z0-9]+)*\.v1$/);
    assert.ok(card.front.length > 15 && card.back.length > 35);
    assert.ok(catalog.sources.some(s => s.id === card.source && s.excerpt.length > 20));
    const skillTag = card.tags.find(tag => tag.startsWith('skill::'));
    assert.ok(baseline.skills.some(s => s.id === `sei.skill.${skillTag?.slice(7)}`));
    assert.deepEqual(card.tags, [`objective::${card.id.slice(8, 12)}`, skillTag, 'version::1', 'sei-study-lab']);
    assert.ok(reviews.find(r => r.entityId === card.id).comparedSourceIds.includes(card.source));
    assert.doesNotMatch(card.back, /\$\d|\b\d+ (?:hours?|minutes?|years?)\b/i);
  }
});

test('practice-only bindings give every formerly unpractised statement a reviewed check and keep explicit gaps', () => {
  const official = baseline.statements.filter(s => /^mtel56\.obj\.00(?:0[1-9]|1[0-2])\./.test(s.id));
  assert.equal(official.length, 59);
  const unpractised = official.filter(s => !boundBefore(s.id)).map(s => s.id);
  assert.deepEqual(unpractised, expected.formerlyUnpractised);
  assert.equal(bindings.length, checks.length);
  for (const id of unpractised) assert.ok(bindings.some(b => b.statementId === id), `${id}: still has no practice`);
  for (const [index, b] of bindings.entries()) {
    const item = checks[index];
    const statement = official.find(s => s.id === b.statementId);
    assert.ok(statement, b.statementId);
    assert.equal(b.statementId, expected.tasks[item.id].statementId, item.id);
    assert.equal(b.statementVersion, statement.version);
    assert.equal(b.sourceVersionId, statement.sourceVersionId);
    assert.equal(b.sourceVersion, '2026-11-08');
    assert.ok(b.scope.length > 40 && b.remainingGap.length > 40);
    assert.deepEqual(b.lessons, [], `${item.id}: practice-only bindings claim no lesson instruction`);
    assert.deepEqual(b.tasks, [{taskId: item.id, taskVersion: 1, skillId: b.tasks[0].skillId}]);
    assert.ok(item.skillIds.includes(b.tasks[0].skillId), item.id);
    assert.equal(objectiveOf(item.id), b.statementId.slice(11, 15), `${item.id}: different objective`);
    assert.ok(!baseline.tasks.some(t => t.id === b.tasks[0].taskId), 'new bindings name only new tasks');
  }
  const lawGaps = bindings.filter(b => b.statementId === 'mtel56.obj.0001.ds.02').map(b => b.remainingGap);
  assert.equal(lawGaps.length, expected.lawTaskCount);
  for (const gap of lawGaps) assert.match(gap, /statute|regulation|IDEA|law/i);
  assert.doesNotMatch(bindings.map(b => b.remainingGap).join('\n'), /monitoring durations/i);
});

test('append recipe preserves baseline, is idempotent and rejects task, source, card and review conflicts before writes', () => {
  const root = realpathSync('tests');
  const dir = mkdtempSync(resolve(root, '.authoring-gaps-'));
  if (!realpathSync(dir).startsWith(root + sep)) throw new Error('Unsafe source-only cleanup target');
  try {
    const prefixes = ['obj0001', 'obj0002-0003', 'obj0004-0006', 'obj0007-0009', 'obj0010-0013', SLICE];
    const names = ['author-seed.ts', ...prefixes.flatMap(prefix => [`${prefix}-sources.json`, `${prefix}-module.json`, `${prefix}-review.json`])];
    for (const name of names) copyFileSync(resolve('content', name), resolve(dir, name));
    const path = resolve(dir, 'catalog.json');
    writeFileSync(path, JSON.stringify(baseline, null, 2) + '\n');
    const run = () => execFileSync(process.execPath, ['--experimental-strip-types', resolve(dir, 'author-seed.ts')], {cwd: dir, stdio: 'pipe'});
    run();
    const first = readFileSync(path);
    const seeded = JSON.parse(first.toString('utf8'));
    for (const [key, value] of Object.entries(seeded)) {
      if (key === 'prerequisites' || key === 'reviewEvents') {
        assert.deepEqual(catalog[key].slice(0, value.length), value, key);
      } else if (key === 'cards') {
        assert.deepEqual(catalog.cards.slice(0, 12), seeded.cards.slice(0, 12), key);
        assert.deepEqual(catalog.cards.map(({id, source, tags}) => ({id, source, tags})), seeded.cards.map(({id, source, tags}) => ({id, source, tags})), key);
      } else {
        assert.deepEqual(value, catalog[key], key);
      }
    }
    assert.ok(first.equals(Buffer.from(JSON.stringify(seeded, null, 2) + '\n')), 'the recipe output is not canonical two-space JSON');
    run();
    assert.ok(readFileSync(path).equals(first), 'a second recipe run changed the catalog bytes');
    for (const [kind, id] of [['tasks', checks[0].id], ['sources', packet.sources[0].id], ['cards', module.cards[0].id], ['reviewEvents', reviews[0].id]]) {
      const conflict = structuredClone(seeded);
      conflict[kind].find(row => row.id === id).unexpectedConflict = true;
      const bytes = JSON.stringify(conflict);
      writeFileSync(path, bytes);
      assert.throws(run, /Immutable catalog conflict/);
      assert.equal(readFileSync(path, 'utf8'), bytes);
    }
    for (const [kind, field] of [['tasks', 'prompt'], ['cards', 'back']]) {
      writeFileSync(path, first);
      const changed = structuredClone(module);
      changed[kind][0][field] += ' Unreviewed mutation.';
      writeFileSync(resolve(dir, `${SLICE}-module.json`), JSON.stringify(changed));
      assert.throws(run, /Missing or stale model comparison/);
      assert.ok(readFileSync(path).equals(first), 'a rejected stale review still wrote the catalog');
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
