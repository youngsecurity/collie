// AN UNSENT ANSWER, KEPT WHILE ITS CARD IS OFF SCREEN (this fork, issue 184).
//
// A question card keeps its answer editor in component state. Tapping "Show entire history" opens
// another route, the card unmounts, and the answer the person was writing went with it. This module
// keeps the open editor's state per pane and per card kind, so the card that mounts again over the
// SAME question opens with the same text and caret.
//
// Three rules:
//   1. In memory only. Nothing is written to storage, sent to the bridge or counted anywhere: an
//      answer is the person's own words. A reload forgets it, as it forgets the card.
//   2. One question only. A kept answer is given back to the question it was written for and to no
//      other: a card that mounts over a different question gets nothing, and the kept answer is dropped.
//      The question is known by its words, its step and its choices (`answerIdentity`): the same words
//      asked again with other choices are another question.
//   3. Nothing is sent from here. Giving the text back fills the editor; Send stays the person's tap,
//      and the editor's own checks (the field moved, the question moved) run on it as before.

import { paneScopeKey, type Scope } from "./scope";

/** The question an answer is for: its text, and the step or core that tells two alike apart. */
export interface AnswerQuestion {
  question: string;
  step: string;
}

/** What tells one question from another: its words, its step, and its choices as the card reads them. */
export function answerIdentity(asked: AnswerQuestion, choices: string): string {
  return [asked.question, asked.step, choices].join("\u0000");
}

/** What an open answer editor holds. */
export interface KeptAnswer {
  /** The question the answer is kept for ({@link answerIdentity}). */
  identity: string;
  draft: string;
  /** What the terminal's field held when the editor opened over it. */
  seenText: string;
  /** The question the editor was opened over. */
  asked: AnswerQuestion;
  /** The caret or selection in the draft, start and end; null before the field reported one. */
  selection: readonly [number, number] | null;
  /** What a refused Send found the field holding, still shown as a notice; null when none is. */
  moved: string | null;
  /** The question a refused Send found the dialog on, still shown as a notice; null when none is. */
  questionMoved: string | null;
}

/** How many answers are kept at once: one card per pane is open at a time, so this is about 24 panes. */
const MAX_KEPT = 24;

const kept = new Map<string, KeptAnswer>();

/** The key of one card on one pane: the machine and session, the pane, the card's kind. */
export function answerDraftKey(paneId: string, scope: Scope | undefined, card: string): string {
  return `${paneScopeKey(scope, paneId)}\u0000${card}`;
}

/** Keep `answer` under `key`, replacing what was there. The oldest entry goes when the map is full. */
export function keepAnswer(key: string, answer: KeptAnswer): void {
  kept.delete(key);
  kept.set(key, answer);
  if (kept.size > MAX_KEPT) {
    const oldest = kept.keys().next();
    if (oldest.done !== true) kept.delete(oldest.value);
  }
}

/**
 * The answer kept under `key`, when it was written for the question `identity` names. An answer kept
 * for another question is dropped and null is returned: it must never reach a question it was not
 * written for.
 */
export function keptAnswer(key: string, identity: string): KeptAnswer | null {
  const found = kept.get(key);
  if (found === undefined) return null;
  if (found.identity === identity) return found;
  kept.delete(key);
  return null;
}

/** Whether an answer is kept under `key`, for whichever question. */
export function hasAnswer(key: string): boolean {
  return kept.has(key);
}

/** Forget the answer under `key`: it was sent, or the person closed the editor. */
export function dropAnswer(key: string): void {
  kept.delete(key);
}

/** Forget everything (tests). */
export function resetKeptAnswers(): void {
  kept.clear();
}
