import { expect, test } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";
import type { TranscriptEntry } from "@/lib/types";
import { fixtureAgents, fixtureChatWindow, fixtureSnapshot, fixtureTranscript } from "@/test/handlers";

import { installApiStub, installPaneWorld, paneCapture, pinLocale } from "./fixtures/api";

// A PI QUESTION IS DRAWN ONCE IN CHAT ON A PHONE (this fork, issues 179 and 180). The session log
// holds the question as a tool call, which Chat draws as a card, and the pane's screen holds the
// dialog, which the dock draws as tappable options. Upstream draws the question and its options in
// both. On a phone the two copies filled the screen: the options read as doubled, and what the agent
// wrote before the question was pushed out of view. Here the Chat card keeps its head and the line
// that points at the dock, and the question and its options stand once, in the dock.
//
// Stubbed route handlers are blocked from being shadowed by the service worker, hence "block".

test.use({ serviceWorkers: "block", isMobile: true, viewport: { width: 412, height: 915 } });

const PANE = "w1:p1";
// The question and options of the capture `pi--v160-ask-user-question.txt`.
const QUESTION = "Walk-pair capture: wait about 12 seconds. The pointer moves to option 2 by itself. Then pick any option.";
const OPTIONS = ["Pointer moved, continue", "Pointer did not move"];
const BEFORE = [
  "I inspected the historical release workflows. Two of them predate the upstream-only restriction.",
  "Their workflows have write permissions and could attempt automated publication if triggered.",
  "That risk needs to be managed before mirroring them, so here is the question.",
];

const turn: TranscriptEntry = {
  uuid: "pi-ask-turn",
  ts: "2026-12-30T09:00:00.000Z",
  role: "assistant",
  parts: [
    { kind: "thinking", text: "The user wants a decision on the tags." },
    { kind: "text", text: BEFORE.join("\n\n") },
    {
      kind: "tool",
      name: "ask_user",
      summary: QUESTION,
      id: "ask-1",
      call: {
        kind: "question",
        name: "ask_user",
        summary: QUESTION,
        questions: [{ question: QUESTION, multiple: false, options: OPTIONS.map((label) => ({ label })) }],
      },
    },
  ],
};

test("the question and its options stand once, and the text before the question stays in view", async ({ page }) => {
  await installApiStub(page);
  // The controls are found by their English names (CLAUDE.md, the locale rule).
  await pinLocale(page, "en");
  await installPaneWorld(page, {
    paneId: PANE,
    snapshot: {
      ...fixtureSnapshot,
      agents: [{ ...fixtureAgents[0]!, paneId: PANE, agent: "pi", status: "blocked", hasSession: true }],
      shellPanes: [],
    },
    chat: fixtureChatWindow([fixtureTranscript[0]!, turn]),
    screens: { question: paneCapture("pi--v160-ask-user-question") },
    start: "question",
  });
  await page.goto(`/pane/${encodeURIComponent(PANE)}`);

  // The dock draws the dialog: the question and one button for each option.
  const dock = page.getByRole("group", { name: QUESTION });
  await expect(dock).toBeVisible();
  for (const label of OPTIONS) await expect(dock.getByRole("button", { name: label })).toBeVisible();

  // The Chat card says where the answer is given, and repeats neither the question nor its options.
  await expect(page.getByText(en["chat.question.answerBelow"])).toBeVisible();
  for (const label of OPTIONS) await expect(page.getByText(label, { exact: true })).toHaveCount(1);
  await expect(page.getByText(QUESTION, { exact: true })).toHaveCount(1);

  // What the agent wrote before the question can be read without scrolling: its last two paragraphs
  // whole. Before the change only the last line of the last one showed.
  await expect(page.getByText(BEFORE[2]!, { exact: true })).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(BEFORE[1]!, { exact: true })).toBeInViewport({ ratio: 1 });
});
