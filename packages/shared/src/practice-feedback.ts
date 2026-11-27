/** Shared privacy notice, warning, and verdict labels for optional practice AI coaching. */
export const PRACTICE_AI_PRIVACY_NOTICE =
  "Sends this practice prompt, its reference notes/sources, and your written response to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.";

export const PRACTICE_AI_WARNING =
  'Provisional AI coaching. Unofficial—does not change your recorded attempt or establish independent evidence.';

export type PracticeVerdict = 'on_track' | 'close' | 'needs_work';

export const PRACTICE_VERDICT_LABELS: Record<PracticeVerdict, string> = {
  on_track: 'On track',
  close: 'Close',
  needs_work: 'Needs work',
};
