// The one recipe that answers a stock pi question in the person's own words (.adr/0175). The reader
// (harness/pi/ask.ts) reports the question's `custom-answer` row in three states, and this walks them:
//
//   1. LIST, the pointer on a choice. One `Down` per verified read, bound to that read, until a read
//      shows the pointer on the free-text row. The list clamps, so a spare arrow moves nothing.
//   2. ON THE ROW. `Enter`, bound to the read that proved the pointer is there: on any other row the
//      same key answers the question, so the bridge must still find that exact screen.
//   3. EDITOR OPEN. It must be EMPTY: text in it is somebody typing at the terminal, and pi's editor
//      has no measured clear key. Type the first line through the reply path, bound to the read that
//      showed it empty, and wait until the editor reads exactly that. Each further line is the pi
//      profile's `keys.newline` (the composer's own key: the question's editor is the same pi-tui
//      Editor), bound to the read that proved the lines so far, a wait for the new empty row, then the
//      line, typed and proved the same way.
//   4. `Enter`, the only key that answers, bound to the read that proved the whole text.
//
// Every step refuses on drift and sends nothing after the refusal. The keys are the pi profile's
// `keys.navigation` and `keys.newline` (.adr/0113's addendum: a second harness's keys live in profile
// data). A line wider than the editor wraps onto further rows, and the reader joins every row with a
// newline, so a read-back is compared with `editorShows`: the typed lines, each wrapped only where
// pi-tui's Editor could have wrapped it. The whole answer must fit the rows the editor shows before it
// scrolls (`answerRows`, sized by the pane's height), so no row scrolls out of the read
// (harness/pi/ASK_NOTES.md).

import { ANSWER_MAX_LENGTH } from "./answer-field";
import { sendReply } from "./api";
import { describeApiError, describeThrownError } from "./api-error-message";
import { dialogDetector, guardDialog, sendBoundKeys, type DialogTarget } from "./dialog-guard";
import { DIALOG_CONTRACT } from "./harness/dialog-contract";
import { pollUntil, sanitizeTypedText, type ActionResult, type PollOutcome, type Sleep } from "./harness/guard";
import { MAX_ANSWER_ROWS } from "./harness/pi/ask";
import type { PromptModel } from "./harness/prompt-model";
import { t } from "./i18n";
import { requireProfile } from "./surface/profile";
import { graphemeSegmenter } from "./env";
import { displayWidth } from "./text-width";

/** pi-tui's CJK break class (`cjkBreakRegex`, pi-tui 1.6.0 utils.js): its word wrap may break between
 *  two characters when either one is in it, with no space and before a row is full. */
const CJK_BREAK =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;

/** A flag: a pair of regional indicators, or one alone. pi-tui lays it out at two columns
 *  (`clusterWidth`, pi-tui 1.6.0 utils.js), `displayWidth` at one. */
const FLAG = /[\u{1F1E6}-\u{1F1FF}]{1,2}/gu;

/** The columns pi gives a row: `displayWidth`, with each flag at pi's two. */
function piRowWidth(text: string): number {
  let width = displayWidth(text);
  for (const flag of text.match(FLAG) ?? []) width += 2 - displayWidth(flag);
  return width;
}

/** The first or last grapheme of `text`, as pi-tui segments it before testing `CJK_BREAK`, so a
 *  variation selector or combining mark goes with the character it follows. Without
 *  `Intl.Segmenter`, zero-width code points are joined to the one before them instead. */
function edgeGrapheme(text: string, end: "first" | "last"): string {
  const segmenter = graphemeSegmenter();
  if (segmenter !== null) {
    if (end === "first") return segmenter.segment(text)[Symbol.iterator]().next().value?.segment ?? "";
    return Array.from(segmenter.segment(text)).at(-1)?.segment ?? "";
  }
  const points = Array.from(text);
  if (end === "first") {
    let k = 1;
    while (k < points.length && displayWidth(points[k]!) === 0) k++;
    return points.slice(0, k).join("");
  }
  let k = points.length - 1;
  while (k > 0 && displayWidth(points[k]!) === 0) k--;
  return points.slice(Math.max(k, 0)).join("");
}

