import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {Catalog} from '../packages/shared/src/index.js';

// Exact bytes from clean base 25a62bf. These fixtures contain no learner data.
export const PRACTICE_GAPS_BASE_SHA256 = 'ecd0635a15c37c6f6bd966eaba1f79f943a36b0c34fdff99ee5f59c0f8dde331';
export const PRACTICE_GAPS_CONTRACT_SHA256 = 'd8559ffbe210a319645e98ae7df928892c076359fc6276e5f58b6582ee783cd5';

export function parsePracticeGapsBaseline(bytes: Uint8Array): Catalog {
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== PRACTICE_GAPS_BASE_SHA256) throw new Error(`Practice gaps baseline integrity verification failed: ${digest}`);
  return JSON.parse(Buffer.from(bytes).toString('utf8')) as Catalog;
}

export function readPracticeGapsBaseline(): Catalog {
  return parsePracticeGapsBaseline(readFileSync(new URL('./fixtures/catalog-25a62bf452e5dcc20c2ccad40dfdcffbb377674c.json', import.meta.url)));
}

export function verifyPracticeGapsContractFixture(): void {
  const bytes = readFileSync(new URL('./fixtures/coverage-contract-25a62bf452e5dcc20c2ccad40dfdcffbb377674c.ts', import.meta.url));
  if (createHash('sha256').update(bytes).digest('hex') !== PRACTICE_GAPS_CONTRACT_SHA256) {
    throw new Error('Practice gaps contract integrity verification failed');
  }
}
