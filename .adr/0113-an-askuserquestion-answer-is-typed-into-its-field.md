# 0113: an AskUserQuestion answer is typed into its field

- **Status:** Accepted
- **Date:** 2026-10-14
- **Shipped in:** 1.24.0
- **Trail:** the 2026-09-26 rule that AskUserQuestion's `Type something.` row is "read, shown, and
  never typed into" (`web/src/lib/grammar/PLAN_FEEDBACK_NOTES.md`, `CLAUDE.md`), against an
  operator who answers interviews from the phone and could only pick a preset or end the whole
  interview with "Chat about this" ·
  `web/src/lib/answer-field.ts` · `web/src/lib/prompt-action.ts` ·
  `web/src/lib/wizard-action.ts` · `web/src/lib/multi-select-action.ts` ·
  `web/src/lib/harness/claude/prompt-select.ts` · `web/src/lib/harness/claude/wizard.ts` ·
  `web/src/lib/harness/claude/multi-select.ts` ·
  [`ASK_FIELD_NOTES.md`](../web/src/lib/grammar/ASK_FIELD_NOTES.md) ·
  [ADR 0053](./0053-an-unread-dialog-still-has-a-way-out.md)

## Context

Claude Code's AskUserQuestion dialog ends its options with a text field, `N. Type something.`. In
the terminal you can type your own answer there, per question, and keep going through a
multi-question interview. Collie modelled the row so a focused field could lock the option
buttons, but it never typed into it: the single-question card refused the send, the wizard dropped
the row, and the multi-select card dropped it too. From the phone the only ways out of a question
were its presets and "Chat about this", which ends every remaining question at once.

The rule was not arbitrary. The sibling row on the plan dialog cannot be cleared (Backspace at the
caret's position 0 is a no-op), and a digit sent while a field has focus is typed as text. Both
facts were measured; neither had been measured on this row. Measured on Claude Code 2.1.299, a
keystroke at a time (`ASK_FIELD_NOTES.md`):

- On a single question and a wizard step, the field's digit focuses an EMPTY field and answers
  nothing; typing then `Enter` answers with the typed text (a wizard also advances one step).
- The same digit on a field that already HOLDS text answers with that text at once. No other
  keystroke on this dialog commits an answer so silently.
- On a multi-select question the digit only ticks the field's checkbox; the pointer has to be
  walked onto the row. Typing into an empty field ticks it; `Enter` toggles the tick.
- `ctrl+u` and `ctrl+k` clear the current visual line of the field. Repeated rounds of the pair
  empty even a wrapped value from any caret position, and are no-ops on an empty field.

## Decision

1. **Collie types an answer into AskUserQuestion's field**, on a single question, on a wizard's
   single-choice step and on a multi-select question (standalone or a wizard step). Every other
   harness's free-text row keeps its `free-text` purpose and stays untyped; their recipes were
   never measured.
2. **The field's digit is sent only while the field is empty.** A filled field is reached by a
   bounded, verified walk of `Up`/`Down`, never by its digit.
3. **A filled field is cleared only when it holds exactly the text the person saw when they
   tapped.** Anything else means someone at the desk is mid-sentence, and the send is refused with
   nothing cleared. The clear is rounds of `ctrl+u ctrl+k`, each re-read, capped.
4. **Typing waits for a verified focused field, and the commit waits for the exact text.** The
   `Enter` that answers (single, wizard) is bound to the read that proved the text. On a
   multi-select question nothing is committed: the row is filled and ticked, and the person still
   taps Next or Submit.

## Consequences

- The phone can answer a whole interview in its own words, and can change an earlier typed answer.
- A desk user mid-sentence costs the phone a refusal, never their text. The equality check is the
  only thing that protects them, so it must not be relaxed to "the field is non-empty".
- Wizard step arrows lock while the field has focus, because `Left` then moves the caret instead
  of the step.
- Revisit this if Claude Code changes what the field's digit does on a filled field, or adds a
  single key that clears the whole field; both are in `ASK_FIELD_NOTES.md`'s re-walk list.

## Addendum (2026-10-20, maintainer)

This addendum answers the two questions from the pull request thread. Nothing above is rewritten.

1. **Receipt.** A typed answer goes out through the one key path, keys plus a reply. It carries
   no request id, like every key tap today. The Ask v1 receipt is not used. The long-term design
   lists key taps as one open item for all of them, not new here.
2. **Claude only.** The feature is on only when the reader emits `purpose: "answer"` and a
   `field`. Today only the Claude reader does that. The measured keys live in the shared action
   modules: `ctrl+u ctrl+k`, the digit behaviour, and `Enter` toggling the tick. A second harness
   that emits `field` must first measure its own keys. Those keys must then move into profile data
   before the feature is switched on for that harness.

## Addendum (2026-11-14, this fork)

A second harness now types an answer: the free-text row of a stock pi question, by its own recipe
and not this one ([ADR 0175](./0175-a-pi-question-answer-is-typed-into-its-inline-editor.md)). Its keys are profile data (`pi.json`, `keys.navigation`).
It types only into an empty editor, since no clearing key was measured on pi, so rule 3 above has
no counterpart there. Decision 1's "every other harness" now reads "every other harness and every
other pi screen". Nothing above is rewritten.

## Addendum (2026-12-30, this fork): an unsent answer is kept while its card is off screen (issue 184)

The card's answer editor lived in the card's own state. "Show entire history" opens another route, the
card unmounts, and the answer the person was writing was gone when they came back. The operator lost
an answer to a pi question that way.

**The open editor is now kept per pane and per card kind, for one question** (`web/src/lib/answer-drafts.ts`):
its text, the field text and question it was opened over, and the caret. A card that mounts again
over the same question opens with them. This holds for the three cards that share the editor: the
single question (a pi custom answer included), the wizard step and the multi-select question.

- **One question only.** The question is known by its words, its step and its choices (the card's core
  signature, or its option labels): the same words asked again with other choices are another
  question. A card that mounts over another question opens empty, and the kept answer is dropped, so
  it cannot come back later either.
- **A notice comes back with it.** When a Send found the field or the question moved, the notice it
  raised is kept too, so the next Send is not a surprise.
- **Not while it is being sent.** An answer on its way is not offered back as unsent. If the send
  fails, it is unsent again, unless a card that mounted meanwhile has kept a newer answer: an older
  send neither overwrites nor removes that one (review of PR 199). A card that mounted during the
  send and holds no answer stays empty until it mounts again; the failed answer is kept, not shown
  at once. That gap is accepted: it needs a failed send inside the seconds a send takes.
- **Nothing is sent by it.** Giving the text back fills the editor. Send is still the person's tap,
  and rule 3 above (clear only what was seen) and the moved-question check run on that tap as before.
- **In memory only.** No storage, no request, no count. A reload of the app forgets it, as it forgets
  the card. At most 24 are kept, the oldest dropped first.
- **Forgotten** when the answer is sent, and when the person closes the editor.

One keystroke changes the text and the caret in the same event, so the kept state is built in a ref
and not from the render's state: the first browser run lost the text to the caret's write.

Not decided here: why history is a separate page in the Terminal view, and whether it should load in
place. That question stays open on issue 184.

Trail: [issue 184](https://github.com/youngsecurity/collie/issues/184) · `web/src/lib/answer-drafts.ts` ·
`web/src/components/answer-field-surface.tsx` (`useAnswerEditor`, `AnswerMemory`) ·
`web/src/components/ui/inline-editor.tsx` · `web/src/components/prompt-select-block.test.tsx` ·
`web/e2e/answer-draft-kept.spec.ts`.
