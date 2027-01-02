import { beforeEach, describe, expect, it, vi } from "vitest";

// The pi custom-answer recipe (.adr/0175, harness/pi/ASK_NOTES.md): walk the pointer to the free-text
// row, open its inline editor, type into it only while it is empty, prove the text, then the one
// answering Enter. The api layer is mocked so every fresh screen is scripted; the adapter, the reader
// and the guard are the real thing. Each test pins one rule, and what was NOT sent.
vi.mock("./api", () => ({
  fetchPane: vi.fn(),
  sendKeys: vi.fn(),
  sendReply: vi.fn(),
}));

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fetchPane, sendKeys, sendReply } from "./api";
import { parseAnsi } from "./ansi";
import { splitLines, type PromptModel } from "./blocks";
import { dialogDetector } from "./dialog-guard";
import { POLL_ATTEMPTS } from "./harness/guard";
import { t } from "./i18n";
import { answerRows, editorShows, MIN_ANSWER_ROWS, rowsOf, samePiQuestion, submitPiAnswer } from "./pi-answer";

const mockFetchPane = vi.mocked(fetchPane);
const mockSendKeys = vi.mocked(sendKeys);
const mockSendReply = vi.mocked(sendReply);

const PANES = join(import.meta.dirname, "..", "fixtures", "panes");
const capture = (name: string) => readFileSync(join(PANES, name), "utf8");

// The stock `question` of pi 1.1.0, rebuilt row for row around a real capture's scrollback and
// status rows, so the pointer can stand on any row and the editor can hold any text.
const LIST = capture("pi--v110-question-single.txt").split("\n");
const FULL_RULE = (l: string) => l.includes("─".repeat(120));
const BOTTOM = LIST.findLastIndex(FULL_RULE);
const TOP = LIST.slice(0, BOTTOM).findLastIndex(FULL_RULE);
const HEAD = LIST.slice(0, TOP);
const TAIL = LIST.slice(BOTTOM + 1);
const RULE = LIST[TOP]!;
const INSET = capture("pi--v110-question-answer-editor.txt")
  .split("\n")
  .find((l) => l.startsWith(" ") && l.includes("─".repeat(118)))!
  .trimEnd();

/** Paint a row as pi does: the indent plain, the words in one colour. The reader takes an unpainted
 *  footer for quoted text. */
function paint(row: string, colour: string): string {
  const indent = row.length - row.trimStart().length;
  return row.trim() === "" ? row : `${row.slice(0, indent)}\x1b[0m\x1b[38;2;${colour}m${row.slice(indent)}\x1b[0m`;
}
const TEXT = "222;224;225";
const DIM = "126;136;142";

interface Screen {
  /** The row `>` stands on: a choice (0-2) or the free-text row (3). */
  pointer?: 0 | 1 | 2 | 3;
  /** What the open editor holds; absent while it is closed. */
  editor?: string;
  question?: string;
}

function ask({ pointer = 0, editor, question = "Pick a color for the Collie probe?" }: Screen = {}): string {
  const mark = (i: number) => (i === pointer ? ">" : " ");
  const choices = [
    ["Red", "Warm and loud."],
    ["Green", "Calm and natural."],
    ["Blue", "Cool and deep."],
  ] as const;
  const frame = [
    paint(` ${question}`, TEXT),
    "",
    ...choices.flatMap(([label, description], i) => [
      paint(`${mark(i)} ${i + 1}. ${label}`, TEXT),
      paint(`     ${description}`, DIM),
    ]),
    paint(`${mark(3)} 4. Type something.${editor === undefined ? "" : " ✎"}`, TEXT),
    "",
    ...(editor === undefined
      ? [paint(" ↑↓ navigate • Enter to select • Esc to cancel", DIM)]
      : [
          paint(" Your answer:", DIM),
          INSET,
          ...editor.split("\n").map((row) => ` ${row}\x1b[0m\x1b[7m \x1b[0m`),
          INSET,
          "",
          paint(" Enter to submit • Esc to go back", DIM),
        ]),
  ];
  return [...HEAD, RULE, ...frame.map((row) => `${row}\r`), RULE, ...TAIL].join("\n");
}

