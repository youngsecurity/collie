import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { createMemoryRouter, RouterProvider } from "react-router";

import { __resetHandsFree } from "@/lib/stt";
import { __resetOperatorCommands } from "@/lib/operator-config";
import { server } from "@/test/setup";
import { installFakeMediaRecorder, uninstallFakeMediaRecorder } from "@/test/media-recorder";
import { Composer } from "./composer";

// The composer's second layout, `layout="box"`: one slim row at rest, a taller box with the field on
// top and the buttons in a row of their own when open. Layout only, so these cases read the shape the
// box declares (`data-box`) and which control is the filled main button; the send, draft and speech
// behaviours have their own suites and run on the default layout.

vi.mock("@/lib/liveness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/liveness")>()),
  isLive: () => true,
  useLive: () => true,
}));

vi.mock("@/components/image-editor", () => ({ ImageEditor: () => null }));

function baseProps(overrides: Partial<ComponentProps<typeof Composer>>): ComponentProps<typeof Composer> {
  return {
    paneId: "w1:p1",
    agent: "claude",
    isShell: false,
    gone: false,
    readOnly: false,
    surface: { revision: 1, turn: "idle", modal: "none", composer: "empty" },
    text: "pane output",
    terminalDraft: null,
    rawTerminalDraft: null,
    prefs: { terminalForeground: "", terminalBackground: "", wrap: true, fontSize: 11, draftFontSize: 14, chatFontSize: 14, fontFamily: "system", rawTerminal: false, tapToFocus: true, expandClippedReply: true, stretchText: false },
    display: { open: false, onToggle: vi.fn() },
    onSent: vi.fn(),
    ...overrides,
  };
}

function renderComposer(overrides: Partial<ComponentProps<typeof Composer>> = {}) {
  const router = createMemoryRouter([{ path: "/", element: <Composer {...baseProps(overrides)} /> }]);
  render(<RouterProvider router={router} />);
}

/** The box, once the microphone has been drawn (the capability read is asynchronous). */
async function readyBox(): Promise<HTMLElement> {
  await screen.findByRole("button", { name: /record a voice message/i });
  return document.querySelector<HTMLElement>('[data-slot="composer-box"]')!;
}

const field = () => screen.getByPlaceholderText<HTMLTextAreaElement>(/type a reply/i);
const primary = () => document.querySelector<HTMLElement>('[data-slot="composer-primary"]')!;
const mic = () => document.querySelector<HTMLElement>('[data-slot="composer-mic-draft"]')!;
const sendButton = () => screen.queryByRole("button", { name: "Send" });

