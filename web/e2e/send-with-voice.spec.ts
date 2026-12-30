import { expect, test, type Locator, type Page } from "@playwright/test";

import { en } from "@/lib/i18n/messages/en";

import { installApiStub, pinLocale } from "./fixtures/api";
import { wearPlainLook } from "./fixtures/collie-theme";

// SEND AND THE MICROPHONE SIDE BY SIDE (this fork, issue 188; ADR 0057, fork addendum). With speech set up, upstream
// gives the round button to the microphone while the box is empty and to Send once there is a draft.
// On this fork Send keeps the round button in every state, dim while there is nothing to send, and the
// microphone stands beside Attach. jsdom has no layout, so the places are measured here, in both
// composer layouts and for both hands, at the narrowest phone width and at the project's own.
//
// Stubbed route handlers are blocked from being shadowed by the service worker, hence "block".

test.use({ serviceWorkers: "block" });

const DRAFT = "hello from the keyboard";

interface Seen {
  sends: string[];
  clips: number;
}

async function open(page: Page, layout: "box" | "field", hand: "right" | "left"): Promise<Seen> {
  const seen: Seen = { sends: [], clips: 0 };
  await installApiStub(page);
  // The controls are found by their English names (CLAUDE.md, the locale rule).
  await pinLocale(page, "en");
  // Registered after the stub, so they win: this bridge publishes a speech provider and takes a send.
  await page.route("**/api/config", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ push: false, vapidPublicKey: "", stt: { provider: "openai-compatible", available: true } }),
    }),
  );
  await page.route("**/api/stt", (route) => {
    seen.clips += 1;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, text: "" }) });
  });
  await page.route(
    (url) => url.pathname === "/api/send",
    (route) => {
      // SAFETY: the body is the app's own, `lib/api.ts` posts `{ id, text, ... }` here and nothing else does.
      const body = route.request().postDataJSON() as { id?: string; text?: string };
      seen.sends.push(body.text ?? "");
      // The answer the bridge writes for a send that went in (src/test/handlers.ts `sendAnswer`).
      const answer = { offers: [], receipt: { requestId: body.id ?? "", outcome: "sent", keys: [] } };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(answer) });
    },
  );
  // Playwright's Linux WebKit ships no MediaRecorder (a real iPhone has one), and without one the
  // composer draws no mic (voice-takeover.spec.ts has the full stand-in). Nothing is recorded here, so
  // the class only has to say it can.
  await page.addInitScript(() => {
    if ("MediaRecorder" in window) return;
    class StandInRecorder extends EventTarget {
      static isTypeSupported(type: string) {
        return type === "audio/mp4";
      }
    }
    Object.defineProperty(window, "MediaRecorder", { configurable: true, value: StandInRecorder });
  });
  if (layout === "field") await wearPlainLook(page);
  await page.addInitScript((which) => localStorage.setItem("collie:display-prefs:v4", JSON.stringify({ hand: which })), hand);
  await page.goto("/pane/w1:p1");
  // The box layout names itself; the field layout declares none.
  const box = page.locator('[data-slot="composer-box"]');
  if (layout === "box") await expect(box).toHaveAttribute("data-layout", "box");
  else await expect(box).not.toHaveAttribute("data-layout", "box");
  return seen;
}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A control's box once it holds still: two reads 150 ms apart agree. */
async function settled(page: Page, control: Locator): Promise<Rect> {
  let last = "";
  await expect
    .poll(async () => {
      await page.waitForTimeout(150);
      const now = JSON.stringify(await control.boundingBox());
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return (await control.boundingBox())!;
}

function apart(a: Rect, b: Rect): boolean {
  return a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
}

for (const layout of ["box", "field"] as const) {
  for (const hand of ["right", "left"] as const) {
    for (const width of [320, null] as const) {
      test(`${layout} composer, ${hand} hand, ${width === null ? "project width" : `${String(width)}px`}: Send and the microphone stand side by side, empty and with a draft`, async ({ page }) => {
        if (width !== null) await page.setViewportSize({ width, height: 720 });
        const seen = await open(page, layout, hand);
        const mic = page.getByRole("button", { name: en["composer.mic.recordAria"], exact: true });
        const send = page.getByRole("button", { name: en["composer.send.sendAria"], exact: true });
        const attach = page.locator('[data-slot="composer-box"]').getByRole("button", { name: /attach/i });
        const field = page.getByRole("textbox", { name: en["composer.placeholder.reply"] });

        // EMPTY: both are there, Send is told as unavailable, and nothing overlaps.
        await expect(mic).toBeVisible();
        await expect(mic).toBeEnabled();
        await expect(send).toBeVisible();
        await expect(send).toHaveAttribute("aria-disabled", "true");
        const rest = { mic: await settled(page, mic), send: await settled(page, send), attach: (await attach.boundingBox())!, field: (await field.boundingBox())! };
        expect(apart(rest.mic, rest.send)).toBe(true);
        expect(apart(rest.mic, rest.attach)).toBe(true);
        expect(apart(rest.mic, rest.field)).toBe(true);
        expect(apart(rest.send, rest.field)).toBe(true);
        // Send keeps the outer edge of the row, the microphone stands next to it, then Attach.
        if (hand === "right") expect(rest.attach.x < rest.mic.x && rest.mic.x < rest.send.x).toBe(true);
        else expect(rest.send.x < rest.mic.x && rest.mic.x < rest.attach.x).toBe(true);
        // A tap on Send with nothing to send does nothing: no send, no recording. Forced, because
        // Playwright waits on `aria-disabled` and a finger does not.
        await send.click({ force: true });
        await expect(page.getByRole("group", { name: en["composer.voice.regionAria"] })).toHaveCount(0);
        expect(seen.sends).toEqual([]);

        // A DRAFT: Send is lit, both keep their column, and they still stand apart.
        await field.fill(DRAFT);
        await expect(send).not.toHaveAttribute("aria-disabled", "true");
        const typed = { mic: await settled(page, mic), send: await settled(page, send) };
        expect(Math.abs(typed.mic.x - rest.mic.x)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(typed.send.x - rest.send.x)).toBeLessThanOrEqual(0.5);
        expect(apart(typed.mic, typed.send)).toBe(true);
        expect(apart(typed.mic, (await field.boundingBox())!)).toBe(true);
        expect(apart(typed.send, (await field.boundingBox())!)).toBe(true);

        // SEND is a send: one request with the typed text, and no clip.
        await send.click();
        await expect.poll(() => seen.sends).toEqual([DRAFT]);
        await expect(page.getByRole("group", { name: en["composer.voice.regionAria"] })).toHaveCount(0);
        expect(seen.clips).toBe(0);

        // EMPTY AGAIN: both are back where they stood.
        await expect(field).toHaveValue("");
        await expect(send).toHaveAttribute("aria-disabled", "true");
        await expect(mic).toBeVisible();
        const after = { mic: await settled(page, mic), send: await settled(page, send) };
        expect(Math.abs(after.mic.x - rest.mic.x)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(after.send.x - rest.send.x)).toBeLessThanOrEqual(0.5);
        expect(Math.abs(after.send.y - rest.send.y)).toBeLessThanOrEqual(0.5);
      });
    }
  }
}
