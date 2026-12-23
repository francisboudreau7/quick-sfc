/**
 * Editing aids for ladder rungs in the bar syntax (Phase 5d, SPEC §4.6): pure functions on the
 * lines of the file, used by app/editor.ts. Lines are 0-based here; columns are 0-based offsets.
 */
import { formatRung, formatRungLogic, parseNeutral } from "../src/ladder/format.js";
import { nodeText } from "../src/ladder/export.js";
import { parseLadder } from "../src/ladder/parse.js";
import type { Diagnostic } from "../src/model/diagnostics.js";

const HEADER = /^\s*(sfc|st|ladder|program|controller)\b(?!\s*[:=])/i;
/** A `test "…"` block (SPEC §7.8) ends the routine above it. */
const TEST = /^\s*test\s*"/i;
const RUNG = /^\s*rung\b/i;

/** For each line: is it in a ladder routine (after `ladder x`, before the next header)? */
export function ladderMask(lines: readonly string[]): boolean[] {
  let on = false;
  return lines.map((l) => {
    const m = HEADER.exec(l);
    if (TEST.test(l)) on = false;
    if (m) on = m[1]!.toLowerCase() === "ladder";
    return on && !m;
  });
}

const COMMENT = /^\s*\/\//;

/**
 * The rung holding line `i` (its `rung` line to its last row), or undefined; `top` is its first
 * line, counting the `//` comment lines directly above it.
 */
export function rungAt(lines: readonly string[], i: number, mask = ladderMask(lines)): { from: number; to: number; top: number } | undefined {
  if (!mask[i] || lines[i]!.trim() === "" || COMMENT.test(lines[i]!)) return undefined;
  let from = i;
  while (from >= 0 && !RUNG.test(lines[from]!)) {
    if (!mask[from] || lines[from]!.trim() === "" || COMMENT.test(lines[from]!) || !/^\s/.test(lines[from]!)) return undefined;
    from--;
  }
  if (from < 0) return undefined;
  let to = from;
  const row = (k: number): boolean => mask[k]! && lines[k]!.trim() !== "" && !COMMENT.test(lines[k]!) && !RUNG.test(lines[k]!) && /^\s/.test(lines[k]!);
  while (to + 1 < lines.length && row(to + 1)) to++;
  let top = from;
  while (top > 0 && mask[top - 1] && COMMENT.test(lines[top - 1]!)) top--;
  return { from, to, top };
}

/** Every rung of the file: its lines and its number in its routine. */
export function rungsOf(lines: readonly string[]): Array<{ from: number; to: number; top: number; n: number }> {
  const mask = ladderMask(lines);
  const out: Array<{ from: number; to: number; top: number; n: number }> = [];
  let n = 0;
  lines.forEach((l, i) => {
    if (HEADER.test(l)) n = 0;
    if (!mask[i] || !RUNG.test(l)) return;
    const r = rungAt(lines, i, mask);
    if (r) out.push({ ...r, n: n++ });
  });
  return out;
}

/** Strings and `//` comments blanked, so bars inside them don't count. */
function code(l: string): string {
  let out = "";
  let q = false;
  for (let i = 0; i < l.length; i++) {
    const c = l[i]!;
    if (!q && c === "/" && l[i + 1] === "/") return out + " ".repeat(l.length - i);
    if (c === '"') q = !q;
    out += q && c !== '"' ? " " : c;
  }
  return out;
}

/**
 * Lines up the closing bars of every branch of a rung (live alignment, Tidy): for a run of rows
 * with `|` on the same column, where every row has a next `|` with no other bar in between, the
 * next bars are put one space after the longest row's content.
 */
export function alignRung(rung: readonly string[]): string[] {
  const rows = lineUp(rung);
  // never change what a valid rung means (deep nested or side-by-side shapes can mislead the
  // column rules): a rung that reads fine keeps its text unless the result reads the same
  const was = rungStudioText(rung);
  if (was !== undefined && rungStudioText(rows) !== was) return [...rung];
  return rows;
}

