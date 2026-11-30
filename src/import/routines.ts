/**
 * Routines read from an L5X: an ST routine's lines, an RLL routine's rungs (neutral text and
 * comment, L5X_GUIDE §5), and a rung written as qSFC ladder. Shared by the program's routines
 * and an Add-On Instruction's (Phase 6b).
 */
import { formatRung, parseNeutral, withComment } from "../ladder/format.js";
import { nodeText } from "../ladder/export.js";
import { parseLadder } from "../ladder/parse.js";
import { formatDuration } from "../render/ascii.js";
import { attr, scanDescendants, type ScanElement } from "../tidy/scan.js";

const lineText = (el: ScanElement): string => el.text.replace(/^\r?\n|\r?\n$/g, "");

export function stLines(el: ScanElement | undefined): string[] {
  if (!el) return [];
  const lines = scanDescendants(el, "Line");
  const num = (l: ScanElement) => Number(attr(l, "Number") ?? 0);
  return [...lines].sort((a, b) => num(a) - num(b)).map(lineText);
}

/** Rungs of an RLL routine: neutral text and comment (L5X_GUIDE §5). */
export function rllRungs(el: ScanElement | undefined): Array<{ text: string; comment?: string }> {
  if (!el) return [];
  const num = (r: ScanElement) => Number(attr(r, "Number") ?? 0);
  return scanDescendants(el, "Rung")
    .sort((a, b) => num(a) - num(b))
    .map((r) => {
      const t = r.children.find((c) => c.name === "Text");
      const c = r.children.find((x) => x.name === "Comment");
      const text = t ? t.text.replace(/\s+/g, " ").trim() : "NOP();";
      const comment = c?.text.replace(/\r\n/g, "\n").trim();
      return comment ? { text, comment } : { text };
    });
}

/**
 * A rung as qSFC ladder (`rung a ( b )`), or as its neutral text (`rung XIC(a)OTE(b);`) when the
 * ladder form wouldn't give the same text back. `preset`: a timer's or counter's preset, for its box.
 */
export function rungLines(text: string, comment: string | undefined, isRoutine: (name: string) => boolean, preset: (tag: string) => number): string[] {
  const plain = withComment([`rung ${text}`], comment);
  const body = parseNeutral(text);
  if (!body || text === "NOP();") return plain;
  const presetText = (tag: string, box: string): string | undefined => {
    const pre = preset(tag);
    if (!Number.isInteger(pre) || pre <= 0) return undefined;
    return box === "CTU" || box === "CTD" ? String(pre) : formatDuration(pre);
  };
  const lines = formatRung(body, comment, { isRoutine, preset: presetText });
  const diags: Parameters<typeof parseLadder>[1] = [];
  const back = parseLadder(lines.map((raw, i) => ({ line: i + 1, raw })), diags);
  const same = back.length === 1 && back[0]!.body && !diags.some((d) => d.severity === "error") &&
    `${nodeText(back[0]!.body, (t) => t)};`.replace(/\s+/g, "").replace(/JSR\((\w+)\)/g, "JSR($1,0)").toLowerCase() === text.replace(/\s+/g, "").toLowerCase();
  return same ? lines : plain;
}

/** A description as qSFC writes it: one line, in double quotes. */
export const quote = (s: string): string => `"${s.replace(/\s*\n\s*/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