const detect = dialogDetector("prompt-select", "pi");

function model(text: string): PromptModel {
  const m = detect(splitLines(parseAnsi(text)));
  if (!m) throw new Error("screen did not read as a question");
  return m;
}

const pane = (text: string) => ({ paneId: "w1:p1", text, truncated: false, revision: 5 });

/** `paneRows` is the pane's height as the bridge reports it; absent, the answer is held to the floor. */
function answer(tapped: string, text = "Navy", paneRows?: number) {
  return submitPiAnswer(
    {
      paneId: "w1:p1",
      requestedLines: 600,
      detectedRevision: 5,
      agent: "pi",
      kind: "prompt-select",
      model: model(tapped),
      sleep: async () => {},
      paneRows,
    },
    text,
  );
}

/** Script the screens the reads return, in order; the last one repeats. */
function screens(...texts: string[]) {
  for (const text of texts.slice(0, -1)) mockFetchPane.mockResolvedValueOnce(pane(text));
  mockFetchPane.mockResolvedValue(pane(texts.at(-1)!));
}

/** Every key write, with the region it was bound to. */
const writes = () => mockSendKeys.mock.calls.map((c) => ({ keys: c[1], bound: c[3] }));
const keys = () => mockSendKeys.mock.calls.map((c) => c[1]);
const bound = (text: string) => model(text).signature;
const refusal = { ok: false, error: "prompt changed", code: "prompt_changed" } as const;

const ON_ROW = ask({ pointer: 3 });
const EMPTY = ask({ pointer: 3, editor: "" });
const NAVY = ask({ pointer: 3, editor: "Navy" });

beforeEach(() => {
  mockFetchPane.mockReset();
  mockSendKeys.mockReset();
  mockSendReply.mockReset();
  mockSendKeys.mockResolvedValue({ ok: true });
  mockSendReply.mockResolvedValue({ ok: true });
});

describe("the rebuilt screen reads like the pi 1.1.0 captures", () => {
  it.each([
    ["pi--v110-question-single.txt", ask()],
    ["pi--v110-question-other-focused.txt", ON_ROW],
    ["pi--v110-question-answer-editor.txt", EMPTY],
    ["pi--v110-question-answer-editor-typed.txt", ask({ pointer: 3, editor: "teal" })],
  ])("%s", (name, rebuilt) => {
    const { signature: _a, coreSignature: _b, ...read } = model(rebuilt);
    const { signature: _c, coreSignature: _d, ...captured } = model(capture(name));
    expect(read).toEqual(captured);
  });

  it("is one question in every state, and another once its words change", () => {
    const list = model(ask());
    for (const state of [ask({ pointer: 2 }), ON_ROW, EMPTY, NAVY]) expect(samePiQuestion(model(state), list)).toBe(true);
    expect(samePiQuestion(model(ask({ question: "Pick a size for the Collie probe?" })), list)).toBe(false);
  });
});

