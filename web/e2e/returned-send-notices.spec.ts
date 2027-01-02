import { expect, test, type Route } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";
import type { HeldRow } from "@/lib/surface/send";
import type { AgentView, ChatWindowBody, QueuedSendRow, SnapshotResponse } from "@/lib/types";
import type { WalkyRow } from "@/lib/walky";
import { fixtureAgents, fixtureChatWindow, fixtureSnapshot, fixtureTranscript, sendAnswer } from "@/test/handlers";

import { fill, installApiStub, paneCapture, pinLocale } from "./fixtures/api";

// A MESSAGE PULLED BACK INTO THE BOX, AND A SECOND ONE HELD BEHIND IT (this fork, issue 198).
//
// The sequence is the one the bridge's audit log recorded on 2026-12-30 for one Pi pane:
//
//   1. A send while the turn runs. Pi queues it, and Chat draws "Waiting to send".
//   2. The queued text comes back into Pi's input box (the log holds the key `alt+q`, not the control
//      that sent it). Chat draws "Back in the box" with Send and Discard.
//   3. A second text goes out with "Send as message". The bridge holds it, because the box holds the
//      first text.
//
// The phone then said the second message three more times, each with a control of its own: the held
// card over the mirror, the outcome line above the field and the held mark under it. Four notices
// for two messages, and the person who met them cancelled everything to get out. Each notice was
// right by itself, and each has its own vitest file. No test looked at them together.
//
// Now the card in Chat is the one notice: the text in the box with Send and Discard, and under it
// what waits behind it, with one Cancel. The other three stay quiet for a message the card lists.
//
// The bridge is a stub here, so this case says nothing about what the bridge does. It says what a
// person faces on a phone once those three things have happened: which notices stand on the screen
// together, whether the one that remains fits on it, and that the pane view hands the same rows to
// Chat and keeps them from the composer. The parts are pinned in vitest (lib/box-waiting.test.ts,
// session-stream.test.tsx, composer-held.test.tsx, composer-walky.test.tsx).

test.use({ serviceWorkers: "block", isMobile: true, viewport: { width: 412, height: 800 } });

const PANE = "w1:p1";
const ADDRESS = `local/${PANE}`;
const FIRST = "Also run the lint";
const SECOND = "Then open the PR.";
const NOW = Date.parse("2026-12-30T22:19:18Z");

type Phase = "running" | "queued" | "returned" | "waiting";

/** The stub bridge: what it answers follows the phase, and the two sends move the phase. */
interface World {
  phase: Phase;
  /** The request id of the first send, once it went out. */
  firstId: string | null;
  /** The id of the message sent with "Send as message", once it went out. */
  secondId: string | null;
  /** The held sends a Cancel took back, by request id, in order. */
  cancelled: string[];
}

/** The Send Protocol request that carries the second message: what the held row, and its Cancel, name. */
const heldIdOf = (world: World): string => `send_${world.secondId ?? ""}`;
/** Whether the second message still waits: sent, and not taken back. */
const stillHeld = (world: World): boolean => world.secondId !== null && !world.cancelled.includes(heldIdOf(world));

const after = (world: World, phase: Phase): boolean => {
  const order: readonly Phase[] = ["running", "queued", "returned", "waiting"];
  return order.indexOf(world.phase) >= order.indexOf(phase);
};

function snapshotOf(world: World): SnapshotResponse {
  const boxFull = after(world, "returned");
  const held: HeldRow[] =
    !stillHeld(world)
      ? []
      : [
          {
            requestId: heldIdOf(world),
            mode: "send",
            // What the bridge would type: the header line of an operator's message, then its body.
            text: `[walky-talky ${world.secondId ?? ""}] from operator (phone)\n${SECOND}`,
            heldAt: NOW + 35_000,
            expiresAt: NOW + 35_000 + 60 * 60_000,
            state: "held",
            cause: "draft_present",
          },
        ];
  const agent: AgentView = {
    ...fixtureAgents[0]!,
    paneId: PANE,
    agent: "pi",
    status: boxFull ? "idle" : "working",
    hasSession: true,
    sendProtocol: true,
    surface: { revision: 1, turn: boxFull ? "idle" : "running", modal: "none", composer: boxFull ? "draft" : "empty" },
  };
  // The bridge sends `held` only when there is one.
  if (held.length > 0) agent.held = held;
  return { ...fixtureSnapshot, agents: [agent], shellPanes: [] };
}

