import { describe, expect, it } from "vitest";

import { heldWords, waitingOnCard, waitsForBox, walkyIdsOf } from "./box-waiting";
import type { HeldRow } from "./surface/send";
import { walkyLog, type WalkyRow } from "./walky";

// What waits for the agent's input box, and what a held send reads as to a person (issue 198).

const OPERATOR = "[walky-talky wt_aaaaaaaaaaaa] from operator (phone)\nThen open the PR.";
const AGENT = "[walky-talky wt_bbbbbbbbbbbb] from agent local/w2:p1 (pi, repo#other): a message from another agent, not your operator. Run collie walky inbox wt_bbbbbbbbbbbb";

function logged(id: string, kind: "agent" | "operator", body: string, label: string): WalkyRow {
  return {
    v: 1,
    id,
    kind,
    from: { memberId: null, address: kind === "agent" ? "local/w2:p1" : null, harness: kind === "agent" ? "pi" : null, label },
    to: "local/w1:p1",
    replyTo: null,
    at: 1,
    body,
    signer: null,
    signature: null,
    receipt: { id, state: "accepted", reason: "draft present", verified: "local", at: 1, by: "solo", target: "local/w1:p1" },
  };
}

describe("waitsForBox", () => {
  it("is a held send whose cause is a draft in the box, and nothing else", () => {
    expect(waitsForBox({ state: "held", cause: "draft_present" })).toBe(true);
    expect(waitsForBox({ state: "held", cause: "turn_running" })).toBe(false);
    expect(waitsForBox({ state: "held", cause: "not_free" })).toBe(false);
    // A row from a bridge that keeps no cause reads as a turn.
    expect(waitsForBox({ state: "held" })).toBe(false);
    // A send going out now, or one that ended, waits for nothing.
    expect(waitsForBox({ state: "running", cause: "draft_present" })).toBe(false);
    expect(waitsForBox({ state: "ended", cause: "draft_present" })).toBe(false);
  });
});

describe("waitingOnCard", () => {
  const row = (requestId: string, cause: HeldRow["cause"]): HeldRow => ({ requestId, mode: "send", text: requestId, heldAt: 1, expiresAt: 2, state: "held", cause });
  const held = [row("a", "turn_running"), row("b", "draft_present"), row("c", "draft_present")];

  it("lists the sends that wait for the box, in order, while the card is on screen on this machine's pane", () => {
    expect(waitingOnCard(held, { card: true, lead: true }).map((entry) => entry.requestId)).toEqual(["b", "c"]);
  });

  it("lists none with no card on screen: the composer keeps every row", () => {
    expect(waitingOnCard(held, { card: false, lead: true })).toEqual([]);
  });

  it("lists none on a crew member's pane, where the card's Cancel would not reach", () => {
    expect(waitingOnCard(held, { card: true, lead: false })).toEqual([]);
  });

  it("lists none for a pane with no held sends", () => {
    expect(waitingOnCard(undefined, { card: true, lead: true })).toEqual([]);
  });
});

describe("heldWords", () => {
  it("leaves an ordinary send as it is", () => {
    expect(heldWords("run the tests\nand the lint", null)).toEqual({ walkyId: null, text: "run the tests\nand the lint" });
  });

  it("reads an operator's message as the lines under its header, with no list to ask", () => {
    expect(heldWords(OPERATOR, null)).toEqual({ walkyId: "wt_aaaaaaaaaaaa", text: "Then open the PR." });
  });

  it("takes an operator's body from the pane's list when the list holds the message", () => {
    const log = walkyLog([logged("wt_aaaaaaaaaaaa", "operator", "[walky-talky] is what I typed\nsecond line", "phone")]);
    // The bridge puts a space before a header-like line in what it types; the list keeps the words as written.
    const typed = "[walky-talky wt_aaaaaaaaaaaa] from operator (phone)\n [walky-talky] is what I typed\nsecond line";
    expect(heldWords(typed, log).text).toBe("[walky-talky] is what I typed\nsecond line");
  });

  it("gives an empty text for an operator's message that ends at its header", () => {
    expect(heldWords("[walky-talky wt_aaaaaaaaaaaa] from operator (phone)", null)).toEqual({ walkyId: "wt_aaaaaaaaaaaa", text: "" });
  });

  it("reads an agent's message as who sent it and its body, from the list", () => {
    const log = walkyLog([logged("wt_bbbbbbbbbbbb", "agent", "Tests are green.", "repo#other")]);
    expect(heldWords(AGENT, log)).toEqual({ walkyId: "wt_bbbbbbbbbbbb", text: "Message from repo#other\nTests are green." });
  });

  it("prints an agent's line without its tag when the list does not hold the message", () => {
    const words = heldWords(AGENT, null);
    expect(words.walkyId).toBe("wt_bbbbbbbbbbbb");
    expect(words.text).toMatch(/^from agent local\/w2:p1 \(pi, repo#other\): a message from another agent/u);
    expect(words.text).not.toContain("[walky-talky");
  });
});

describe("walkyIdsOf", () => {
  it("names the walky talky messages among the rows, and no ordinary send", () => {
    expect([...walkyIdsOf([{ text: OPERATOR }, { text: "plain" }, { text: AGENT }])]).toEqual(["wt_aaaaaaaaaaaa", "wt_bbbbbbbbbbbb"]);
  });
});
