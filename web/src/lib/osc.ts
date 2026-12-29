// OSC is invisible to both the terminal mirror and the bridge. Keep its byte boundaries
// identical when projecting plain rows, measuring columns, and painting hyperlinks.
export function readOsc(text: string, at: number) {
  const c1 = text[at] === "\x9d";
  if (!c1 && !(text[at] === "\x1b" && text[at + 1] === "]")) return null;
  const start = at + (c1 ? 1 : 2);
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\x07" || text[i] === "\x9c") return { start, stop: i, end: i + 1 };
    if (text[i] === "\x1b" && text[i + 1] === "\\") return { start, stop: i, end: i + 2 };
  }
  // No terminator: consume the remainder without activating a link.
  return { start, stop: text.length, end: text.length };
}

/** Remove OSC metadata only. Leave SGR and other terminal controls for the caller. */
export function stripOsc(text: string): string {
  if (!text.includes("\x1b]") && !text.includes("\x9d")) return text;
  let result = "";
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const osc = readOsc(text, i);
    if (!osc) continue;
    // Keep incomplete input in the comparison so an unknown suffix cannot authorize a tap.
    if (osc.stop === text.length) break;
    result += text.slice(from, i);
    from = osc.end;
    i = from - 1;
  }
  return result + text.slice(from);
}