function lineUp(rung: readonly string[]): string[] {
  const rows = [...rung];
  for (let pass = 0; pass < 12; pass++) {
    let changed = false;
    const c = rows.map(code);
    const width = Math.max(0, ...c.map((l) => l.length));
    for (let col = 0; col < width && !changed; col++) {
      let r = 0;
      while (r < rows.length && !changed) {
        if (c[r]![col] !== "|") {
          r++;
          continue;
        }
        let end = r;
        while (end + 1 < rows.length && c[end + 1]![col] === "|") end++;
        if (end > r) {
          const run = Array.from({ length: end - r + 1 }, (_, k) => r + k);
          const next = run.map((k) => c[k]!.indexOf("|", col + 1));
          // a next bar that is part of a column run on other rows opens a nested branch: not ours
          const runOf = (k: number, x: number): number[] => {
            let a = k;
            while (a > 0 && c[a - 1]![x] === "|") a--;
            let b = k;
            while (b + 1 < c.length && c[b + 1]![x] === "|") b++;
            return Array.from({ length: b - a + 1 }, (_, i) => a + i);
          };
          const nested = run.some((k, j) => {
            const other = runOf(k, next[j]!);
            return other.length > 1 && (other[0] !== r || other.length !== run.length);
          });
          if (!nested && next.every((x) => x > col) && new Set(next).size > 1) {
            const contentEnd = run.map((k, j) => c[k]!.slice(col + 1, next[j]).trimEnd().length + col + 1);
            // only wire between the bars (`| |`): the next bars belong to an outer branch
            if (contentEnd.every((e) => e === col + 1)) {
              r = end + 1;
              continue;
            }
            const target = Math.max(...contentEnd) + 1;
            run.forEach((k, j) => {
              const row = rows[k]!;
              const before = row.slice(0, contentEnd[j]);
              const after = row.slice(next[j]);
              const fixed = before + " ".repeat(target - contentEnd[j]!) + after;
              if (fixed !== row) {
                rows[k] = fixed;
                changed = true;
              }
            });
          }
        }
        r = end + 1;
      }
    }
    if (!changed) break;
  }
  return rows;
}

/**
 * Enter on a branch row: the next row, its `|` under the branch's bar (the last `|` before the
 * cursor) and its closing `|` under this row's (the first `|` after it). Undefined when the
 * cursor is not in a branch.
 */
export function nextRow(line: string, col: number): { text: string; cursor: number } | undefined {
  const c = code(line);
  const open = c.lastIndexOf("|", col - 1);
  if (open < 0) return undefined;
  const close = c.indexOf("|", col);
  const text = " ".repeat(open) + (close > open ? `|${" ".repeat(close - open - 1)}|` : "| ");
  return { text, cursor: open + 2 };
}

/** A row with only bars and spaces: Enter there leaves the branch. */
export function emptyRow(line: string): boolean {
  return /^\s*\|[\s|]*$/.test(line) && !RUNG.test(line);
}

/** Starts of the parts of a rung line (contacts, coils, boxes, bars), for Tab / Shift+Tab. */
export function partStarts(line: string): number[] {
  const c = code(line);
  const out: number[] = [];
  const re = /\([^)]*\)|\[[^\]]*\]|\bNOT\s+[\w.]+|\brising\s+[\w.]+|[\w.]+\s*(?:>=|<=|<>|=|<|>)\s*[\w.]+|\b(?!rung\b|AND\b|OR\b)[A-Za-z_][\w.]*/gi;
  for (const m of c.matchAll(re)) out.push(m.index!);
  return out;
}

/** The position Tab (dir 1) or Shift+Tab (-1) goes to from (line, col) in rung lines from..to. */
export function nextPart(lines: readonly string[], line: number, col: number, dir: 1 | -1, from: number, to: number): { line: number; col: number } | undefined {
  const all: Array<{ line: number; col: number }> = [];
  for (let i = from; i <= to; i++) for (const s of partStarts(lines[i]!)) all.push({ line: i, col: s });
  const after = (p: { line: number; col: number }) => p.line > line || (p.line === line && p.col > col);
  const before = (p: { line: number; col: number }) => p.line < line || (p.line === line && p.col < col);
  return dir === 1 ? all.find(after) : [...all].reverse().find(before);
}

/** Wrap columns a..b of a rung row in a branch: `| … |` there, an empty row under it. */
export function wrapInBranch(line: string, a: number, b: number): { first: string; second: string } {
  const inner = line.slice(a, b).trim();
  const first = `${line.slice(0, a)}| ${inner} |${line.slice(b)}`;
  const second = `${" ".repeat(a)}| ${" ".repeat(inner.length)} |`;
  return { first, second };
}