beforeAll(() => {
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
beforeEach(() => {
  __resetHandsFree();
  __resetOperatorCommands();
  installFakeMediaRecorder();
  server.use(
    http.get("/api/config", () =>
      HttpResponse.json({ push: false, vapidPublicKey: "", stt: { provider: "openai-compatible", available: true } }),
    ),
  );
});
afterEach(() => {
  uninstallFakeMediaRecorder();
  __resetHandsFree();
  __resetOperatorCommands();
});

describe("Composer layout=box", () => {
  it("is the field layout by default: the box declares no layout and the field keeps its flex row", async () => {
    renderComposer();
    const box = await readyBox();
    expect(box).not.toHaveAttribute("data-layout");
    expect(box).not.toHaveAttribute("data-box");
    expect(box.className).toMatch(/\bflex\b/);
    expect(box.className).not.toMatch(/\bgrid\b/);
    expect(box.className).toMatch(/border-input/);
    expect(field().className).toMatch(/flex-1/);
  });

  // This fork (issue 188; ADR 0057, fork addendum): Send keeps the main button on an empty box, dim, and the microphone
  // stands beside it. Upstream rests with the microphone as the main button and no Send.
  it("rests as one row: the field, attach, the microphone, and a dim Send as the main button", async () => {
    renderComposer({ layout: "box" });
    const box = await readyBox();
    expect(box).toHaveAttribute("data-layout", "box");
    expect(box).toHaveAttribute("data-box", "rest");
    // Everything stands on the first row of the grid.
    const attach = screen.getByRole("button", { name: /attach file/i });
    for (const el of [attach, field(), mic(), primary()]) expect(el.className).toMatch(/row-start-1/);
    expect(primary()).toBe(sendButton());
    expect(primary().className).toMatch(/\bbg-primary\b/);
    expect(primary()).toHaveAttribute("aria-disabled", "true");
    expect(mic()).toHaveAccessibleName(/record a voice message/i);
  });

  it("stays one row when the empty box is focused: the caret alone takes no room", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    await user.click(field());
    expect(field()).toHaveFocus();
    expect(box).toHaveAttribute("data-box", "rest");
    expect(field().className).toMatch(/row-start-1/);
    expect(primary()).toBe(sendButton());
    expect(mic().className).toMatch(/row-start-1/);
  });

  it("opens on the first character: the field takes the full width and the buttons drop under it", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    await user.click(field());
    await user.type(field(), "a");
    expect(box).toHaveAttribute("data-box", "open");
    expect(field().className).toMatch(/col-span-full/);
    expect(field().className).toMatch(/row-start-2/);
    for (const el of [screen.getByRole("button", { name: /attach file/i }), primary()]) {
      expect(el.className).toMatch(/row-start-3/);
    }
  });

  it("makes Send the main button and the microphone a ghost once there is text", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    await user.click(field());
    await user.type(field(), "Make the tab a folder tab");
    expect(box).toHaveAttribute("data-box", "open");
    expect(primary()).toHaveAccessibleName("Send");
    const ghost = document.querySelector<HTMLElement>('[data-slot="composer-mic-draft"]')!;
    expect(ghost).toHaveAccessibleName(/record a voice message/i);
    // A small filled circle, not the main button (Altan, 2026-11-05: bare icons looked loose).
    expect(ghost.className).toMatch(/bg-secondary/);
    expect(ghost.className).not.toMatch(/bg-primary/);
    // The bottom row reads Attach, the small mic, Send: all three at the right, the field's own
    // space growing before them.
    const attach = screen.getByRole("button", { name: /attach file/i });
    expect(attach.className).toMatch(/col-start-2/);
    expect(ghost.className).toMatch(/col-start-3/);
    expect(primary().className).toMatch(/col-start-4/);
  });

  it("closes when the draft is emptied with the focus still in the field, and keeps the same field", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    const before = field();
    await user.click(before);
    await user.type(before, "hello");
    expect(box).toHaveAttribute("data-box", "open");
    await user.clear(before);
    expect(box).toHaveAttribute("data-box", "rest");
    // The same element and still focused: a caret and a draft would have survived both changes.
    expect(field()).toBe(before);
    expect(before).toHaveFocus();
  });

  it("stays open on blur while it holds text, and the draft is kept across the shapes", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    await user.click(field());
    await user.type(field(), "keep this");
    act(() => field().blur());
    expect(box).toHaveAttribute("data-box", "open");
    expect(field().value).toBe("keep this");
  });

  it("stays open while a chip is attached", async () => {
    server.use(http.post(/\/api\/pane\/[^/]+\/upload$/, () => HttpResponse.json({ ok: true, path: "/tmp/shot-1.png" })));
    renderComposer({ layout: "box" });
    const box = await readyBox();
    expect(box).toHaveAttribute("data-box", "rest");
    fireEvent.change(screen.getByTestId("attach-photos"), { target: { files: [new File(["a"], "a.png", { type: "image/png" })] } });
    await waitFor(() => expect(box).toHaveAttribute("data-box", "open"));
    // No text, but a chip is something to send: Send is the main button.
    expect(primary()).toHaveAccessibleName("Send");
    expect(document.querySelector("ul")!.className).toMatch(/row-start-1/);
  });

  it("focuses the field when a tap lands on the box itself, not on a control", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    await user.click(box);
    expect(field()).toHaveFocus();
  });

  it("rests as [field][Attach][mic][Send] and opens to a field of its own text, with no minimum height", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box" });
    const box = await readyBox();
    const attach = screen.getByRole("button", { name: /attach file/i });
    // At rest the buttons stand at the right, and the field takes the first cell.
    expect(box.className).toMatch(/grid-cols-\[1fr_auto_auto_auto\]/);
    expect(field().className).toMatch(/col-start-1/);
    expect(attach.className).toMatch(/col-start-2/);
    expect(mic().className).toMatch(/col-start-3/);
    expect(primary().className).toMatch(/col-start-4/);
    await user.type(field(), "a");
    // Open, the field is as tall as its text: nothing reserves three lines.
    expect(field().className).not.toMatch(/min-h-/);
    expect(attach.className).toMatch(/col-start-2/);
    expect(mic().className).toMatch(/col-start-3/);
    expect(primary().className).toMatch(/col-start-4/);
    for (const el of [attach, mic(), primary()]) expect(el.className).toMatch(/row-start-3/);
  });

  it("rests as [field][Attach][Send] where no speech is set up", async () => {
    server.use(http.get("/api/config", () => HttpResponse.json({ push: false, vapidPublicKey: "" })));
    renderComposer({ layout: "box" });
    await waitFor(() => expect(sendButton()).not.toBeNull());
    const box = document.querySelector<HTMLElement>('[data-slot="composer-box"]')!;
    expect(screen.queryByRole("button", { name: /record a voice message/i })).toBeNull();
    expect(box.className).toMatch(/grid-cols-\[1fr_auto_auto\]/);
    expect(screen.getByRole("button", { name: /attach file/i }).className).toMatch(/col-start-2/);
    expect(primary().className).toMatch(/col-start-3/);
  });

  it("gives the circles 6px of air from the border and from each other", async () => {
    renderComposer({ layout: "box" });
    const box = await readyBox();
    expect(box.className).toMatch(/\bp-1\.5\b/);
    expect(box.className).toMatch(/gap-x-1\.5/);
  });

  it("mirrors for the left hand: Send on the outer left, the microphone, Attach, the field after them", async () => {
    const user = userEvent.setup();
    renderComposer({ layout: "box", hand: "left" });
    const box = await readyBox();
    const attach = screen.getByRole("button", { name: /attach file/i });
    expect(box.className).toMatch(/grid-cols-\[auto_auto_auto_1fr\]/);
    expect(primary().className).toMatch(/col-start-1/);
    expect(mic().className).toMatch(/col-start-2/);
    expect(attach.className).toMatch(/col-start-3/);
    expect(field().className).toMatch(/col-start-4/);
    await user.type(field(), "a");
    expect(primary().className).toMatch(/col-start-1/);
    expect(mic().className).toMatch(/col-start-2/);
    expect(attach.className).toMatch(/col-start-3/);
  });

  describe("the change of shape is played", () => {
    const animate = vi.fn(() => ({ cancel: vi.fn() }));
    beforeEach(() => {
      animate.mockClear();
      Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true, writable: true });
    });
    afterEach(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "animate");
      vi.unstubAllGlobals();
    });

    // This fork (issue 188): the microphone stands in the box at rest too, so no button is new in the
    // open shape. The buttons move from the one row to the row under the field. jsdom measures every
    // rect as zero, so this case gives each element the top of the grid row its class names.
    it("animates the buttons that move when the box opens", async () => {
      const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const top = /row-start-3/.test(this.className) ? 80 : /row-start-2/.test(this.className) ? 40 : 0;
        return new DOMRect(0, top, 36, 36);
      });
      const user = userEvent.setup();
      renderComposer({ layout: "box" });
      await readyBox();
      await user.click(field());
      expect(animate).not.toHaveBeenCalled();
      await user.type(field(), "a");
      expect(animate).toHaveBeenCalled();
      rect.mockRestore();
    });

    it("plays nothing under prefers-reduced-motion", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
      const user = userEvent.setup();
      renderComposer({ layout: "box" });
      await readyBox();
      await user.type(field(), "a");
      expect(animate).not.toHaveBeenCalled();
    });

    it("plays nothing in the field layout", async () => {
      const user = userEvent.setup();
      renderComposer();
      await readyBox();
      await user.type(field(), "a");
      expect(animate).not.toHaveBeenCalled();
    });
  });
});
