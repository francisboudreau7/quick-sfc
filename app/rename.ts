/**
 * Rename everywhere (F2) without the DOM: what the name at the cursor is, every place it is
 * written, and the file with another name in its place. Steps, named transitions, routines and
 * tags share one namespace (SPEC §3.4), so a name means one thing in the program; an Add-On
 * Instruction's block has its own names and is left alone, as are types, members, strings and
 * comments. The result is compiled before it is accepted. Unit-tested in test/app.
 */
import type { CompileResult } from "../src/compile.js";
import { compile } from "../src/compile.js";
import { IO_ADDRESS_RE, key, operandName, pinnedOperand, sfcCharts, walk, type Name, type SourceText } from "../src/model/ast.js";
import type { Span } from "../src/model/diagnostics.js";
import { checkName } from "../src/parse/names.js";
import { scan, type Tok } from "../src/tags/lexer.js";
import { alignRung, ladderMask, rungAt, rungStudioText } from "./ladder-edit.js";
import { plural } from "./format.js";
import { routineAtLine } from "./routines.js";

export type SymbolKind = "tag" | "step" | "transition" | "routine";

export interface RenameTarget {
  kind: SymbolKind;
  /** As written where it is defined. */
  name: string;
  /** Every place it is written, in file order. */
  at: Place[];
  /** What the user should know: Studio's side of it. */
  notes: string[];
}

/** 1-based line and column of a name. */
export interface Place {
  line: number;
  col: number;
}

/** What `name` names in the program, or why it can't be renamed. */
export function renameTarget(result: CompileResult, source: string, name: string): RenameTarget | { problem: string } {
  if (result.diagnostics.some((d) => d.severity === "error")) return { problem: "Fix the errors in the Problems panel first: a rename has to read the whole file" };
  const k = key(name);
  const p = result.program;
  const notes: string[] = [];
  let kind: SymbolKind | undefined;
  let written = name;
  for (const c of sfcCharts(p)) {
    for (const el of walk(c.body)) {
      if (el.kind !== "step" && el.kind !== "transition") continue;
      if (key(el.name.text) !== k || (el.kind === "transition" && el.auto)) continue;
      kind = el.kind;
      written = el.name.text;
      const n = pinnedOperand(el.kind, written);
      if (n !== undefined) notes.push(`\`${written}\` also fixes its number in Studio (${el.kind === "step" ? "Step" : "Tran"}_${String(n).padStart(3, "0")}): another name may get another number`);
    }
  }
  const routine = p.routines.findIndex((r) => key((r.kind === "sfc" ? r.name?.text : r.name.text) ?? "") === k);
  const outside = p.uses?.find((u) => key(u.name.text) === k);
  if (!kind && routine >= 0) {
    kind = "routine";
    const r = p.routines[routine]!;
    written = r.kind === "sfc" ? r.name!.text : r.name.text;
    if (routine === 0 && !p.header) notes.push("it names the program in Studio too: add a `program` line to keep the program's name");
  } else if (!kind && outside) {
    kind = "routine";
    written = outside.name.text;
    notes.push("this routine isn't in the file (`uses`): rename it in Studio too");
  }
  const tag = kind ? undefined : result.tags.find((t) => key(t.name) === k);
  if (tag) {
    if (operandName(tag.name)) return { problem: `\`${tag.name}\` belongs to a routine outside this file: Studio gives it its name` };
    kind = "tag";
    written = tag.name;
  }
  if (!kind) return { problem: notRenamed(result, name) };
  const at = places(result, source, k);
  if (at.length === 0) return { problem: `\`${written}\` is made by \`rising\` for its one-shot: rename the tag after \`rising\`` };
  return { kind, name: written, at, notes };
}

function notRenamed(result: CompileResult, name: string): string {
  const k = key(name);
  const p = result.program;
  if (p.aois?.some((a) => key(a.name.text) === k)) return `\`${name}\` is an Add-On Instruction: only tags, steps, transitions and routines can be renamed`;
  if (p.types?.some((t) => key(t.name.text) === k)) return `\`${name}\` is a type: only tags, steps, transitions and routines can be renamed`;
  return `\`${name}\` isn't a tag, a step, a named transition or a routine`;
}

/** Why the name at (line, col) can't be renamed from there, or its target. The cursor may be just after the name. */
export function renameAt(result: CompileResult, source: string, line: number, col: number): RenameTarget | { problem: string } {
  const text = lineList(source)[line - 1] ?? "";
  let a = Math.min(col - 1, text.length);
  while (a > 0 && /\w/.test(text[a - 1]!)) a--;
  const word = /^[A-Za-z_]\w*/.exec(text.slice(a))?.[0];
  if (!word) return { problem: "Put the cursor on the name of a tag, a step, a transition or a routine" };
  const t = renameTarget(result, source, word);
  if ("problem" in t) return t;
  if (!t.at.some((p) => p.line === line && p.col === a + 1)) {
    return { problem: `Here \`${word}\` isn't the ${t.kind} \`${t.name}\`: a member, a comment, or a name of an Add-On Instruction or a type isn't renamed` };
  }
  return t;
}

