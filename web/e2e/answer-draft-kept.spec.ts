import { expect, test, type Page } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";
import { fixtureAgents, fixtureChatWindow, fixtureSnapshot, fixtureTranscript } from "@/test/handlers";

import { installApiStub, pinLocale, installPaneWorld, paneCapture, type PaneWorld } from "./fixtures/api";

// AN UNSENT ANSWER SURVIVES A VISIT TO HISTORY (this fork, issue 184). A pi question is open and the
// person is writing an answer in the card. "Show entire history" opens another route, so the card
// leaves the screen; before the fix the answer went with it. Now the phone's Back returns to the same
// question with the same text and caret, and nothing was sent on the way. A different question on
// the pane gets none of it.
//
// Stubbed route handlers are blocked from being shadowed by the service worker, hence "block".

test.use({ serviceWorkers: "block", isMobile: true });

const PANE = "w1:p1";
const ANSWER = "first line\nsecond line";
const QUESTION = paneCapture("pi--v110-question-single");
// The same capture asking other words: another question on the same pane.
const OTHER = QUESTION.replaceAll("Pick a color for the Collie probe?", "Pick a shape for the Collie probe?");

async function open(page: Page): Promise<PaneWorld> {
  await installApiStub(page);
  // The controls are found by their English names (CLAUDE.md, the locale rule).
  await pinLocale(page, "en");
  await page.addInitScript(() => localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: "terminal" })));
  const world = await installPaneWorld(page, {
    paneId: PANE,
    snapshot: {
      ...fixtureSnapshot,
      agents: [{ ...fixtureAgents[0]!, paneId: PANE, agent: "pi", status: "blocked", hasSession: true }],
      shellPanes: [],
    },
    chat: fixtureChatWindow([fixtureTranscript[0]!, fixtureTranscript[1]!]),
    screens: { question: QUESTION, other: OTHER },
    start: "question",
  });
  await page.goto(`/pane/${encodeURIComponent(PANE)}`);
  return world;
}

const field = (page: Page) => page.getByRole("textbox", { name: en["prompt.feedback.answer.textAria"] });
const offer = (page: Page) => page.getByRole("button", { name: en["prompt.feedback.answer.offer"] });
const history = (page: Page) => page.getByRole("button", { name: en["chat.scrollback.showHistory"] });

/** Open the card's editor and write the two-line answer, with the caret after "first". */
async function write(page: Page): Promise<void> {
  await offer(page).click();
  await field(page).fill(ANSWER);
  // The caret is moved with the keyboard, as a person moves it: from the end back to after "first".
  for (let i = ANSWER.length; i > 5; i--) await field(page).press("ArrowLeft");
  expect(await field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([5, 5]);
}

test("the answer being written is still there after Show entire history and Back, twice, and nothing was sent", async ({ page }) => {
  const world = await open(page);
  await write(page);

  for (const visit of [1, 2]) {
    await history(page).click();
    await expect(page, `visit ${String(visit)}`).toHaveURL(/\/history/);
    await expect(field(page)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/pane/${encodeURIComponent(PANE)}$`));
    await expect(field(page)).toHaveValue(ANSWER);
    expect(await field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([5, 5]);
  }
  // Leaving and coming back typed nothing into the pane and pressed no key.
  expect(world.writes).toEqual([]);
});

test("a redraw of the same question keeps the answer; another question gets none of it", async ({ page }) => {
  const world = await open(page);
  await write(page);

  // The same question drawn again while the person reads history: the answer comes back.
  await history(page).click();
  await expect(page).toHaveURL(/\/history/);
  world.show("question");
  await page.goBack();
  await expect(field(page)).toHaveValue(ANSWER);

  // Another question takes the pane while the person reads history: the card opens empty.
  await history(page).click();
  await expect(page).toHaveURL(/\/history/);
  world.show("other");
  await page.goBack();
  await expect(page.getByText("Pick a shape for the Collie probe?").first()).toBeVisible();
  await expect(offer(page)).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  expect(world.writes).toEqual([]);
});
