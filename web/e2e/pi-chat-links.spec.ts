import { expect, test } from "@playwright/test";

import { fixtureAgents, fixtureChatWindow, fixtureSnapshot, fixtureTranscript } from "@/test/handlers";
import { installApiStub, installPaneWorld, paneCapture } from "./fixtures/api";

const ISSUE = "https://github.com/bitwarden/clients/issues/25860";
const LABEL = 'GitHub Issue #25860: Popup vault intermittently stuck on "0 items"';

test.use({ serviceWorkers: "block", isMobile: true });

test.beforeEach(async ({ page, context }) => {
  await installApiStub(page);
  // A new tab's first request bypasses page.route. Keep it off GitHub too.
  await context.route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "stub" }));

  // Only the journal reply carries the links. The pane screen is an idle Pi prompt.
  const chat = fixtureChatWindow([
    fixtureTranscript[0]!,
    { ...fixtureTranscript[1]!, parts: [{ kind: "text", text: `[${LABEL}](${ISSUE})\n\n${ISSUE}` }] },
  ]);
  await installPaneWorld(page, {
    paneId: chat.paneId,
    snapshot: {
      ...fixtureSnapshot,
      agents: [{ ...fixtureAgents[0]!, agent: "pi", status: "idle", hasSession: true }],
      shellPanes: [],
    },
    chat,
    screens: { idle: paneCapture("pi--v110-stock-narrow-idle") },
    start: "idle",
  });
  await page.goto(`/pane/${encodeURIComponent(chat.paneId)}`);
});

for (const [kind, name] of [["Markdown label", LABEL], ["bare URL", ISSUE]] as const) {
  test(`Pi Chat opens the issue from every line of the ${kind}`, async ({ page, context }) => {
    const link = page.getByRole("link", { name, exact: true });
    await expect(link).toHaveAttribute("href", ISSUE);
    await link.scrollIntoViewIfNeeded();
    // A wrapped inline link's bounding box includes blank space. Tap the text on each line.
    const points = await link.evaluate((a) =>
      Array.from(a.getClientRects(), (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 })),
    );
    expect(points.length).toBeGreaterThan(0);
    const pane = page.url();
    for (const { x, y } of points) {
      const [tab] = await Promise.all([context.waitForEvent("page"), page.touchscreen.tap(x, y)]);
      await expect(tab).toHaveURL(ISSUE);
      await tab.close();
      await expect(page).toHaveURL(pane);
    }
  });
}