const lineList = (source: string): string[] => source.split(/\r?\n/);

/** Every place the program writes the name `k` (a key). */
function places(result: CompileResult, source: string, k: string): Place[] {
  const p = result.program;
  const lines = lineList(source);
  const out = new Map<string, Place>();
  const add = (line: number, col: number): void => {
    // what the tree says is there must be there: a name made by the compiler (`x_ons`) is not
    if (key(lines[line - 1]?.slice(col - 1, col - 1 + k.length) ?? "") === k) out.set(`${line}:${col}`, { line, col });
  };
  const name = (n: Name | undefined): void => {
    if (n && key(n.text) === k) add(n.span.line, n.span.col);
  };

  if (p.uses) for (const u of p.uses) name(u.name);
  for (const n of p.controllerElements ?? []) name(n);
  for (const d of p.tagDecls) {
    name(d.name);
    if (d.type !== "MESSAGE") continue;
    // a message's setup names its tags in strings: DestinationTag = 'buf[0]'
    for (const v of d.values ?? []) {
      if (!/^(destinationtag|localelement|sourceelement)$/i.test(v.path) || typeof v.value !== "string") continue;
      if (key(/^[A-Za-z_]\w*/.exec(v.value)?.[0] ?? "") !== k) continue;
      const i = lines[v.span.line - 1]!.indexOf(v.value, v.span.col - 1);
      if (i >= 0) add(v.span.line, i + 1);
    }
  }
  for (const e of p.io ?? []) {
    name(e.name);
    const base = IO_ADDRESS_RE.test(e.address.text) ? undefined : /^\w+/.exec(e.address.text)?.[0];
    if (base && key(base) === k) add(e.address.span.line, e.address.span.col);
  }
  for (const r of p.routines) {
    name(r.name);
    if (r.kind !== "sfc") {
      for (const t of codeNames(r.body, k, r.kind === "ladder")) add(t.line, t.col);
      continue;
    }
    for (const el of walk(r.chart.body)) {
      if (el.kind === "step") {
        name(el.name);
        for (const a of el.actions) for (const t of codeNames(a.lines, k, false)) add(t.line, t.col);
      } else if (el.kind === "transition") {
        if (!el.auto) name(el.name);
        name(el.jump);
        for (const t of codeNames([el.condition], k, false)) add(t.line, t.col);
      }
    }
  }
  for (const t of p.tests ?? []) {
    for (const c of t.commands) {
      const code = c.k === "expect" ? [c.cond] : c.k === "wait" ? [] : c.k === "set" && c.value ? [c.target, c.value] : [c.target];
      for (const s of code) for (const x of codeNames([s], k, false)) add(x.line, x.col);
    }
  }
  return [...out.values()].sort((a, b) => a.line - b.line || a.col - b.col);
}

const glued = (a: Tok | undefined, b: Tok | undefined): boolean => !!a && !!b && a.line === b.line && a.end === b.col;