/** Toggle the contact at col: `x` ↔ `NOT x`. Undefined when the cursor is not on a contact. */
export function toggleContact(line: string, col: number): { text: string; col: number } | undefined {
  const c = code(line);
  // inside ( ) or [ ]: not a contact
  const opens = (o: string, cl: string) => c.lastIndexOf(o, col - 1) > c.lastIndexOf(cl, col - 1);
  if (opens("(", ")") || opens("[", "]")) return undefined;
  let s = col;
  while (s > 0 && /[\w.]/.test(c[s - 1]!)) s--;
  let e = col;
  while (e < c.length && /[\w.]/.test(c[e]!)) e++;
  if (s === e) return undefined;
  const word = c.slice(s, e);
  if (/^(rung|AND|OR|rising)$/i.test(word)) return undefined;
  if (/^NOT$/i.test(word)) {
    const rest = line.slice(e).replace(/^\s+/, "");
    return { text: line.slice(0, s) + rest, col: s };
  }
  const pre = /NOT\s+$/i.exec(line.slice(0, s));
  if (pre) return { text: line.slice(0, s - pre[0].length) + line.slice(s), col: col - pre[0].length };
  return { text: `${line.slice(0, s)}NOT ${line.slice(s)}`, col: col + 4 };
}

/** The rung's Studio text (no operand rewrite), for the hover. Undefined when it has errors. */
export function rungStudioText(rung: readonly string[]): string | undefined {
  const diags: Diagnostic[] = [];
  const r = parseLadder(rung.map((raw, i) => ({ line: i + 1, raw })), diags);
  if (diags.some((d) => d.severity === "error") || r.length !== 1) return undefined;
  const g = r[0]!;
  if (g.neutral) return g.neutral.text;
  return g.body ? `${nodeText(g.body, (t) => t)};` : undefined;
}

/** The rung rewritten in bars (`a OR b` → a branch; Tidy for one rung). */
export function rungInBars(rung: readonly string[]): string[] | undefined {
  const text = rungStudioText(rung);
  if (!text) return undefined;
  const body = parseNeutral(text);
  if (!body) return undefined;
  const indent = /^\s*/.exec(rung[0]!)![0];
  return formatRung(body, rungComment(rung[0]!), { isRoutine: () => true }).map((l) => indent + l);
}

/** The rung with its conditions rewritten as logic (`a OR b` instead of a branch): the inverse of rungInBars. */
export function rungInLogic(rung: readonly string[]): string[] | undefined {
  const text = rungStudioText(rung);
  if (!text) return undefined;
  const body = parseNeutral(text);
  if (!body) return undefined;
  const indent = /^\s*/.exec(rung[0]!)![0];
  return formatRungLogic(body, rungComment(rung[0]!), { isRoutine: () => true }).map((l) => indent + l);
}

/** The `"…"` comment at the end of a rung line, unescaped (`\"` → `"`): formatRung escapes it again. */
function rungComment(line: string): string | undefined {
  return /"((?:[^"\\]|\\.)*)"\s*$/.exec(line)?.[1]?.replace(/\\(.)/g, "$1");
}

/** Lines of Studio neutral text (`XIC(a)OTE(b);`), one rung each: as rungs in bars. */
export function studioPaste(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length || !lines.every((l) => /^(\[|[A-Z]{2,}\()/.test(l) && l.endsWith(";"))) return undefined;
  const out: string[] = [];
  for (const l of lines) {
    const body = parseNeutral(l);
    if (!body) return undefined;
    out.push(...formatRung(body, undefined, { isRoutine: () => true }));
  }
  return out;
}

/** Bars of the run at (line, col): the same column on the rung's lines next to each other. */
export function barRun(lines: readonly string[], line: number, col: number, from: number, to: number): number[] {
  if (code(lines[line]!)[col] !== "|") return [];
  let a = line;
  while (a > from && code(lines[a - 1]!)[col] === "|") a--;
  let b = line;
  while (b < to && code(lines[b + 1]!)[col] === "|") b++;
  return Array.from({ length: b - a + 1 }, (_, k) => a + k);
}

/** Guides: (line, col) between the rows of a branch where a nested row has no bar of its own. */
export function guides(lines: readonly string[], from: number, to: number): Array<{ line: number; col: number }> {
  const c = lines.slice(from, to + 1).map(code);
  const out: Array<{ line: number; col: number }> = [];
  const width = Math.max(0, ...c.map((l) => l.length));
  for (let col = 0; col < width; col++) {
    const rows = c.map((l, i) => (l[col] === "|" ? i : -1)).filter((i) => i >= 0);
    for (let k = 0; k + 1 < rows.length; k++) {
      for (let i = rows[k]! + 1; i < rows[k + 1]!; i++) {
        // a gap in the column: a nested row (space there, content further right)
        if (c[i]![col] === " " && c[i]!.slice(col).trim().startsWith("|")) out.push({ line: from + i, col });
      }
    }
  }
  return out;
}