/** Arrows sent past the question's own rows before the walk gives up: the list clamps, so these
 *  cover a swallowed key, not a longer list. */
const SPARE_ARROWS = 2;

/** Columns of the dialog's width the editor's one row does not give to text: its inset on both
 *  sides and the caret's cell, with one to spare (pi--v110-question-answer-editor-typed.txt). A
 *  guess on the safe side; the read-back in step 3 is what the answering key stands on. */
const EDITOR_MARGIN = 4;

/** The fewest rows pi's answer editor shows before it scrolls, whatever the pane's height. */
export const MIN_ANSWER_ROWS = 5;
/** The share of the terminal's rows pi-tui's Editor may show (`Math.floor(rows * 0.3)`, editor.js). */
const EDITOR_SCREEN_SHARE = 0.3;

/**
 * Lines an answer may hold, and rows once wrapped, on a pane `paneRows` high: what pi's editor shows
 * before it scrolls. pi-tui's Editor keeps `max(5, 30% of the terminal's rows)`, and a scrolled editor
 * hides what the read must prove. Measured on pi-tui 1.12.0's own Editor at 24, 40, 76 and 120 rows
 * (this fork, issue 189): it showed 7, 12, 22 and 36 rows, and one more line put a scroll mark in its
 * border. With the height unknown (an older bridge, a multiplexer that does not report it) the floor.
 * Never more than the dialog reader takes (`MAX_ANSWER_ROWS`): a taller answer would be typed and
 * then not read back.
 */
export function answerRows(paneRows: number | undefined): number {
  if (paneRows === undefined || !Number.isFinite(paneRows) || paneRows <= 0) return MIN_ANSWER_ROWS;
  return Math.min(MAX_ANSWER_ROWS, Math.max(MIN_ANSWER_ROWS, Math.floor(paneRows * EDITOR_SCREEN_SHARE)));
}

type Target = DialogTarget<"prompt-select"> & { sleep?: Sleep; paneRows?: number };

const refuse = (why: string): ActionResult => ({ status: "changed", why });
const fail = (error: string): ActionResult => ({ status: "error", error });

/** A refused write keeps the bridge's own reason; anything else passes through. */
const withWhy = (result: ActionResult, why: string): ActionResult =>
  result.status === "changed" ? { status: "changed", why: result.why ?? why } : result;

/**
 * Whether `a` and `b` are the same custom-answer question, in whichever of its three states. The
 * contract's identity cannot say so: the open editor offers no choices, so its options differ from
 * the list's. `coreSignature` holds the header, the question and every row down to the free-text one.
 */
export function samePiQuestion(a: PromptModel, b: PromptModel): boolean {
  return (
    a.feedback?.purpose === "custom-answer" &&
    b.feedback?.purpose === "custom-answer" &&
    a.question === b.question &&
    a.caption === b.caption &&
    a.coreSignature === b.coreSignature
  );
}

/** The answer's lines, each cleaned like every typed field. Inner blank lines stay: pi keeps them. */
function answerLines(text: string): string[] {
  return text
    .trim()
    .split(/\r\n|\r|\n/)
    .map((line) => sanitizeTypedText(line, ANSWER_MAX_LENGTH));
}

/** The text columns one editor row holds, from the dialog's top rule (the first row of its region).
 *  One column under pi-tui's layout width (the dialog less three), which keeps both uses below on the
 *  safe side: `rowsOf` counts more rows, and `editorShows` accepts a wrap only when it had to happen. */
function editorRoom(m: PromptModel): number {
  return displayWidth(m.signature.split("\n", 1)[0]!) - EDITOR_MARGIN;
}