/** The tokens of a piece of code that are the name `k`: not a member, an instruction or a keyword of the line (an I/O address in the code is an error, E413). */
function codeNames(code: readonly SourceText[], k: string, ladder: boolean): Tok[] {
  const { toks } = scan(code.map((l) => ({ text: l.text, line: l.span.line, col: l.span.col })));
  return toks.filter((t, i) => {
    if (t.k !== "id" || key(t.t) !== k) return false;
    const prev = toks[i - 1];
    const next = toks[i + 1];
    const nextIsName = next?.line === t.line && (next.k === "id" || (next.k === "kw" && next.u === "NOT"));
    if (prev?.t === "." || (prev?.k === "num" && glued(prev, t))) return false; // a member; the unit of `5s`
    // `ABS(x)`; in a rung a contact may be followed by a coil: `start ( motor )`
    if (next?.t === "(" && (!ladder || glued(t, next))) return false;
    // the words of a line: `on a, b`, `call x`, `after 5s`, `rung a`, `rising a`
    if (/^(on|set|reset|call|rung|rising)$/.test(k) && nextIsName) return false;
    if (k === "after" && next?.k === "num") return false;
    if (ladder) {
      // `[TON t 2s]`: the instruction's name; `[x := 1]`, `[x.y := 1]`, `t[i]`: a tag
      if (prev?.t === "[" && !glued(toks[i - 2], prev) && !/^(:=|\.|\[)$/.test(next?.t ?? "")) return false;
      // `(L x)`, `(U x)`: the coil's letter
      if (/^[lu]$/.test(k) && prev?.t === "(" && nextIsName) return false;
    }
    return !objectName(toks, i);
  });
}

/** The class, the instance and the attribute of a GSV / SSV are the controller's names, not tags. */
function objectName(toks: readonly Tok[], i: number): boolean {
  let depth = 0;
  let commas = 0;
  let spaces = 0;
  for (let j = i - 1; j >= 0; j--) {
    const t = toks[j]!;
    if (t.t === ")" || t.t === "]") depth++;
    else if (t.t === "(" || t.t === "[") {
      if (depth-- > 0) continue;
      const fn = t.t === "(" ? toks[j - 1] : toks[j + 1];
      if (!fn || !/^[GS]SV$/.test(fn.u)) return false;
      return (commas || spaces - (t.t === "[" ? 1 : 0)) < 3;
    } else if (depth === 0 && t.t === ",") commas++;
    else if (depth === 0 && t.t === ";") return false;
    else if (depth === 0) spaces++;
  }
  return false;
}

/** Why `to` can't be the new name, or undefined. */
export function newNameProblem(result: CompileResult, target: RenameTarget, to: string): string | undefined {
  if (!to) return "Type the new name";
  if (to === target.name) return "That is its name already";
  // a tag or a routine may be a qSFC keyword (`sfc SFC`), a step or a transition not (SPEC §3.4)
  const bad = checkName(to, { line: 1, col: 1 }, { reserved: true, keywordName: target.kind === "tag" || target.kind === "routine" })[0];
  if (bad) return bad.message;
  const k = key(to);
  if (k === key(target.name)) return undefined; // another capitalization
  const p = result.program;
  for (const c of sfcCharts(p)) {
    for (const el of walk(c.body)) {
      if ((el.kind === "step" || (el.kind === "transition" && !el.auto)) && key(el.name.text) === k) return taken(to, el.kind, el.name.span);
    }
  }
  for (const r of p.routines) if (r.name && key(r.name.text) === k) return taken(to, "routine", r.name.span);
  for (const u of p.uses ?? []) if (key(u.name.text) === k) return taken(to, "routine", u.name.span);
  const tag = result.tags.find((t) => key(t.name) === k);
  if (tag) return taken(to, "tag", tag.declaredAt?.span ?? tag.uses[0]);
  return undefined;
}

const taken = (name: string, what: string, at: Span | undefined): string => `\`${name}\` is already a ${what}${at ? ` (line ${at.line})` : ""}`;

/**
 * The file with `target` named `to`, as one text of the same lines (a rung's branches stay lined
 * up), or why it can't be: the new text is compiled, and must be the same program.
 */
export function rename(result: CompileResult, source: string, target: RenameTarget, to: string, fileName?: string): { lines: string[] } | { problem: string } {
  const problem = newNameProblem(result, target, to);
  if (problem) return { problem };
  const lines = lineList(source);
  const mask = ladderMask(lines);
  const at = target.at.map((p) => ({ row: p.line - 1, col: p.col - 1 }));
  const delta = to.length - target.name.length;
  const rungs = new Map<number, { from: number; to: number }>();
  const declared = declarationLines(result);
  for (const o of at) {
    const r = rungAt(lines, o.row, mask);
    if (r && r.to > r.from) {
      if (!rungs.has(r.from)) rungs.set(r.from, r);
      continue;
    }
    replaceAt(lines, at, o, target.name.length, to);
    // `io` and `tag` lines written in columns keep them
    if (declared.has(o.row)) keepColumn(lines, at, o.row, o.col + to.length, delta);
  }
  for (const r of rungs.values()) {
    const old = lines.slice(r.from, r.to + 1);
    for (const o of at) {
      if (o.row < r.from || o.row > r.to) continue;
      replaceAt(lines, at, o, target.name.length, to);
      shiftBars(lines, at, r, o.row, o.col + to.length, delta);
    }
    // the closing bars of the longer rows; never what the rung means
    const rows = lines.slice(r.from, r.to + 1);
    const fixed = alignRung(rows);
    const before = rungStudioText(rows);
    const after = rungStudioText(fixed);
    const good = after !== undefined && (before === undefined || before === after);
    lines.splice(r.from, old.length, ...(good ? fixed : rows));
  }
  const why = different(result, compile(lines.join("\n"), fileName === undefined ? {} : { fileName }), target, to);
  return why ? { problem: why } : { lines };
}

type At = { row: number; col: number };

function replaceAt(lines: string[], all: At[], o: At, len: number, to: string): void {
  const l = lines[o.row]!;
  lines[o.row] = l.slice(0, o.col) + to + l.slice(o.col + len);
  for (const x of all) if (x.row === o.row && x.col > o.col) x.col += to.length - len;
}

/** Inserts (or removes) `n` spaces at (row, col) and moves the names after it. */
function space(lines: string[], all: At[], row: number, col: number, n: number): void {
  const l = lines[row]!;
  lines[row] = n >= 0 ? l.slice(0, col) + " ".repeat(n) + l.slice(col) : l.slice(0, col + n) + l.slice(col);
  for (const x of all) if (x.row === row && x.col >= col) x.col += n;
}

/** After a name ending at `end` grew by `delta`: what follows it after two spaces or more goes back to its column. */
function keepColumn(lines: string[], all: At[], row: number, end: number, delta: number): void {
  const gap = /^ */.exec(lines[row]!.slice(end))![0].length;
  if (gap < 2 || end + gap === lines[row]!.length) return;
  const n = Math.max(1 - gap, -delta);
  if (n) space(lines, all, row, end + gap, n);
}

/**
 * After a name of `row` grew by `delta`: the bars to its right moved, so those of the other rows
 * on the same columns follow, and with them the rows they are on.
 */
function shiftBars(lines: string[], all: At[], rung: { from: number; to: number }, row: number, end: number, delta: number): void {
  if (!delta) return;
  const bar = lines[row]!.indexOf("|", end);
  if (bar < 0) return;
  // the rung as its columns were
  const grid = lines.slice(rung.from, rung.to + 1);
  grid[row - rung.from] = `${lines[row]!.slice(0, end - Math.max(0, delta))}${" ".repeat(Math.max(0, -delta))}${lines[row]!.slice(end)}`;
  const moved = new Map<number, number>([[row - rung.from, bar - delta]]);
  const width = Math.max(...grid.map((l) => l.length));
  for (let c = bar - delta; c < width; c++) {
    for (let r = 0; r < grid.length; r++) {
      if (grid[r]![c] !== "|") continue;
      let to = r;
      while (grid[to + 1]?.[c] === "|") to++;
      const run = Array.from({ length: to - r + 1 }, (_, i) => r + i);
      if (run.some((x) => moved.has(x))) for (const x of run) if (!moved.has(x)) moved.set(x, c);
      r = to;
    }
  }
  const others = [...moved].filter(([r]) => r !== row - rung.from);
  if (!others.length) return;
  // a shorter name: only as far as the other rows' own parts leave room
  const room = Math.min(...others.map(([r, c]) => / *$/.exec(grid[r]!.slice(0, c))![0].length));
  const n = delta > 0 ? delta : -Math.min(-delta, Math.max(0, room - 1));
  if (n !== delta) space(lines, all, row, bar, n - delta);
  if (n) for (const [r, c] of others) space(lines, all, rung.from + r, c, n);
}

/** 0-based lines of the `tag` and `io` declarations. */
function declarationLines(result: CompileResult): Set<number> {
  const p = result.program;
  return new Set([...p.tagDecls.map((d) => d.name.span.line - 1), ...(p.io ?? []).map((e) => e.name.span.line - 1)]);
}

/** Why the renamed file isn't the same program, or undefined: no error, and the same tags, used the same way. */
function different(was: CompileResult, now: CompileResult, target: RenameTarget, to: string): string | undefined {
  const err = now.diagnostics.find((d) => d.severity === "error");
  if (err) return `With \`${to}\`, line ${err.span.line} has an error: ${err.message}`;
  const shape = (r: CompileResult): string =>
    [...r.tags.map((t) => `${t.type} ${t.udt ?? ""} ${t.dims ?? ""} ${t.uses.length} ${t.writes?.length ?? 0} ${t.address !== undefined}`), ...r.calls.map((c) => c.via), ...r.routines.map((x) => `${x.kind} ${x.calls.length}`), ...(r.program.tests ?? []).map((t) => `test ${t.commands.length} ${t.broken ?? ""}`)].sort().join("\n");
  const left = key(target.name) !== key(to) && now.tags.some((t) => key(t.name) === key(target.name));
  if (left || shape(was) !== shape(now)) return `\`${to}\` would change the program, not only a name: choose another one`;
  return undefined;
}

/** `7 places in main, fill_seq`. */
export function placesText(target: RenameTarget, routines: ReadonlyArray<{ name: string; lines: { from: number; to: number } }>, tests: ReadonlyArray<{ span: Span; to: number }> = []): string {
  const inTest = (line: number): boolean => tests.some((t) => line >= t.span.line && line <= t.to);
  const names = new Set(target.at.map((p) => (inTest(p.line) ? "the tests" : routines[routineAtLine(routines, p.line)]?.name)).filter((n) => n !== undefined));
  const n = plural(target.at.length, "place");
  return routines.length + (tests.length ? 1 : 0) > 1 && names.size ? `${n} in ${[...names].slice(0, 4).join(", ")}${names.size > 4 ? ` and ${names.size - 4} more` : ""}` : n;
}