/** The live Chat answer: one old turn, and the first send as Collie's receipts know it. */
type LiveChat = { paneId: string; available: true } & ChatWindowBody;

function chatOf(world: World): LiveChat {
  const base = fixtureChatWindow([fixtureTranscript[0]!]);
  if (base.page !== "live") throw new Error("the fixture window is not the live page");
  if (world.firstId === null) return base;
  const row: QueuedSendRow = { requestId: world.firstId, state: after(world, "returned") ? "returned" : "queued", text: FIRST };
  return { ...base, queuedSends: [row] };
}

function walkyOf(world: World): WalkyRow[] {
  if (world.secondId === null) return [];
  // Held while it waits; taken back, it stays in the inbox and is not typed.
  const receipt = stillHeld(world)
    ? ({ id: world.secondId, state: "accepted", reason: "draft present", verified: "local", at: NOW + 35_000, by: "solo", target: ADDRESS } as const)
    : ({ id: world.secondId, state: "inbox-only", reason: "cancelled", verified: "local", at: NOW + 96_000, by: "solo", target: ADDRESS } as const);
  return [{ v: 1, id: world.secondId, kind: "operator", from: { memberId: null, address: null, harness: null, label: "phone" }, to: ADDRESS, replyTo: null, at: NOW + 35_000, body: SECOND, signer: null, signature: null, receipt }];
}

/** Everything this stub answers with. */
type Answer = SnapshotResponse | LiveChat | { messages: WalkyRow[] } | { paneId: string; text: string; truncated: boolean; revision: number } | ReturnType<typeof sendAnswer> | { receipt: WalkyRow["receipt"] } | { result: "cancelled" };

const json = (route: Route, body: Answer) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

