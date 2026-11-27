/** Shared privacy notice, warning, and verdict labels for optional practice AI coaching. */
export const PRACTICE_AI_PRIVACY_NOTICE =
  "Sends this practice prompt, its reference notes/sources, and your written response to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.";

export const PRACTICE_FOLLOWUP_PRIVACY_NOTICE =
  "Sends this practice prompt, connected lesson excerpt, reference notes/sources, your submitted answer, initial coaching, and follow-up conversation to DeepSeek. DeepSeek (Hangzhou DeepSeek AI Co.) states that it processes and stores data in the People's Republic of China. Do not include names or student information.";

export const PRACTICE_AI_WARNING =
  'Provisional AI coaching. Unofficial—does not change your recorded attempt or establish independent evidence.';

export const PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGES = 14;
export const PRACTICE_FOLLOWUP_MAX_HISTORY_MESSAGE_CHARS = 1600;
export const PRACTICE_FOLLOWUP_MAX_QUESTION_CHARS = 1500;
export const PRACTICE_FOLLOWUP_MAX_REPLY_CHARS = 1400;

export type PracticeVerdict = 'on_track' | 'close' | 'needs_work';

export type PracticeFollowupTurn = {
  role: 'user' | 'assistant';
  content: string;
};

export type PracticeInitialCoaching = {
  verdict?: string;
  feedback?: string;
  nextStep?: string;
};

export type PracticeFollowupResult = {
  reply: string;
  model: string;
  remainingPracticeRequestsToday: number;
  warning: string;
};

export const PRACTICE_VERDICT_LABELS: Record<PracticeVerdict, string> = {
  on_track: 'On track',
  close: 'Close',
  needs_work: 'Needs work',
};