describe("submitPiAnswer", () => {
  it("walks to the row, opens the editor, types, proves the text and answers, each write bound to its read", async () => {
    screens(ask(), ask({ pointer: 1 }), ask({ pointer: 2 }), ON_ROW, EMPTY, NAVY);
    expect(await answer(ask())).toEqual({ status: "sent" });
    expect(writes()).toEqual([
      { keys: ["Down"], bound: bound(ask()) },
      { keys: ["Down"], bound: bound(ask({ pointer: 1 })) },
      { keys: ["Down"], bound: bound(ask({ pointer: 2 })) },
      { keys: ["Enter"], bound: bound(ON_ROW) },
      { keys: ["Enter"], bound: bound(NAVY) },
    ]);
    expect(mockSendReply.mock.calls).toEqual([["w1:p1", "Navy", false, undefined, bound(EMPTY)]]);
  });

  it("sends no arrow when the pointer is already on the row", async () => {
    screens(ON_ROW, EMPTY, NAVY);
    expect(await answer(ON_ROW)).toEqual({ status: "sent" });
    expect(keys()).toEqual([["Enter"], ["Enter"]]);
  });

  it("types straight into an editor that is already open and empty", async () => {
    screens(EMPTY, NAVY);
    expect(await answer(EMPTY)).toEqual({ status: "sent" });
    expect(keys()).toEqual([["Enter"]]);
    expect(writes()[0]!.bound).toBe(bound(NAVY));
    expect(mockSendReply).toHaveBeenCalledTimes(1);
  });

  it("collapses inner whitespace and trims, like every typed field", async () => {
    screens(EMPTY, ask({ pointer: 3, editor: "Navy blue" }));
    expect(await answer(EMPTY, "  Navy   blue ")).toEqual({ status: "sent" });
    expect(mockSendReply.mock.calls[0]![1]).toBe("Navy blue");
  });

  it("refuses when the screen moved between the tap and the send", async () => {
    screens(ask({ pointer: 1 }));
    expect(await answer(ask())).toEqual({ status: "changed", why: "entry" });
    expect(mockSendKeys).not.toHaveBeenCalled();
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("stops the walk when another question takes the screen: no Enter, no text", async () => {
    screens(ask(), ask({ pointer: 1 }), ask({ pointer: 2, question: "Pick a size for the Collie probe?" }));
    expect(await answer(ask())).toEqual({ status: "changed", why: "walk: drift" });
    expect(keys()).toEqual([["Down"], ["Down"]]);
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("types nothing when the question is cancelled as the editor opens", async () => {
    screens(ON_ROW, "pi is working\n");
    expect(await answer(ON_ROW)).toEqual({ status: "changed", why: "open: drift" });
    expect(keys()).toEqual([["Enter"]]);
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("takes the bridge's refusal of the text as a changed question, and sends no Enter after it", async () => {
    screens(ON_ROW, EMPTY);
    mockSendReply.mockResolvedValue(refusal);
    expect(await answer(ON_ROW)).toEqual({ status: "changed", why: "type: bridge" });
    expect(keys()).toEqual([["Enter"]]);
  });

  it("does not answer when the question goes away after the text was typed", async () => {
    screens(EMPTY, "pi is working\n");
    expect(await answer(EMPTY)).toEqual({ status: "changed", why: "type: drift" });
    expect(mockSendReply).toHaveBeenCalledTimes(1);
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("types nothing into an editor that already holds text", async () => {
    screens(ON_ROW, ask({ pointer: 3, editor: "from the desk" }));
    expect(await answer(ON_ROW)).toEqual({ status: "error", error: t("promptAction.customAnswer.editorBusy") });
    expect(keys()).toEqual([["Enter"]]);
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("refuses a tapped editor that holds text before reading anything", async () => {
    expect(await answer(NAVY, "Teal")).toEqual({ status: "error", error: t("promptAction.customAnswer.editorBusy") });
    expect(mockFetchPane).not.toHaveBeenCalled();
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it.each([
    ["other text", "Navyy"],
    ["text someone typed ahead of it", "xNavy"],
    ["a wrapped answer", "Na\nvy"],
  ])("sends no answering Enter when the editor reads back %s", async (_what, held) => {
    screens(EMPTY, ask({ pointer: 3, editor: held }));
    expect(await answer(EMPTY)).toEqual({ status: "error", error: t("promptAction.answer.notArrived") });
    expect(mockSendReply).toHaveBeenCalledTimes(1);
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("types each line, with pi's newline key between them, every write bound to the read before it", async () => {
    const typed = (editor: string) => ask({ pointer: 3, editor });
    screens(EMPTY, typed("Navy"), typed("Navy\n"), typed("Navy\nwith a white stripe"));
    expect(await answer(EMPTY, "Navy\r\nwith a white stripe")).toEqual({ status: "sent" });
    expect(writes()).toEqual([
      { keys: ["ctrl+j"], bound: bound(typed("Navy")) },
      { keys: ["Enter"], bound: bound(typed("Navy\nwith a white stripe")) },
    ]);
    expect(mockSendReply.mock.calls).toEqual([
      ["w1:p1", "Navy", false, undefined, bound(EMPTY)],
      ["w1:p1", "with a white stripe", false, undefined, bound(typed("Navy\n"))],
    ]);
  });

  it("keeps an inner blank line as a bare newline key, and drops the ones around the answer", async () => {
    const typed = (editor: string) => ask({ pointer: 3, editor });
    screens(EMPTY, typed("Navy"), typed("Navy\n"), typed("Navy\n\n"), typed("Navy\n\nTeal"));
    expect(await answer(EMPTY, "\n\nNavy\n\nTeal\n")).toEqual({ status: "sent" });
    expect(keys()).toEqual([["ctrl+j"], ["ctrl+j"], ["Enter"]]);
    expect(mockSendReply.mock.calls.map((c) => c[1])).toEqual(["Navy", "Teal"]);
  });

  it("types no further line when the newline does not land, and never answers", async () => {
    screens(EMPTY, ask({ pointer: 3, editor: "Navy" }));
    expect(await answer(EMPTY, "Navy\nTeal")).toEqual({ status: "error", error: t("promptAction.answer.notArrived") });
    expect(keys()).toEqual([["ctrl+j"]]);
    expect(mockSendReply).toHaveBeenCalledTimes(1);
  });

  it("stops when the question goes away after a line break", async () => {
    screens(EMPTY, ask({ pointer: 3, editor: "Navy" }), "pi is working\n");
    expect(await answer(EMPTY, "Navy\nTeal")).toEqual({ status: "changed", why: "break: drift" });
    expect(keys()).toEqual([["ctrl+j"]]);
    expect(mockSendReply).toHaveBeenCalledTimes(1);
  });

  it("refuses more lines than the editor shows unscrolled before any read or key", async () => {
    const many = Array.from({ length: MIN_ANSWER_ROWS + 1 }, (_, i) => `line ${i + 1}`).join("\n");
    expect(await answer(ask(), many)).toEqual({
      status: "error",
      error: t("promptAction.customAnswer.tooManyLines", { count: MIN_ANSWER_ROWS }),
    });
    expect(mockFetchPane).not.toHaveBeenCalled();
    expect(mockSendKeys).not.toHaveBeenCalled();
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  // This fork, issue 189. pi-tui's Editor shows `max(5, floor(rows * 0.3))` rows before it scrolls,
  // measured on pi-tui 1.12.0's own Editor: 7 rows on a 24-row terminal, 12 on 40, 22 on 76, 36 on 120.
  it("sizes the limit by the pane's height, with five as the floor", () => {
    expect([24, 40, 76, 120].map(answerRows)).toEqual([7, 12, 22, 36]);
    expect([undefined, 0, -3, Number.NaN, 10, 19].map(answerRows)).toEqual([5, 5, 5, 5, 5, 5]);
    expect(answerRows(20)).toBe(6);
    // Never more than the dialog reader takes: 60 rows, a pane 200 rows high.
    expect([200, 204, 1000].map(answerRows)).toEqual([60, 60, 60]);
  });

  it("lets as many lines through as a tall pane's editor shows, and refuses one more with that count", async () => {
    const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n");
    expect(await answer(ask(), lines(23), 76)).toEqual({
      status: "error",
      error: t("promptAction.customAnswer.tooManyLines", { count: 22 }),
    });
    expect(mockFetchPane).not.toHaveBeenCalled();
    screens(ask());
    await answer(ask(), lines(22), 76);
    expect(mockFetchPane).toHaveBeenCalled();
  });

  it("types and answers eight lines on a tall pane, each line proven before the next", async () => {
    const all = Array.from({ length: 8 }, (_, i) => `point ${i + 1} of the answer`);
    const typed = (editor: string) => ask({ pointer: 3, editor });
    const steps = all.flatMap((_, i) => {
      const sofar = all.slice(0, i + 1).join("\n");
      return i === all.length - 1 ? [typed(sofar)] : [typed(sofar), typed(`${sofar}\n`)];
    });
    screens(EMPTY, ...steps);
    expect(await answer(EMPTY, all.join("\n"), 76)).toEqual({ status: "sent" });
    expect(mockSendReply.mock.calls.map((c) => c[1])).toEqual(all);
    expect(keys()).toEqual([...Array.from({ length: 7 }, () => ["ctrl+j"]), ["Enter"]]);
    expect(writes().at(-1)).toEqual({ keys: ["Enter"], bound: bound(typed(all.join("\n"))) });
  });

  it("refuses the same eight lines when the bridge reports no height", async () => {
    const all = Array.from({ length: 8 }, (_, i) => `point ${i + 1}`).join("\n");
    expect(await answer(EMPTY, all)).toEqual({ status: "error", error: t("promptAction.customAnswer.tooManyLines", { count: 5 }) });
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("refuses an answer that ends in a backslash, which pi's Enter would turn into a line break", async () => {
    expect(await answer(ask(), "C:\\temp\\")).toEqual({
      status: "error",
      error: t("promptAction.customAnswer.trailingBackslash"),
    });
    expect(mockFetchPane).not.toHaveBeenCalled();
    expect(mockSendKeys).not.toHaveBeenCalled();
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("types a backslash that ends an inner line, since only the answering Enter reads it", async () => {
    screens(ON_ROW, EMPTY, ask({ pointer: 3, editor: "C:\\" }), ask({ pointer: 3, editor: "C:\\\n" }), ask({ pointer: 3, editor: "C:\\\nTeal" }));
    expect(await answer(ON_ROW, "C:\\\nTeal")).toEqual({ status: "sent" });
    expect(keys()).toEqual([["Enter"], ["ctrl+j"], ["Enter"]]);
  });

  // pi-tui's layout width for this dialog: the rule's width less the dialog's inset and the caret.
  const LAYOUT = [...RULE].filter((c) => c === "─").length - 3;

  it("answers with a line pi wrapped after a space, the space dropped from the read", async () => {
    const first = "a".repeat(LAYOUT - 10);
    const line = `${first} ${"b".repeat(20)}`;
    screens(EMPTY, ask({ pointer: 3, editor: `${first}\n${"b".repeat(20)}` }));
    expect(await answer(EMPTY, line)).toEqual({ status: "sent" });
    expect(mockSendReply.mock.calls.map((c) => c[1])).toEqual([line]);
  });

  it("answers with a word too wide for a row, which pi breaks inside the word", async () => {
    const word = "a".repeat(LAYOUT + 3);
    screens(EMPTY, ask({ pointer: 3, editor: `${"a".repeat(LAYOUT)}\naaa` }));
    expect(await answer(EMPTY, word)).toEqual({ status: "sent" });
  });

  it("sends no answering Enter when a row breaks where the next word still fit", async () => {
    screens(EMPTY, ask({ pointer: 3, editor: "Navy\nblue" }));
    expect(await answer(EMPTY, "Navy blue")).toEqual({ status: "error", error: t("promptAction.answer.notArrived") });
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("lets an answer of exactly five rows once wrapped through to the guard", async () => {
    const long = `${"word ".repeat(Math.ceil(LAYOUT / 5))}end`;
    expect(rowsOf(long, LAYOUT - 1)).toBe(2);
    screens(ask());
    await answer(ask(), [long, long, "Navy"].join("\n"));
    expect(mockFetchPane).toHaveBeenCalled();
  });

  it("counts wrapped rows, wide characters double, against the five the editor shows", async () => {
    const tooLong = { status: "error", error: t("promptAction.customAnswer.tooLong") };
    const room = LAYOUT - 1;
    expect(await answer(ask(), "a".repeat(room * MIN_ANSWER_ROWS + 1))).toEqual(tooLong);
    expect(await answer(ask(), "色".repeat((room / 2) * MIN_ANSWER_ROWS + 1))).toEqual(tooLong);
    expect(await answer(ask(), ["a".repeat(room + 1), "a".repeat(room + 1), "a".repeat(room + 1)].join("\n"))).toEqual(tooLong);
    expect(mockFetchPane).not.toHaveBeenCalled();
  });

  it("counts wrapped rows against the 22 a 76-row pane's editor shows (this fork, issue 189)", async () => {
    const tooLong = { status: "error", error: t("promptAction.customAnswer.tooLong") };
    const room = LAYOUT - 1;
    expect(await answer(ask(), "a".repeat(room * 22 + 1), 76)).toEqual(tooLong);
    expect(mockFetchPane).not.toHaveBeenCalled();
    // Six rows of text: refused at the floor, through to the guard on the tall pane.
    expect(await answer(ask(), "a".repeat(room * MIN_ANSWER_ROWS + 1))).toEqual(tooLong);
    screens(ask());
    expect(await answer(ask(), "a".repeat(room * MIN_ANSWER_ROWS + 1), 76)).not.toEqual(tooLong);
    expect(mockFetchPane).toHaveBeenCalled();
  });

  it("reads a 76-column sentence on a 73-column pane as the answer (issue 133's phone run)", () => {
    // The dialog of pi--v160-ask-user-question.txt is 73 columns wide: 69 to a row by `editorRoom`.
    const sentence = "watch the PR checks and code review threads and resolve code review threads.";
    expect(rowsOf(sentence, 69)).toBe(2);
    // pi-tui at layout width 70 ends the first row after "review ", the space dropped by the read.
    expect(editorShows("watch the PR checks and code review threads and resolve code review\nthreads.", sentence, 69)).toBe(true);
    expect(editorShows("watch the PR checks and code review threads and resolve code\nreview threads.", sentence, 69)).toBe(false);
  });

  it("takes a break inside a long word only after a full row, as pi's forced break (PR 156 review)", () => {
    // A 120-column dialog: 116 columns to a row by `editorRoom`, pi's own layout width 117.
    const word = "a".repeat(118);
    expect(editorShows(`a\n${"a".repeat(117)}`, word, 116)).toBe(false);
    expect(editorShows(`${"a".repeat(60)}\n${"a".repeat(58)}`, word, 116)).toBe(false);
    expect(editorShows(`${"a".repeat(116)}\naa`, word, 116)).toBe(true);
    expect(editorShows(`${"a".repeat(117)}\na`, word, 116)).toBe(true);
    expect(editorShows("ab\ncdef", "abcdef", 4)).toBe(false);
  });

  it("keeps a break at a CJK boundary that came before a full row, as pi may make it", () => {
    // pi breaks after 字 and moves the word that would not fit, so the row above is not full.
    expect(editorShows("漢字\nabc", "漢字abc", 4)).toBe(true);
    expect(editorShows("ab\n漢字", "ab漢字", 4)).toBe(true);
  });

  // PR 199 review. The row count before any key is typed counts a flag as pi does too: at one column
  // each, a row of flags passed the limit and then scrolled pi's editor.
  it("counts a flag at two columns when it counts the rows an answer takes", () => {
    const flag = "\u{1F1E9}\u{1F1EA}";
    expect(rowsOf(flag.repeat(50), 100)).toBe(1);
    expect(rowsOf(flag.repeat(51), 100)).toBe(2);
    expect(rowsOf(flag.repeat(120), 100)).toBe(3);
  });

  it("counts a flag as pi does, two columns, when it asks whether the row above is full (PR 159 review)", () => {
    // pi's layout width is 117: two flags (4 columns) and 113 letters fill the row, then the word breaks.
    const held = `🇺🇸🇺🇸${"a".repeat(116)}`;
    expect(editorShows(`🇺🇸🇺🇸${"a".repeat(113)}\naaa`, held, 116)).toBe(true);
    // A row that is not full is still no wrap of pi's, flags or not.
    expect(editorShows(`🇺🇸🇺🇸${"a".repeat(60)}\n${"a".repeat(56)}`, held, 116)).toBe(false);
  });

  it("classifies the whole grapheme beside a break, so a CJK character with a selector still breaks (PR 157 review)", async () => {
    // pi tests `漢` plus its variation selector as one grapheme, so it breaks after it before a full row.
    const held = `漢\uFE00${"a".repeat(116)}`;
    const read = `漢\uFE00\n${"a".repeat(116)}`;
    expect(editorShows(read, held, 116)).toBe(true);
    expect(editorShows("e\u0301\nabcdef", "e\u0301abcdef", 6)).toBe(false);
    // Without Intl.Segmenter the zero-width selector is still joined to the character before it.
    const segmenter = Object.getOwnPropertyDescriptor(Intl, "Segmenter")!;
    // @ts-expect-error: Intl.Segmenter is not optional in the lib types; that is the point.
    delete Intl.Segmenter;
    vi.resetModules();
    try {
      const legacy = await import("./pi-answer");
      expect(legacy.editorShows(read, held, 116)).toBe(true);
      expect(legacy.editorShows("e\u0301\nabcdef", "e\u0301abcdef", 6)).toBe(false);
    } finally {
      Object.defineProperty(Intl, "Segmenter", segmenter);
      vi.resetModules();
    }
  });

  it("tells a line break it typed from a wrap, and a missing row from a whole answer", () => {
    expect(editorShows("Navy\n", "Navy\n", 118)).toBe(true);
    expect(editorShows("Navy", "Navy\n", 118)).toBe(false);
    expect(editorShows("Navy\n\nTeal", "Navy\n\nTeal", 118)).toBe(true);
    expect(editorShows("Navy\nTeal\nmore", "Navy\nTeal", 118)).toBe(false);
    expect(editorShows("", "", 118)).toBe(true);
  });

  it("refuses an empty answer", async () => {
    expect(await answer(ask(), "   ")).toEqual({ status: "error", error: t("promptAction.feedback.empty") });
    expect(await answer(ask(), " \n \n ")).toEqual({ status: "error", error: t("promptAction.feedback.empty") });
    expect(mockSendKeys).not.toHaveBeenCalled();
  });

  it("stops at a key the bridge refuses, and sends nothing after it", async () => {
    screens(ask());
    mockSendKeys.mockResolvedValue({ ...refusal, reason: "region_moved" });
    expect(await answer(ask())).toEqual({ status: "changed", why: "bridge: region_moved" });
    expect(keys()).toEqual([["Down"]]);
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("gives up on a swallowed arrow without pressing Enter", async () => {
    screens(ask());
    expect(await answer(ask())).toEqual({ status: "error", error: t("promptAction.answer.fieldNotReached") });
    expect(keys()).toEqual([["Down"]]);
    expect(mockFetchPane).toHaveBeenCalledTimes(1 + POLL_ATTEMPTS);
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("types nothing when the editor never opens", async () => {
    screens(ON_ROW);
    expect(await answer(ON_ROW)).toEqual({ status: "error", error: t("promptAction.customAnswer.notOpened") });
    expect(keys()).toEqual([["Enter"]]);
    expect(mockSendReply).not.toHaveBeenCalled();
  });

  it("refuses a model that carries no custom-answer row", async () => {
    const m = model(ask());
    const target = { paneId: "w1:p1", requestedLines: 600, detectedRevision: 5, agent: "pi", kind: "prompt-select" as const };
    const freeText = { ...m, feedback: { key: "", focused: false, text: "", purpose: "free-text" as const } };
    expect(await submitPiAnswer({ ...target, model: freeText }, "Navy")).toEqual({ status: "changed", why: "entry" });
    expect(mockFetchPane).not.toHaveBeenCalled();
  });
});