/**
 * The rows `line` takes in an editor `width` columns wide, wrapped greedily after a space and broken
 * inside a word wider than a row. pi-tui's `wordWrapLine` keeps a space at the end of a row and breaks
 * between CJK characters too, so at a width no wider than its own this never counts fewer rows.
 */
export function rowsOf(line: string, width: number): number {
  let rows = 1;
  let used = 0;
  for (const word of line.split(" ")) {
    // pi's own width, a flag at two columns: counted narrower, a row of flags passed this check and
    // then scrolled pi's editor (review of PR 199).
    let w = piRowWidth(word);
    const gap = used === 0 ? 0 : 1;
    if (used + gap + w <= width) {
      used += gap + w;
      continue;
    }
    if (used > 0) rows++;
    while (w > width) {
      rows++;
      w -= width;
    }
    used = w;
  }
  return rows;
}

/**
 * Whether an answer editor whose rows read `read` (joined by newlines, each trimmed at the right, as
 * the reader reports them) holds exactly `held`, with `width` the columns of a row (`editorRoom`).
 * Between two rows stands either one of `held`'s own line breaks or a wrap that pi-tui's Editor
 * would have made: after a run of spaces (the spaces end the upper row, so the read drops them), or
 * inside a word or CJK run, and only where the next word did not fit beside the row above. A break
 * inside a word with no CJK on either side is pi's forced break, which also needs a full row: the
 * next character must not fit beside it. So `Navy` read as `Na` over `vy` on a wide editor is not
 * the answer, and neither is a long word split after its first letter; the same breaks at the row's
 * end are. Measured in pi-tui 1.6.0's `wordWrapLine` (editor.js).
 */
export function editorShows(read: string, held: string, width: number): boolean {
  const rows = read.split("\n");
  let at = 0;
  for (const [i, row] of rows.entries()) {
    if (i > 0) {
      let next = at;
      while (held[next] === " ") next++;
      if (held[next] === "\n") {
        at = next + 1;
      } else {
        if (next === held.length) return false;
        const above = rows[i - 1]!;
        const word = /^\S*/.exec(held.slice(next))![0];
        if (displayWidth(above) + (next - at) + displayWidth(word) <= width) return false;
        // Inside a word with no CJK on either side, pi breaks only once the row is full: the next
        // character no longer fits beside it (within `width`'s one column of slack).
        if (next === at) {
          const last = edgeGrapheme(above, "last");
          const first = edgeGrapheme(held.slice(next), "first");
          const cjk = CJK_BREAK.test(last) || CJK_BREAK.test(first);
          if (!cjk && piRowWidth(above) + piRowWidth(first) <= width) return false;
        }
        at = next;
      }
    }
    if (!held.startsWith(row, at)) return false;
    at += row.length;
  }
  return at === held.length;
}

function sendBoundTo(target: Target, keys: string[], m: PromptModel): Promise<ActionResult> {
  const contract = DIALOG_CONTRACT["prompt-select"];
  return sendBoundKeys(target, keys, contract.region(m), contract.styled?.(m), contract.columns?.(m), contract.tail?.(m));
}

function poll(target: Target, accept: (m: PromptModel) => boolean): Promise<PollOutcome<PromptModel>> {
  return pollUntil(
    target,
    target.model,
    dialogDetector("prompt-select", target.agent),
    (m) => samePiQuestion(m, target.model) && accept(m),
    samePiQuestion,
  );
}

/**
 * Answer the pi question of `target.model` with `text`, up to `answerRows(target.paneRows)` lines. `sent` means
 * the answering `Enter` went out. Refuses (`changed`, with the step in `why`) when the question moved under it; errors,
 * with what to do, when the text cannot be typed or an awaited state never came. After a refusal or
 * an error nothing more is sent, so the editor may be left open, holding what was typed.
 */
