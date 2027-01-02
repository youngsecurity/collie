// WHAT WAITS FOR THE AGENT'S INPUT BOX (this fork, issue 198).
//
// A message the agent gave back sits in its input box as a draft, and Chat draws a "Back in the box"
// card for it. A message sent after that (a walky talky message, which the bridge holds over a draft,
// M62 spec 02) waits for the same box. The phone used to say so in three more places: the held card
// over the mirror, the outcome line above the field and the held mark under it. The one card in Chat
// now lists what waits behind its text, and the other three stay quiet for a message it lists.
//
// This module holds the two rules that decision needs, and no React:
//
//   - which held sends wait for the box (`waitsForBox`), and
//   - what a held send reads as to a person (`heldWords`): the bridge holds a walky talky message as
//     the text it will type, which starts with a header line (`[walky-talky wt_…] from operator …`).
//     That line is the agent's to read. A person reads the words under it.

import { t } from "@/lib/i18n";
import type { HeldRow } from "@/lib/surface/send";
import { firstLine, parseEnvelopeHeader, type WalkyLog } from "@/lib/walky";

/** Whether a held send waits for the agent's input box to empty: the bridge's cause `draft_present`. */
export function waitsForBox(row: Pick<HeldRow, "state" | "cause">): boolean {
  return row.state === "held" && row.cause === "draft_present";
}

/**
 * The held sends the returned card lists, out of the pane's held sends. None unless the card is on
 * screen (`card`: Chat is shown, its window is live and holds a returned row), and none on a crew
 * member's pane (`lead` false): the card's Cancel takes the held-cancel route, which does not cross a
 * crew link, so there the outcome line and the Messages sheet keep the message, with the take-backs
 * that do cross it.
 */
export function waitingOnCard(held: readonly HeldRow[] | undefined, where: { readonly card: boolean; readonly lead: boolean }): HeldRow[] {
  if (held === undefined || !where.card || !where.lead) return [];
  return held.filter(waitsForBox);
}

/** A held send as a person reads it. */
export interface HeldWords {
  /** The walky talky message the send carries, or null for an ordinary send. */
  readonly walkyId: string | null;
  /** The words to print, with no header line. */
  readonly text: string;
}

/**
 * What a held send's text reads as. An ordinary send is its own text. A walky talky message is its
 * body: from the pane's list when the list holds the message (the bridge's own record, unescaped),
 * else the lines under the header. An agent's message is typed as one line with no body, so it reads
 * as who sent it, then the body when the list has it.
 */
export function heldWords(text: string, log: WalkyLog | null): HeldWords {
  const head = firstLine(text);
  const header = parseEnvelopeHeader(head);
  if (header === null) return { walkyId: null, text };
  const logged = log?.byId.get(header.id);
  const kind = logged?.kind ?? header.kind;
  if (kind === "operator") {
    // The lines under the header. A text that ends at the header has no body to show.
    const breakAt = text.indexOf("\n");
    const under = breakAt === -1 ? "" : text.slice(breakAt + 1);
    return { walkyId: header.id, text: logged?.body ?? under };
  }
  if (logged === undefined) {
    // No record to name the sender from: the line as typed, without its `[walky-talky …]` tag.
    return { walkyId: header.id, text: head.slice(head.indexOf("] ") + 2) };
  }
  return { walkyId: header.id, text: `${t("walky.card.title", { label: logged.from.label })}\n${logged.body}` };
}

/** The walky talky messages among `rows`, by id: what the composer's own strips stay quiet for. */
export function walkyIdsOf(rows: readonly Pick<HeldRow, "text">[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const row of rows) {
    const id = parseEnvelopeHeader(firstLine(row.text))?.id;
    if (id !== undefined) ids.add(id);
  }
  return ids;
}