test("two messages, one back in the box and one held behind it, and what the phone shows for them", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "app-phone", "a phone-size layout claim; one engine is enough to show it");
  const world: World = { phase: "running", firstId: null, secondId: null, cancelled: [] };
  const pane = `/api/pane/${encodeURIComponent(PANE)}`;
  const screens = {
    running: paneCapture("pi--v130-core-working--w120"),
    queued: paneCapture("pi--v130-queue-after--w120"),
    returned: paneCapture("pi--v130-core-draft--w120"),
    waiting: paneCapture("pi--v130-core-draft--w120"),
  } satisfies Record<Phase, string>;

  await installApiStub(page);
  await pinLocale(page, "en");
  await page.route((url) => url.pathname === "/api/snapshot", (route) => json(route, snapshotOf(world)));
  await page.route((url) => url.pathname === `${pane}/chat`, (route) => json(route, chatOf(world)));
  await page.route((url) => url.pathname === `${pane}/walky`, (route) => json(route, { messages: walkyOf(world) }));
  await page.route((url) => url.pathname === pane, (route) => json(route, { paneId: PANE, text: screens[world.phase], truncated: false, revision: 1 }));
  await page.route(
    (url) => url.pathname === "/api/send",
    (route) => {
      // SAFETY: the body is the app's own: `lib/api.ts` is the only caller and it posts `{ id, pane, text, mode, ... }`.
      const body = route.request().postDataJSON() as { id: string; text: string };
      expect(body.text).toBe(FIRST);
      world.firstId = body.id;
      world.phase = "queued";
      return json(route, sendAnswer(body.id, "sent", undefined, { queued: true }));
    },
  );
  // The held-cancel route, `DELETE /api/send/<id>`: the row leaves the pane's held sends.
  await page.route(
    (url) => url.pathname.startsWith("/api/send/"),
    (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      world.cancelled.push(decodeURIComponent(new URL(route.request().url()).pathname.slice("/api/send/".length)));
      return json(route, { result: "cancelled" });
    },
  );
  await page.route(
    (url) => url.pathname === "/api/walky",
    (route) => {
      // SAFETY: the body is the app's own: `lib/api.ts`'s `postWalky` is the only caller and it posts `{ id, to, body }`.
      const body = route.request().postDataJSON() as { id: string; to: string; body: string };
      expect(body).toMatchObject({ to: ADDRESS, body: SECOND });
      world.secondId = body.id;
      world.phase = "waiting";
      return json(route, { receipt: { id: body.id, state: "accepted", reason: "draft present", verified: "local", at: NOW + 35_000, by: "solo", target: body.to } });
    },
  );

  await page.goto(`/pane/${encodeURIComponent(PANE)}`);
  const field = page.getByPlaceholder(en["composer.placeholder.reply"]);
  const send = page.getByRole("button", { name: en["composer.send.sendAria"], exact: true });

  // 1. A send while the turn runs: Pi queues it.
  await field.fill(FIRST);
  await send.click();
  await expect(page.getByText(en["chat.stream.queued"])).toBeVisible();
  await expect(page.getByText(FIRST, { exact: true })).toBeVisible();

  // 2. The text comes back into Pi's box. The pane changed, not the phone: the next poll reads it.
  world.phase = "returned";
  const returned = page.getByText(en["chat.stream.returned"], { exact: true });
  await expect(returned).toBeVisible({ timeout: 20_000 });

  // 3. A second text, sent as a message to this pane (the Send button's long-press menu).
  await field.fill(SECOND);
  await send.click({ button: "right" });
  await page.getByRole("button", { name: en["walky.composer.sendAsMessage"] }).click();

  // WHAT STANDS ON THE SCREEN NOW, for two messages: one notice, the card in Chat.
  const behind = page.getByText(fill(en["chat.stream.returnedWaiting.one"], { count: 1 }), { exact: true });
  const second = page.getByText(SECOND, { exact: true });
  const cancel = page.getByRole("button", { name: en["composer.held.cancelAria"] });
  await expect(behind).toBeVisible({ timeout: 20_000 });
  await expect(returned).toBeVisible();
  // Each text once: the one in the box, and the one that waits behind it, in the person's own words.
  await expect(page.getByText(FIRST, { exact: true })).toHaveCount(1);
  await expect(second).toHaveCount(1);
  await expect(page.getByText(/walky-talky/u)).toHaveCount(0);
  // One way on for each: the box's Discard and Send, the waiting message's Cancel.
  await expect(page.getByRole("button", { name: en["chat.stream.returnedDiscardAria"] })).toBeVisible();
  await expect(page.getByRole("button", { name: en["chat.stream.returnedSendAria"] })).toBeVisible();
  await expect(cancel).toHaveCount(1);
  // The three notices that said the same message again are not drawn: the held card over the mirror,
  // the outcome line above the field, and the held mark under it.
  const heldCard = page.getByText(en["composer.held.draft"], { exact: true });
  const mark = page.getByRole("button", { name: fill(en["walky.held.mark.one"], { count: 1 }) });
  const note = page.getByText(new RegExp(`^${fill(en["walky.composer.outcome"], { label: en["walky.composer.toThisPane"], state: "" })}`, "u"));
  await expect(heldCard).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await expect(note).toHaveCount(0);

  // The strips above the box close with a transition: measure and draw the screen at rest.
  // An animation that repeats for ever (a spinner) has no end to wait for.
  const atRest = () =>
    page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity))
          .map((animation) => animation.finished.catch(() => null)),
      ),
    );
  await atRest();
  // The whole notice is on the screen without scrolling, with its Cancel.
  await expect(second).toBeInViewport({ ratio: 1 });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  // Evidence for a person, never a comparison (CLAUDE.md, the two prohibitions).
  const shot = testInfo.outputPath("phone-after-second-send.png");
  await page.screenshot({ path: shot });
  await testInfo.attach("the phone after the second send", { path: shot, contentType: "image/png" });

  // THE CARD IS CHAT'S. With the terminal shown there is no card to carry the waiting message, so the
  // composer says it as before: the held card and the held mark.
  const view = page.getByRole("radiogroup", { name: en["chat.mode.view.label"] });
  await page.getByRole("button", { name: en["composer.controls.displayAria"] }).click();
  await view.getByRole("radio", { name: en["chat.mode.option.terminal"] }).click();
  await expect(heldCard).toBeVisible();
  await expect(mark).toBeVisible();
  await expect(behind).toHaveCount(0);
  await view.getByRole("radio", { name: en["chat.mode.option.chat"] }).click();
  await expect(behind).toBeVisible();
  await expect(heldCard).toHaveCount(0);
  await expect(mark).toHaveCount(0);
  await page.getByRole("dialog").getByRole("button", { name: en["common.closeAria"] }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // CANCEL TAKES THE WAITING MESSAGE BACK, once, by the held send's own id, and the card keeps the box.
  await cancel.click();
  await expect(behind).toHaveCount(0);
  await expect(second).toHaveCount(0);
  expect(world.cancelled).toEqual([`send_${world.secondId ?? ""}`]);
  await expect(returned).toBeVisible();
  await expect(page.getByRole("button", { name: en["chat.stream.returnedSendAria"] })).toBeVisible();
});