export async function submitPiAnswer(target: Target, text: string): Promise<ActionResult> {
  const seen = target.model.feedback;
  if (seen?.purpose !== "custom-answer") return refuse("entry");
  const lines = answerLines(text);
  if (lines.join("").length === 0) return fail(t("promptAction.feedback.empty"));
  const limit = answerRows(target.paneRows);
  if (lines.length > limit) return fail(t("promptAction.customAnswer.tooManyLines", { count: limit }));
  const room = editorRoom(target.model);
  const rows = lines.reduce((sum, line) => sum + rowsOf(line, room), 0);
  if (rows > limit) return fail(t("promptAction.customAnswer.tooLong"));
  // pi's Editor turns `Enter` after a backslash into a line break (its stand-in for Shift+Enter), so
  // the answering key would leave the question open. Measured on pi-tui 1.6.1.
  if (lines[lines.length - 1]?.endsWith("\\")) return fail(t("promptAction.customAnswer.trailingBackslash"));
  if (seen.text !== "") return fail(t("promptAction.customAnswer.editorBusy"));
  const { navigation, newline } = requireProfile("pi").keys;
  const { down, confirm } = navigation;
  try {
    const guarded = await guardDialog(target);
    if (!guarded.ok) return withWhy(guarded.result, "entry");
    // The guard compared the fresh read with the tapped model as a commit does, region included, so
    // the tapped model stands for that read.
    let current = target.model;

    // Steps 1 and 2: to the row, then into its editor.
    const arrows = current.options.length + SPARE_ARROWS;
    for (let walked = 0; current.feedback?.focused !== true; ) {
      const onRow = current.feedback?.pointer === "on";
      if (!onRow && walked === arrows) return fail(t("promptAction.answer.fieldNotReached"));
      const sent = await sendBoundTo(target, [onRow ? confirm : down], current);
      if (sent.status !== "sent") return withWhy(sent, "bridge");
      if (!onRow) walked++;
      const before = current.signature;
      const moved = await poll(target, (m) => (onRow ? m.feedback?.focused === true : m.signature !== before));
      if (moved.status === "drifted") return refuse(onRow ? "open: drift" : "walk: drift");
      if (moved.status === "timeout") {
        return fail(t(onRow ? "promptAction.customAnswer.notOpened" : "promptAction.answer.fieldNotReached"));
      }
      current = moved.model;
    }

    // Step 3: only into an empty editor, and only while the bridge still finds it empty. Each write is
    // bound to the read that proved everything before it.
    if (current.feedback?.text !== "") return fail(t("promptAction.customAnswer.editorBusy"));
    for (const [i, line] of lines.entries()) {
      if (i > 0) {
        const broke = await sendBoundTo(target, [...newline], current);
        if (broke.status !== "sent") return withWhy(broke, "bridge");
        const opened = `${lines.slice(0, i).join("\n")}\n`;
        const fresh = await poll(target, (m) => m.feedback?.focused === true && editorShows(m.feedback.text, opened, room));
        if (fresh.status === "drifted") return refuse("break: drift");
        if (fresh.status === "timeout") return fail(t("promptAction.answer.notArrived"));
        current = fresh.model;
      }
      if (line === "") continue;
      const typed = await sendReply(target.paneId, line, false, target.scope, current.signature);
      if (!typed.ok) {
        return typed.code === "prompt_changed" ? refuse("type: bridge") : fail(describeApiError(typed));
      }
      const held = lines.slice(0, i + 1).join("\n");
      const landed = await poll(target, (m) => m.feedback?.focused === true && editorShows(m.feedback.text, held, room));
      if (landed.status === "drifted") return refuse("type: drift");
      if (landed.status === "timeout") return fail(t("promptAction.answer.notArrived"));
      current = landed.model;
    }

    // Step 4: the answering key, bound to the read that proved the whole text.
    return withWhy(await sendBoundTo(target, [confirm], current), "bridge");
  } catch (e) {
    return fail(describeThrownError(e));
  }
}
