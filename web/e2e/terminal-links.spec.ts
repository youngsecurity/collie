import { expect, test } from "@playwright/test";

import { fixtureAgents, fixtureSnapshot } from "@/test/handlers";
import { installApiStub } from "./fixtures/api";

test.use({ serviceWorkers: "block", isMobile: true });

// Without a session log, Chat falls back to the screen. Only the ANSI read has this label.
for (const paneView of ["terminal", "chat"]) {
  test(`${paneView} without a journal opens an OSC 8 label without leaving the pane`, async ({ page, context }) => {
    const issue = "https://github.com/bitwarden/clients/issues/25860";
    const label = "Bitwarden issue 25860";
    const text = `See \x1b[4m\x1b]8;;${issue}\x1b\\${label}\x1b]8;;\x1b\\\x1b[0m here`;
    await installApiStub(page);
    await context.route("https://github.com/**", (route) => route.fulfill({ contentType: "text/html", body: "stub" }));
    await page.addInitScript((view) => {
      localStorage.setItem("collie:dash-prefs:v1", JSON.stringify({ paneView: view }));
    }, paneView);
    await page.route((url) => url.pathname === "/api/snapshot", (route) => route.fulfill({
      json: {
        ...fixtureSnapshot,
        agents: [{ ...fixtureAgents[0]!, agent: "pi", status: "idle", hasSession: false }],
        shellPanes: [],
      },
    }));
    await page.route((url) => /^\/api\/pane\/[^/]+$/.test(url.pathname), (route) => route.fulfill({
      json: { paneId: "w1:p1", text, truncated: false, revision: 1 },
    }));
    await page.goto("/pane/w1:p1");
    const link = page.getByRole("link", { name: label, exact: true });
    await expect(link).toHaveAttribute("href", issue);
    const [tab] = await Promise.all([context.waitForEvent("page"), link.tap()]);
    await expect(tab).toHaveURL(issue);
    await tab.close();
    await expect(page).toHaveURL("/pane/w1:p1");
  });
}
