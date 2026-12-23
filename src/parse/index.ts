/**
 * Line-based parser for qSFC v2 (SPEC §3, §4, §5 syntax, §10).
 * Never throws: always returns a best-effort Chart plus diagnostics (E1xx and the
 * line-level E2xx codes: E204 E205 E206 E209 E210 E219).
 */
import { ATOMIC_TYPES, INTEGER, integerValue, readStringLiteral, STRING_MAX, TAG_TYPES, USER_TYPES } from "../model/types.js";
import { fbdType, programTypes, resolvePath, typeTable, usedTypes, type Shape } from "../model/structs.js";
import type {
  ActionLine,
  ActionNode,
  AfterTerm,
  BranchNode,
  Chart,
  IoEntry,
  ModuleDecl,
  Name,
  ProgramNode,
  Qualifier,
  Sequence,
  SourceText,
  StepNode,
  StRoutineNode,
  Sugar,
  TagDecl,
  TestNode,
  UsesEntry,
  TagType,
  TypeDecl,
  TypeMember,
  AoiDecl,
  AoiParam,
  TransitionNode,
} from "../model/ast.js";
import { IO_ADDRESS_RE, key, TAG_PATH_RE } from "../model/ast.js";
import { error, sortDiagnostics, warning, type Diagnostic, type Span } from "../model/diagnostics.js";
import { checkName, NAME_RE } from "./names.js";
import { parseLadder, type RawLine } from "../ladder/parse.js";
import type { LadderRoutineNode } from "../ladder/model.js";
import { checkCdata, contentEnd, isWs, mask, parseDuration, readString, skipWs } from "./text.js";

export { checkName, closest, editDistance, isKeyword, NAME_RE } from "./names.js";

export interface ParseResult {
  /** The whole file (SPEC §4.5). */
  program: ProgramNode;
  /**
   * The first SFC routine (an empty chart when there is none). Its `tagDecls` hold every
   * `tag` line of the file. Shortcut for one-routine files.
   */
  chart: Chart;
  diagnostics: Diagnostic[];
}

export function parse(source: string): ParseResult {
  const p = new Parser(source);
  try {
    p.run();
  } catch (e) {
    // Defensive: the parser must never throw (live coding). Report and return what we have.
    p.diags.push(error("E000", { line: 1, col: 1 }, `internal parser error: ${String(e)}`));
  }
  const first = p.program.routines.find((r) => r.kind === "sfc");
  const chart: Chart = first?.kind === "sfc" ? first.chart : { tagDecls: p.program.tagDecls, body: [] };
  return { program: p.program, chart, diagnostics: sortDiagnostics(p.diags) };
}

const QUALIFIERS = new Set(["n", "s", "r", "l", "d", "p", "p0", "p1", "sd", "ds", "sl"]);
/** Supported today (SPEC §4.3); the others give E110. */
const SUPPORTED: ReadonlySet<string> = new Set(["N", "S", "R", "L", "D", "P"]);
/** Qualifiers that need a duration (E111). */
const TIMED: ReadonlySet<string> = new Set(["L", "D"]);
/** A qualifier line: only the qualifier, optionally a duration, optionally a comment (SPEC §4.3). */
const QUALIFIER_LINE_RE = /^([A-Za-z]\w*)(?:[ \t]+(\d\S*))?[ \t]*(?:\/\/.*)?$/;
/** A sugar line: keyword, names separated by commas, optional `;`, optional comment (SPEC §4.3). */
const SUGAR_RE = /^(on|set|reset)[ \t]+([A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*)[ \t]*;?[ \t]*(\/\/.*)?$/i;

/** A qualifier line, read when it is buffered. */
interface QualifierLine {
  qualifier: Qualifier;
  timeMs?: number;
  span: Span;
  /** P0, P1, SL, SD, DS (E110): its lines are kept as an N action, and no E112. */
  unsupported?: boolean;
}

/** The sugar of an action line (SPEC §4.3), or undefined when the line is ordinary ST. */
export function readSugar(line: SourceText): Sugar | undefined {
  const m = SUGAR_RE.exec(line.text);
  if (!m) return undefined;
  const verb = m[1]!.toLowerCase() as Sugar["verb"];
  const listStart = line.text.indexOf(m[2]!, m[1]!.length);
  const names = [...m[2]!.matchAll(/[A-Za-z_]\w*/g)].map((w) => {
    const col = line.span.col + listStart + w.index!;
    return { text: w[0], span: { line: line.span.line, col, endLine: line.span.line, endCol: col + w[0].length } };
  });
  const sugar: Sugar = { verb, names };
  if (m[3]) sugar.comment = m[3].trimEnd();
  return sugar;
}
/** `-- go: cond` names the transition; `-- Local:1:I.Data.0` / `-- Rack1:I.Data.0` is an I/O address (E413), not a name. */
const TRANSITION_NAME_RE = /^\s*([A-Za-z_]\w*)\s*:(?!=)(?!(?:\d+:)?[IOC][.[])/;
export { IO_ADDRESS_RE } from "../model/ast.js";
/** `after <duration>` in a condition (SPEC §4.4): `after` not after a dot or a name character. */
const AFTER_RE = /(?<![\w.])after[ \t]+(\d\w*)/gi;
/** First words that end an `io` block that is missing its `end` (E206). */
const IO_BREAKERS: ReadonlySet<string> = new Set([
  "program", "sfc", "st", "tag", "init", "step", "select", "parallel", "course", "author", "io", "uses", "controller", "module",
]);

/** Lines that end a `test` block without its `end` (W900). */
const TEST_BREAKERS: ReadonlySet<string> = new Set(["program", "sfc", "st", "ladder", "tag", "aoi", "type", "io", "controller", "uses", "module"]);

interface BufferedLine {
  line: number;
  raw: string;
  kind: "st" | "blank" | "comment" | "qualifier";
  qualifier?: QualifierLine;
}

interface Frame {
  node: BranchNode;
  leg: Sequence;
}

function lineSpan(line: number, start: number, end: number): Span {
  return { line, col: start + 1, endLine: line, endCol: end + 1 };
}

/** qSFC version 1 forms (SPEC §11). */
function looksLikeV1(t: string): boolean {
  if (/^(SI|S|T)@/i.test(t)) return true;
  const trimmed = t.trim();
  if (trimmed === "/\\" || trimmed === "\\/" || trimmed === "//\\\\" || trimmed === "\\\\//") return true;
  const { masked } = mask(t);
  return /@[A-Za-z_]\w*\s*\(/.test(masked) || /(->|>>)\s*@/.test(masked);
}

/**
 * Dedent a block of lines (SPEC §4.3): drop blank lines at the start and blank or comment
 * lines at the end, remove the common leading whitespace. Blank lines get text "".
 */
function dedent(buf: BufferedLine[], headerIndent = -1): SourceText[] {
  const first = buf.findIndex((b) => b.kind !== "blank");
  let last = -1;
  for (let k = buf.length - 1; k >= 0; k--) {
    // the code, and the comments after it indented under the routine's header (a comment at the
    // header's level belongs to what follows)
    const b = buf[k]!;
    if (b.kind === "st" || (b.kind === "comment" && headerIndent >= 0 && /^[ \t]*/.exec(b.raw)![0].length > headerIndent)) {
      last = k;
      break;
    }
  }
  if (first < 0 || last < 0) return [];
  const kept = buf.slice(first, last + 1);
  let prefix: string | undefined;
  for (const b of kept) {
    if (b.kind === "blank") continue;
    const ws = /^[ \t]*/.exec(b.raw)![0];
    if (prefix === undefined) prefix = ws;
    else {
      let k = 0;
      while (k < prefix.length && k < ws.length && prefix[k] === ws[k]) k++;
      prefix = prefix.slice(0, k);
    }
  }
  const cut = (prefix ?? "").length;
  return kept.map((b) => {
    if (b.kind === "blank") return { text: "", span: { line: b.line, col: 1 } };
    const text = b.raw.slice(cut).trimEnd();
    return { text, span: { line: b.line, col: cut + 1, endLine: b.line, endCol: cut + 1 + text.length } };
  });
}

class Parser {
  readonly diags: Diagnostic[] = [];
  readonly program: ProgramNode = { routines: [], tagDecls: [] };
  /** Current SFC routine (null before the first one, or while in an ST routine). */
  private sfc: Chart | null = null;
  /** Current ST routine. */
  private st: StRoutineNode | null = null;
  private stBuffer: BufferedLine[] = [];
  /** Current ladder routine (SPEC §4.6) and its lines. */
  private ladder: LadderRoutineNode | null = null;
  private ladderBuffer: RawLine[] = [];
  private readonly lines: string[];
  private stack: Frame[] = [];

  /** Step whose action lines are being collected. */
  private owner: StepNode | null = null;
  private buffer: BufferedLine[] = [];
  /** What came last, for the E209 message. */
  private after = "it comes before the first step";
  private orphanReported = false;
  /** The array or structure whose value lines may follow (Phase 6a-3, 6a-4). */
  private valuesFor: TagDecl | undefined;
  /** The `type` block being read (Phase 6a-4). */
  private typeBlock: TypeDecl | null = null;
  /** The `aoi` block being read (Phase 6b), and where its routines start in the program's list. */
  private aoiBlock: { decl: AoiDecl; firstRoutine: number } | null = null;
  /** Structure names used as types, checked once the file is read. */
  private structureRefs: Array<{ name: string; span: Span; target: { type?: TagType; udt?: string } }> = [];
  /** Value lines of structures, checked once the file is read. */
  private pendingValues: Array<{ decl: TagDecl; path: string; text: string; pathSpan: Span; span: Span }> = [];
  /** An AOI parameter's default whose type is a name (a string type): checked once the types are read. */
  private pendingParamValues: Array<{ param: AoiParam; text: string; span: Span }> = [];

  private readonly unnamed: TransitionNode[] = [];
  private readonly used = new Set<string>();
  /** The open `io` block (SPEC §7.6), if any. */
  private ioBlock: { span: Span; scope?: "controller" } | null = null;
  /** The open `test` block (SPEC §7.8), if any. */
  private testBlock: TestNode | null = null;
  /** The open `controller` block (SPEC §7.7), if any. */
  private ctrlBlock: { span: Span } | null = null;

  constructor(source: string) {
    this.lines = source.split(/\r?\n/);
  }

  /** The SFC chart new elements go into; starts a header-less SFC routine when needed. */
  private get chart(): Chart {
    if (!this.sfc) {
      this.closeRoutine();
      const chart: Chart = { tagDecls: this.program.tagDecls, body: [] };
      this.program.routines.push({ kind: "sfc", chart });
      this.sfc = chart;
    }
    return this.sfc;
  }

  private get current(): Sequence {
    const top = this.stack[this.stack.length - 1];
    return top ? top.leg : this.chart.body;
  }

  run(): void {
    this.lines.forEach((rawLine, i) => {
      const raw = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      this.line(i + 1, raw);
    });
    this.closeRoutine();
    this.closeIo();
    this.closeController();
    this.closeType();
    this.closeAoi(true);
    this.closeTest(this.lines.length);
    this.checkStructures();
    this.assignAutoNames();
  }

  // ---- simulation tests (SPEC §7.8) ------------------------------------------------------

  /** `test "name"`: the lines up to `end` are its commands. A problem in a test is a warning: it stops neither the diagram nor the export. */
  private testStart(n: number, raw: string, indent: number): void {
    this.closeRoutine();
    this.after = "it follows a `test` block: start a routine with `sfc name` before it";
    const end = contentEnd(raw);
    const s = readString(raw, skipWs(raw, indent + 4, end), end);
    this.testBlock = { name: s.value, span: lineSpan(n, indent, end), to: n, commands: [] };
    (this.program.tests ??= []).push(this.testBlock);
    if (!s.closed) this.badTest(this.testBlock.span, "the test's name is not closed: add `\"`");
    else if (skipWs(raw, s.next, end) < end) this.badTest(lineSpan(n, skipWs(raw, s.next, end), end), "unexpected text after the test's name");
  }

  private closeTest(line: number): void {
    const b = this.testBlock;
    if (!b) return;
    this.badTest(b.span, `\`test "${b.name}"\` is never closed: add \`end\``);
    b.to = line;
    this.testBlock = null;
  }

  private badTest(span: Span, message: string, hint?: string): void {
    this.diags.push(warning("W900", span, message, hint));
    this.testBlock!.broken ??= span.line;
  }

  /** A line of a `test` block; false when it starts something else (the block misses its `end`). */
  private testLine(n: number, raw: string, indent: number, t: string, word: string | undefined, headerShape: boolean): boolean {
    const test = this.testBlock!;
    if (t.trim() === "" || t.startsWith("//")) return true;
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    if (word === "end") {
      test.to = n;
      if (skipWs(raw, indent + 3, end) < end) this.badTest(span, "unexpected text after `end`");
      this.testBlock = null;
      return true;
    }
    if (word !== undefined && ((TEST_BREAKERS.has(word) && headerShape) || (word === "test" && /^\s*"/.test(t.slice(4))))) {
      this.closeTest(n - 1);
      return false;
    }
    let from = skipWs(raw, indent + (word?.length ?? 0), end);
    let to = end;
    while (to > from && isWs(raw[to - 1])) to--;
    // the `;` of ST, out of habit
    if (raw[to - 1] === ";") to--;
    const text = raw.slice(from, to);
    const piece = (a: number, b: number): SourceText => {
      while (a < b && isWs(raw[a])) a++;
      while (b > a && isWs(raw[b - 1])) b--;
      return { text: raw.slice(a, b), span: lineSpan(n, a, b) };
    };
    const duration = (tok: string, at: number): number | undefined => {
      const diags: Diagnostic[] = [];
      const ms = parseDuration(tok, lineSpan(n, at, at + tok.length), diags);
      if (diags[0]) this.badTest(diags[0].span, diags[0].message);
      return diags[0] ? undefined : ms;
    };
    switch (word) {
      case "set":
      case "pulse": {
        const m = /^([A-Za-z_][\w.]*(?:\[[^\]]*\][\w.]*)*)\s*(.*)$/.exec(text);
        if (!m) break;
        const target = piece(from, from + m[1]!.length);
        if (!m[2]) {
          test.commands.push({ k: word, target, span });
          return true;
        }
        const op = /^:?=/.exec(m[2])?.[0];
        if (word === "pulse" || !op) {
          this.badTest(span, m[2].startsWith(",") ? `one tag per \`${word}\` line` : `unexpected text \`${m[2]}\` after \`${word} ${m[1]}\``,
            word === "pulse" ? "`pulse start_btn` sets it to 1 for one scan" : "`set level = 80`, or `set start_btn` for 1; lines that follow each other act together");
          return true;
        }
        from = to - m[2].length + op.length;
        const value = piece(from, to);
        if (!value.text) break;
        test.commands.push({ k: "set", target, value, span });
        return true;
      }
      case "wait": {
        if (!text) break;
        const ms = duration(text, from);
        if (ms !== undefined) test.commands.push({ k: "wait", ms, span });
        return true;
      }
      case "expect": {
        const w = /^(.*\s)?within(?:\s+(\S+))?$/i.exec(text);
        const cond = piece(from, w ? from + (w[1]?.length ?? 0) : to);
        if (!cond.text) break;
        if (!w) {
          test.commands.push({ k: "expect", cond, span });
          return true;
        }
        if (!w[2]) {
          this.badTest(span, "`within` needs a duration: `expect fill within 1s`");
          return true;
        }
        const ms = duration(w[2], to - w[2].length);
        if (ms !== undefined) test.commands.push({ k: "expect", cond, within: ms, span });
        return true;
      }
    }
    this.badTest(span, "a line of a test is `set x = 80`, `pulse x`, `wait 5s` or `expect condition [within 5s]`",
      "e.g. `pulse start_btn`, then `expect fill within 1s`; close the test with `end`");
    return true;
  }

  // ---- Add-On Instructions (Phase 6b) -----------------------------------------------------

  /** `aoi GEMMA [rev 1.0] ["description"]`: starts an Add-On Instruction's block. */
  private aoiStart(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    const m = /^aoi\s+([A-Za-z_]\w*)(?:\s+rev\s+(\d+\.\d+))?\s*/i.exec(raw.slice(indent, end));
    if (!m) {
      this.diags.push(error("E101", span, 'an `aoi` line names the instruction: `aoi Name [rev 1.0] ["description"]`'));
      return;
    }
    const s = indent + raw.slice(indent).indexOf(m[1]!, 3);
    const name: Name = { text: m[1]!, span: lineSpan(n, s, s + m[1]!.length) };
    this.diags.push(...checkName(name.text, name.span));
    const decl: AoiDecl = { name, revision: m[2] ?? "1.0", params: [], routines: [], span };
    let i = indent + m[0].length;
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      decl.description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the \`aoi\` line of \`${name.text}\``);
    const all = [...(this.program.types ?? []).map((t) => t.name.text), ...(this.program.aois ?? []).map((a) => a.name.text)];
    if (all.some((x) => key(x) === key(name.text))) this.diags.push(error("E408", name.span, `the type \`${name.text}\` is declared twice`));
    (this.program.aois ??= []).push(decl);
    this.aoiBlock = { decl, firstRoutine: this.program.routines.length };
  }

  /** `in|out|inout|local name[, name] : TYPE [= value] ["description"]` inside an `aoi` block. */
  private aoiParamLine(n: number, raw: string, indent: number, word: string): void {
    const decl = this.aoiBlock!.decl;
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    let i = skipWs(raw, indent + word.length, end);
    const names: Name[] = [];
    for (;;) {
      const s = i;
      while (i < end && /\w/.test(raw[i]!)) i++;
      if (s === i) break;
      names.push({ text: raw.slice(s, i), span: lineSpan(n, s, i) });
      i = skipWs(raw, i, end);
      if (raw[i] !== ",") break;
      i = skipWs(raw, i + 1, end);
    }
    if (!names.length || raw[i] !== ":") {
      this.diags.push(error("E101", span, `a ${word === "local" ? "local tag" : "parameter"} of \`${decl.name.text}\`: \`${word} name[, name] : TYPE [= value] ["description"]\``));
      return;
    }
    const shape: { type?: TagType; udt?: string; dims?: number } = {};
    i = skipWs(raw, this.typeSpec(n, raw, skipWs(raw, i + 1, end), end, shape), end);
    if ((word === "in" || word === "out") && shape.type && (shape.dims !== undefined || !ATOMIC_TYPES.includes(shape.type))) {
      // Logix passes structures, STRINGs, TIMERs and arrays by reference only
      this.diags.push(error("E409", span, `an \`${word}\` parameter is a single number or BOOL (${ATOMIC_TYPES.join(", ")}); a structure, a STRING, a TIMER or an array is an \`inout\` parameter`));
      return;
    }
    if (word !== "inout" && (shape.type === "MESSAGE" || shape.type === "MODULE")) {
      // Logix passes a message and a module to an Add-On Instruction by reference only
      this.diags.push(error("E409", span, `a ${shape.type} is an \`inout\` parameter of an Add-On Instruction`));
      return;
    }
    // `required`: a call gives it (an `inout` parameter always is)
    let required = false;
    const rq = /^required\b/i.exec(raw.slice(i, end));
    if (rq) {
      if (word === "local") this.diags.push(error("E409", lineSpan(n, i, i + rq[0].length), "a local tag isn't given by a call: `required` is for an `in` or `out` parameter"));
      else required = true;
      i = skipWs(raw, i + rq[0].length, end);
    }
    // `alias Inp.9`: a bit, an element or a member of another parameter or local tag
    let alias: string | undefined;
    const am = /^alias\b\s*([A-Za-z_]\w*(?:\s*\.\s*\w+|\s*\[\s*\d+\s*\])*)?/i.exec(raw.slice(i, end));
    if (am) {
      const aspan = lineSpan(n, i, i + am[0].length);
      if (!am[1]) this.diags.push(error("E101", aspan, "`alias` names what the parameter stands for: `alias Inp.9`, `alias Values[2]`, `alias Name.LEN`"));
      else if (word !== "in" && word !== "out") this.diags.push(error("E409", aspan, `an alias is an \`in\` or \`out\` parameter, not \`${word}\``));
      else alias = am[1].replace(/\s+/g, "");
      i = skipWs(raw, i + am[0].length, end);
    }
    let value: number | string | undefined;
    let deferred: { text: string; span: Span } | undefined;
    if (raw[i] === "=" && alias !== undefined) {
      this.diags.push(error("E417", lineSpan(n, i, i + 1), "an alias holds no value of its own: its value is what it stands for"));
      while (i < end && raw[i] !== '"') i++;
    }
    if (raw[i] === "=") {
      i = skipWs(raw, i + 1, end);
      const vs = i;
      if (raw[i] === "'") i = Math.min(end, readStringLiteral(raw, i).end);
      else while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
      const vspan = lineSpan(n, vs, Math.max(i, vs + 1));
      // a string type's default (`local Dot : STR_4 = '.'`): checked once the types are read
      if (shape.type === "STRUCT" && shape.dims === undefined && raw[vs] === "'") deferred = { text: raw.slice(vs, i), span: vspan };
      else if (!shape.type || shape.type === "STRUCT" || shape.dims !== undefined) this.diags.push(error("E417", vspan, "a default value is for a BOOL, a number, a STRING or a TIMER's preset"));
      else value = this.typedValue(shape.type, raw.slice(vs, i), vspan);
      i = skipWs(raw, i, end);
    }
    let description: string | undefined;
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the ${word === "local" ? "local tag" : "parameter"} line`);
    for (const name of names) {
      this.diags.push(...checkName(name.text, name.span, { keywordName: true }));
      if (["enablein", "enableout"].includes(key(name.text))) {
        this.diags.push(error("E405", name.span, `\`${name.text}\` is written by Logix for every Add-On Instruction: it can't be declared`));
        continue;
      }
      if (decl.params.some((p) => key(p.name.text) === key(name.text))) {
        this.diags.push(error("E408", name.span, `\`${decl.name.text}\` has a parameter or local tag \`${name.text}\` already`));
        continue;
      }
      const p: AoiParam = { name, usage: word as AoiParam["usage"], span, ...shape };
      if (alias !== undefined) p.alias = alias;
      if (deferred) this.pendingParamValues.push({ param: p, ...deferred });
      if (required || word === "inout") p.required = true;
      if (shape.type === "STRUCT") this.structureRefs.push({ name: shape.udt!, span: name.span, target: p });
      if (description !== undefined) p.description = description;
      if (typeof value === "string") p.initialText = value;
      else if (value !== undefined) p.initial = value;
      decl.params.push(p);
    }
  }

  /** `end` of an `aoi` block: its routines are its logic, not the program's. */
  private closeAoi(missing = false): void {
    const b = this.aoiBlock;
    if (!b) return;
    this.closeRoutine();
    const mine = this.program.routines.splice(b.firstRoutine);
    for (const r of mine) {
      if (r.kind === "sfc") this.diags.push(error("E409", r.span ?? b.decl.span, `an Add-On Instruction's logic is ladder or ST, not SFC (\`${b.decl.name.text}\`)`));
      else b.decl.routines.push(r);
    }
    if (missing) this.diags.push(error("E206", b.decl.span, `\`aoi ${b.decl.name.text}\` at line ${b.decl.span.line} is never closed: add \`end\``));
    else if (!b.decl.routines.some((r) => key(r.name.text) === "logic")) {
      this.diags.push(error("E409", b.decl.name.span, `\`${b.decl.name.text}\` has no logic: write \`ladder Logic\` (or \`st Logic\`) and its rungs before \`end\``));
    }
    this.aoiBlock = null;
  }

  // ---- structures (Phase 6a-4) --------------------------------------------------------------

  /** `type Name "description"`: starts a structure's block. */
  private typeStart(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    let i = skipWs(raw, indent + 4, end);
    const s = i;
    while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
    const span = lineSpan(n, indent, end);
    if (s === i) {
      this.diags.push(error("E101", span, 'a `type` line names the structure: `type Pump ["description"]`'));
      return;
    }
    let nameEnd = i;
    // `type STR_40 : STRING[40]` (no space before the colon is fine too)
    const colon = raw.slice(s, i).indexOf(":");
    if (colon >= 0) {
      nameEnd = s + colon;
      i = nameEnd;
    }
    const name: Name = { text: raw.slice(s, nameEnd), span: lineSpan(n, s, nameEnd) };
    this.diags.push(...checkName(name.text, name.span));
    const decl: TypeDecl = { name, members: [], span };
    i = skipWs(raw, i, end);
    let oneLine = false;
    if (raw[i] === ":") {
      const m = /^:\s*STRING\s*\[\s*(\d+)\s*\]/i.exec(raw.slice(i, end));
      const len = m ? Number(m[1]) : NaN;
      if (!m || len < 1 || len > 65535) {
        this.diags.push(error("E409", span, "a string type holds 1 to 65535 characters: `type STR_40 : STRING[40]`"));
        return;
      }
      decl.stringLen = len;
      oneLine = true;
      i = skipWs(raw, i + m[0].length, end);
    }
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      decl.description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the \`type\` line of \`${name.text}\``);
    if ((this.program.types ??= []).some((t) => key(t.name.text) === key(name.text))) {
      this.diags.push(error("E408", name.span, `the type \`${name.text}\` is declared twice`));
    }
    this.program.types.push(decl);
    if (!oneLine) this.typeBlock = decl;
  }

  /** A line inside a `type` block: `name : TYPE ["description"]`, or `end`. */
  private typeLine(n: number, raw: string, indent: number, t: string, word: string | undefined): boolean {
    if (t.trim() === "" || t.startsWith("//")) return true;
    const block = this.typeBlock!;
    if (word === "end") {
      this.closeType(false);
      this.extraText(n, raw, indent + 3, contentEnd(raw), "`end`");
      return true;
    }
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    let i = indent;
    while (i < end && !isWs(raw[i]) && raw[i] !== ":" && raw[i] !== '"') i++;
    const name: Name = { text: raw.slice(indent, i), span: lineSpan(n, indent, i) };
    i = skipWs(raw, i, end);
    if (!name.text || raw[i] !== ":") {
      this.diags.push(error("E101", span, `a member of \`${block.name.text}\`: \`name : TYPE ["description"]\`, or \`end\``));
      return true;
    }
    this.diags.push(...checkName(name.text, name.span, { keywordName: true }));
    if (block.members.some((m) => key(m.name.text) === key(name.text))) {
      this.diags.push(error("E408", name.span, `\`${block.name.text}\` has a member \`${name.text}\` already`));
    }
    const member: TypeMember = { name, span };
    i = this.typeSpec(n, raw, skipWs(raw, i + 1, end), end, member);
    i = skipWs(raw, i, end);
    // `Enabled : BOOL alias Status.0`: a bit of another member (decided 2026-12-01)
    const am = /^alias\b\s*([A-Za-z_]\w*\.\d+)?/i.exec(raw.slice(i, end));
    if (am) {
      if (!am[1] || member.type !== "BOOL") this.diags.push(error("E409", lineSpan(n, i, i + am[0].length), "a member's alias is a BOOL standing for a bit of another member: `Enabled : BOOL alias Status.0`"));
      else member.alias = am[1];
      i = skipWs(raw, i + am[0].length, end);
    }
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      member.description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the member \`${name.text}\``);
    block.members.push(member);
    return true;
  }

  /** E206 for a `type` block without `end`. */
  private closeType(missing = true): void {
    if (!this.typeBlock) return;
    if (missing) this.diags.push(error("E206", this.typeBlock.span, `\`type ${this.typeBlock.name.text}\` at line ${this.typeBlock.span.line} is never closed: add \`end\``));
    else if (this.typeBlock.members.length === 0) this.diags.push(error("E409", this.typeBlock.name.span, `\`${this.typeBlock.name.text}\` has no members: write one per line, \`speed : REAL\``));
    this.typeBlock = null;
  }

  /**
   * A type after `:` at `ts` (a `tag` line or a member): a built-in type, `ARRAY[0..9] OF T`, or a
   * structure's name (checked once the file is read: it may be declared below). Returns where it ends.
   */
  private typeSpec(n: number, raw: string, ts: number, end: number, target: { type?: TagType; udt?: string; dims?: number }): number {
    let i = ts;
    while (i < end && /\w/.test(raw[i]!)) i++;
    const typeText = raw.slice(ts, i);
    if (typeText.toUpperCase() === "ARRAY") return this.arrayType(n, raw, ts, i, end, target);
    if (typeText === "") {
      this.diags.push(error("E409", lineSpan(n, ts, ts + 1), `missing type after \`:\` (types: ${USER_TYPES}, or a \`type\`)`));
      return i;
    }
    const upper = typeText.toUpperCase() as TagType;
    if (TAG_TYPES.includes(upper)) target.type = upper;
    else this.structureType(typeText, lineSpan(n, ts, i), target);
    return i;
  }

  /** A structure's name used as a type: STRUCT, checked against the `type` blocks at the end. */
  private structureType(name: string, span: Span, target: { type?: TagType; udt?: string }): void {
    target.type = "STRUCT";
    target.udt = name;
    this.structureRefs.push({ name, span, target });
  }

  /**
   * `  speed = 1500`, `  steps[1] = 7`, `  [0].name = 'A'` under a structure's `tag` line (or an
   * array of structures'): kept as written, checked at the end (the type may come later).
   */
  private valueLine(n: number, raw: string, indent: number, decl: TagDecl): boolean {
    const end = contentEnd(raw);
    const m = /^((?:\[\s*\d+\s*\]|[A-Za-z_]\w*)(?:\.[A-Za-z_]\w*|\[\s*\d+\s*\])*)\s*=(?!=)\s*/.exec(raw.slice(indent, end));
    if (!m) return false;
    const vs = indent + m[0].length;
    let i = vs;
    if (raw[i] === "'") i = Math.min(end, readStringLiteral(raw, i).end);
    else while (i < end && !isWs(raw[i])) i++;
    this.extraText(n, raw, skipWs(raw, i, end), end, `the value of \`${decl.name.text}\``);
    this.pendingValues.push({ decl, path: m[1]!.replace(/\s+/g, ""), text: raw.slice(vs, i), pathSpan: lineSpan(n, indent, indent + m[1]!.length), span: lineSpan(n, vs, Math.max(i, vs + 1)) });
    return true;
  }

  /**
   * `  MessageType = 'CIP Generic'`, `  ServiceCode = 16#0001` under a MESSAGE tag (decided
   * 2026-11-30): its setup as Studio names it, kept as written (a quoted value without its quotes).
   */
  private messageLine(n: number, raw: string, indent: number, decl: TagDecl): boolean {
    const end = contentEnd(raw);
    const m = /^([A-Za-z_]\w*)\s*=(?!=)\s*/.exec(raw.slice(indent, end));
    if (!m) return false;
    const vs = indent + m[0].length;
    let i = vs;
    let value: string;
    if (raw[i] === "'") {
      const lit = readStringLiteral(raw, i);
      value = lit.value;
      i = Math.min(end, lit.end);
    } else {
      while (i < end && !isWs(raw[i])) i++;
      value = raw.slice(vs, i);
    }
    const span = lineSpan(n, indent, i);
    this.extraText(n, raw, skipWs(raw, i, end), end, `the setting of \`${decl.name.text}\``);
    const list = (decl.values ??= []);
    if (list.some((x) => key(x.path) === key(m[1]!))) this.diags.push(error("E417", span, `\`${decl.name.text}\` has a \`${m[1]}\` already`));
    else list.push({ path: m[1]!, value, span });
    return true;
  }

  /** Once the file is read: structure names exist, types aren't used inside themselves, value lines fit. */
  private checkStructures(): void {
    const table = typeTable(programTypes(this.program));
    for (const ref of this.structureRefs) {
      const t = table.get(key(ref.name));
      if (!t) {
        this.diags.push(error("E409", ref.span, `unknown type \`${ref.name}\` (types: ${USER_TYPES}, or a \`type\` block of the file)`));
        delete ref.target.type;
        delete ref.target.udt;
      } else {
        ref.target.udt = t.name.text; // the type's own spelling
        if (t.stringLen !== undefined) ref.target.type = "STRING";
      }
    }
    for (const t of this.program.types ?? []) {
      if (usedTypes(table, t.name.text).has(key(t.name.text))) {
        this.diags.push(error("E409", t.name.span, `\`${t.name.text}\` is used inside itself: a structure can't hold itself`));
      }
    }
    const tooLong = (udt: string | undefined, text: string, span: Span): boolean => {
      const len = udt !== undefined ? table.get(key(udt))?.stringLen : undefined;
      if (len === undefined || [...text].length <= len) return false;
      this.diags.push(error("E417", span, `a ${udt} holds at most ${len} characters; this one has ${[...text].length}`));
      return true;
    };
    for (const v of this.pendingParamValues) {
      if (v.param.type !== "STRING") {
        this.diags.push(error("E417", v.span, "a default value is for a BOOL, a number, a STRING or a TIMER's preset"));
        continue;
      }
      const value = this.typedValue("STRING", v.text, v.span);
      if (typeof value === "string" && !tooLong(v.param.udt, value, v.span)) v.param.initialText = value;
    }
    for (const v of this.pendingValues) {
      const d = v.decl;
      if (!d.type) continue;
      if (v.path === "") {
        // `tag label : STR_40 = 'Pump 1'`: the type was known only now
        if (d.type !== "STRING" || d.dims !== undefined) {
          this.diags.push(error("E417", v.span, `a structure's values go on the lines below its \`tag\` line: \`  member = ${v.text || "5"}\``));
          continue;
        }
        const value = this.typedValue("STRING", v.text, v.span);
        if (typeof value === "string" && !tooLong(d.udt, value, v.span)) d.initialText = value;
        continue;
      }
      const root: Shape = { type: d.type };
      if (d.udt !== undefined) root.udt = d.udt;
      if (d.dims !== undefined) root.dims = d.dims;
      const r = resolvePath(table, root, v.path);
      if (r.error !== undefined) {
        this.diags.push(error("E417", v.pathSpan, `${r.error} (in \`${d.name.text}\`)`));
        continue;
      }
      if (r.shape.dims !== undefined || r.shape.type === "STRUCT") {
        this.diags.push(error("E417", v.pathSpan, `\`${v.path}\` holds several values: give each one its own line (\`${v.path}${r.shape.dims !== undefined ? "[0]" : ".member"} = …\`)`));
        continue;
      }
      if (v.text === "") {
        this.diags.push(error("E417", v.span, "the value is missing after `=`"));
        continue;
      }
      const value = this.typedValue(r.shape.type, v.text, v.span);
      if (value === undefined) continue;
      if (typeof value === "string" && tooLong(r.shape.udt, value, v.span)) continue;
      const element = d.type === "STRING" ? /^\[(\d+)\]$/.exec(v.path) : null;
      if (element) {
        // an array of a string type: its elements, as any array's
        const els = (d.elements ??= []);
        if (els.some((e) => e.index === Number(element[1]))) this.diags.push(error("E417", v.pathSpan, `\`${d.name.text}\` has a value for \`${v.path}\` already`));
        else els.push({ index: Number(element[1]), value });
        continue;
      }
      const list = (d.values ??= []);
      if (list.some((x) => key(x.path) === key(v.path))) {
        this.diags.push(error("E417", v.pathSpan, `\`${d.name.text}\` has a value for \`${v.path}\` already`));
        continue;
      }
      list.push({ path: v.path, value, span: v.span });
    }
  }

  /** E206 for a `controller` block without `end`. */
  private closeController(): void {
    if (!this.ctrlBlock) return;
    this.closeIo();
    this.diags.push(
      error("E206", this.ctrlBlock.span, `\`controller\` at line ${this.ctrlBlock.span.line} is never closed: add \`end\``),
    );
    this.ctrlBlock = null;
  }

  /** E206 for an `io` block without `end` (at the end of the file, or before a structure line). */
  private closeIo(): void {
    if (!this.ioBlock) return;
    this.diags.push(
      error("E206", this.ioBlock.span, `\`io\` at line ${this.ioBlock.span.line} is never closed: add \`end\``),
    );
    this.ioBlock = null;
  }

  /** Ends the current routine: closes its action block or ST body, reports open branches. */
  private closeRoutine(): void {
    this.flush();
    this.owner = null;
    for (const f of this.stack) {
      this.diags.push(
        error("E206", f.node.span, `\`${f.node.kind}\` at line ${f.node.span.line} is never closed: add \`end\``),
      );
    }
    this.stack = [];
    this.flushSt();
    this.flushLadder();
    this.sfc = null;
    this.st = null;
    this.ladder = null;
    this.after = "it comes before the first step";
    this.orphanReported = false;
  }

  private line(n: number, raw: string): void {
    const indent = /^[ \t]*/.exec(raw)![0].length;
    const t = raw.slice(indent);
    // `  [3] = 2.5` lines under an array's `tag` line (Phase 6a-3); anything else ends them
    if (this.valuesFor) {
      const d = this.valuesFor;
      // a structure's (or an array of structures') `path = value`; an array's `[i] = value`
      if (indent > 0 && d.type === "STRUCT" && this.valueLine(n, raw, indent, d)) return;
      if (indent > 0 && d.type === "MESSAGE" && this.messageLine(n, raw, indent, d)) return;
      if (indent > 0 && d.type !== "STRUCT" && t.startsWith("[")) {
        this.elementLine(n, raw, indent, d);
        return;
      }
      if (t.trim() !== "" && !t.startsWith("//")) this.valuesFor = undefined;
    }
    if (this.typeBlock) {
      const w = /^[A-Za-z_]\w*/.exec(t)?.[0].toLowerCase();
      if (this.typeLine(n, raw, indent, t, w)) return;
    }
    const word = /^[A-Za-z_]\w*/.exec(t)?.[0].toLowerCase();
    const rest = t.slice(word?.length ?? 0);
    // `st := 1;` is ST, `st main` is a header
    const headerShape = rest.trim() === "" || /^\s+(?![:=])\S/.test(rest) || /^\s*\/\//.test(rest);
    if (this.ioBlock && this.ioLine(n, raw, indent, t, word, headerShape)) return;
    if (this.ctrlBlock && this.controllerLine(n, raw, indent, t, word, headerShape)) return;
    // a simulation test (SPEC §7.8), after which a routine needs its header
    if (this.testBlock && this.testLine(n, raw, indent, t, word, headerShape)) return;
    if (word === "test" && /^\s*"/.test(rest) && !this.aoiBlock) {
      this.testStart(n, raw, indent);
      return;
    }
    // an Add-On Instruction's block (Phase 6b): parameters, then its routines, then `end`
    if (word === "aoi" && headerShape && !this.aoiBlock) {
      this.closeRoutine();
      this.structure("an `aoi` block");
      this.aoiStart(n, raw, indent);
      return;
    }
    if (this.aoiBlock) {
      if (word === "end" && (rest.trim() === "" || /^\s*\/\//.test(rest))) {
        this.closeAoi();
        return;
      }
      if (!this.st && !this.ladder && (word === "in" || word === "out" || word === "inout" || word === "local") && headerShape) {
        this.aoiParamLine(n, raw, indent, word);
        return;
      }
    }
    if (word === "controller" && headerShape) {
      this.controllerStart(n, raw, indent);
      return;
    }
    if (word === "type" && headerShape && !this.st && !this.ladder) {
      this.structure("a `type` block");
      this.typeStart(n, raw, indent);
      return;
    }
    if (word === "io" && headerShape) {
      if (!this.st && !this.ladder) this.structure("an `io` block");
      this.ioStart(n, raw, indent);
      return;
    }
    if (word === "module" && headerShape && !this.st && !this.ladder && /^\s+[A-Za-z_]\w*\s+\S/.test(rest)) {
      this.structure("a `module` line");
      this.moduleLine(n, raw, indent);
      return;
    }
    if ((word === "course" || word === "author") && (headerShape || /^\s*"/.test(rest))) {
      this.metaLine(n, raw, indent, word);
      return;
    }
    if (word === "program" && headerShape) {
      this.programHeader(n, raw, indent);
      return;
    }
    if (word === "uses" && headerShape) {
      this.usesLine(n, raw, indent);
      return;
    }
    if ((word === "sfc" || word === "st" || word === "ladder") && headerShape) {
      this.closeRoutine();
      this.header(n, raw, indent, word);
      return;
    }
    if (this.st) {
      this.stLine(n, raw, indent, t, word);
      return;
    }
    if (this.ladder) {
      this.ladderLine(n, raw, indent, t, word);
      return;
    }
    if (t.trim() === "") {
      if (this.owner) this.buffer.push({ line: n, raw, kind: "blank" });
      return;
    }
    if (looksLikeV1(t)) {
      this.diags.push(
        error("E100", lineSpan(n, indent, raw.trimEnd().length),
          "this looks like qSFC version 1 syntax (`S@name(...)`); see SPEC §11 for the new form"),
      );
      return;
    }
    if (t.startsWith("//")) {
      if (this.owner) this.buffer.push({ line: n, raw, kind: "comment" });
      return;
    }
    if (t.startsWith("--")) {
      this.structure("a transition");
      this.transition(n, raw, indent);
      return;
    }
    if (t.startsWith("|")) {
      this.structure("`|`");
      this.bar(n, raw, indent);
      return;
    }
    switch (headerShape ? word : undefined) {
      case "tag":
        this.structure("a `tag` line");
        this.tag(n, raw, indent);
        return;
      case "init":
      case "step":
        this.structure("a step");
        this.step(n, raw, indent, word === "init");
        return;
      case "select":
      case "parallel":
        this.structure(`\`${word}\``);
        this.branchStart(n, raw, indent, word as "select" | "parallel");
        return;
      case "end":
        this.structure("`end`");
        this.branchEnd(n, raw, indent);
        return;
      default:
        if (this.owner) {
          const qualifier = this.qualifierLine(n, indent, t);
          if (qualifier) this.buffer.push({ line: n, raw, kind: "qualifier", qualifier });
          else this.buffer.push({ line: n, raw, kind: "st" });
        } else if (!this.orphanReported) {
          this.orphanReported = true;
          this.diags.push(
            error("E209", lineSpan(n, indent, raw.trimEnd().length),
              `this action line has no step above it (${this.after})`,
              "action lines belong to the step written above them"),
          );
        }
    }
  }

  /** Common bookkeeping for every structure line. */
  private structure(what: string): void {
    this.flush();
    this.owner = null;
    this.orphanReported = false;
    this.after = `it follows ${what}`;
  }

  private extraText(n: number, raw: string, from: number, end: number, after: string): void {
    const i = skipWs(raw, from, end);
    if (i < end) {
      const text = raw.slice(i, end);
      this.diags.push(error("E107", lineSpan(n, i, end), `unexpected text \`${text}\` after ${after}`));
    }
  }

  // ---- header -------------------------------------------------------------

  /**
   * Reads `keyword name`; reports E101 / E107 and returns the name. With `title`, a `"string"`
   * may follow the name (`program tank "Tank filling"`, SPEC §4.5); it is passed to `title`.
   */
  private headerName(
    n: number,
    raw: string,
    indent: number,
    keyword: string,
    what: string,
    title?: (value: string) => void,
  ): Name | undefined {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    let i = skipWs(raw, indent + keyword.length, end);
    const start = i;
    while (i < end && !isWs(raw[i]) && !(title && raw[i] === '"')) i++;
    if (start === i) {
      this.diags.push(error("E101", span, `\`${keyword}\` needs a ${what} name: \`${keyword} name\``));
      return undefined;
    }
    const name: Name = { text: raw.slice(start, i), span: lineSpan(n, start, i) };
    // a routine (or program) may be named like a qSFC keyword (`sfc SFC`, common in Studio)
    this.diags.push(...checkName(name.text, name.span, { reserved: true, keywordName: true }));
    this.used.add(key(name.text));
    if (title) {
      const j = skipWs(raw, i, end);
      if (raw[j] === '"') {
        const d = this.description(n, raw, j, end);
        title(d.value);
        i = d.next;
      }
    }
    this.extraText(n, raw, i, end, `the ${what} name \`${name.text}\``);
    return name;
  }

  private programHeader(n: number, raw: string, indent: number): void {
    const span = lineSpan(n, indent, contentEnd(raw));
    if (this.program.header) {
      this.diags.push(error("E210", span, "the `program` line can appear only once"));
      return;
    }
    if (this.program.routines.length > 0) {
      this.diags.push(
        error("E210", span, "the `program` line must come before the first routine (comments, blank lines and `tag` lines may come before it)"),
      );
    }
    let title: string | undefined;
    const name = this.headerName(n, raw, indent, "program", "program", (v) => (title = v));
    if (name) {
      this.program.header = name;
      if (title !== undefined) this.program.title = title;
    }
  }

  /**
   * `uses INIT, PRODUCTION_NORMALE, MainRoutine (main)` (SPEC §4.5): routines of the program that
   * aren't in the file. Before the first routine; several lines add up.
   */
  private usesLine(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    if (this.program.routines.length > 0) {
      this.diags.push(error("E210", span, "the `uses` line must come before the first routine"));
    }
    const list = (this.program.uses ??= []);
    let i = skipWs(raw, indent + 4, end);
    if (i >= end) {
      this.diags.push(error("E101", span, "`uses` needs routine names: `uses INIT, MainRoutine (main)`"));
      return;
    }
    while (i < end) {
      const start = i;
      while (i < end && /\w/.test(raw[i]!)) i++;
      if (start === i) {
        this.diags.push(error("E107", lineSpan(n, i, end), `unexpected text \`${raw.slice(i, end)}\` in the \`uses\` line`,
          "write routine names separated by commas: `uses INIT, MainRoutine (main)`"));
        return;
      }
      const name: Name = { text: raw.slice(start, i), span: lineSpan(n, start, i) };
      this.diags.push(...checkName(name.text, name.span, { reserved: true, keywordName: true }));
      this.used.add(key(name.text));
      const entry: UsesEntry = { name, main: false };
      i = skipWs(raw, i, end);
      const m = /^\(\s*main\s*\)/i.exec(raw.slice(i, end));
      if (m) {
        const mainSpan = lineSpan(n, i, i + m[0].length);
        const other = list.find((u) => u.main);
        if (other) this.diags.push(error("E210", mainSpan, `the main routine is already \`${other.name.text}\` (line ${other.name.span.line})`));
        else entry.main = true;
        i = skipWs(raw, i + m[0].length, end);
      }
      list.push(entry);
      if (raw[i] === ",") i = skipWs(raw, i + 1, end);
      else if (i < end) {
        this.diags.push(error("E107", lineSpan(n, i, end), `unexpected text \`${raw.slice(i, end)}\` in the \`uses\` line`,
          "separate the routine names with commas"));
        return;
      }
    }
  }

  /** `course "…"` / `author "…"` (SPEC §4.5): before the first routine, once each; printing only. */
  private metaLine(n: number, raw: string, indent: number, word: "course" | "author"): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    const meta = this.program.meta;
    if (meta?.[word] !== undefined) {
      this.diags.push(error("E210", span, `the \`${word}\` line can appear only once`));
      return;
    }
    if (this.program.routines.length > 0) {
      this.diags.push(
        error("E210", span, `the \`${word}\` line must come before the first routine (comments, blank lines and \`tag\` lines may come before it)`),
      );
    }
    let i = skipWs(raw, indent + word.length, end);
    const example = word === "course" ? '"GEI-243"' : '"Your name"';
    if (raw[i] !== '"') {
      this.diags.push(
        i < end
          ? error("E107", lineSpan(n, i, end), `unexpected text \`${raw.slice(i, end)}\` after \`${word}\``, `write the text in quotes: ${word} ${example}`)
          : error("E107", span, `\`${word}\` needs a text in quotes: \`${word} ${example}\``),
      );
      return;
    }
    const d = this.description(n, raw, i, end);
    i = d.next;
    this.extraText(n, raw, i, end, `the \`${word}\` text`);
    this.program.meta = { ...meta, [word]: d.value };
  }

  // ---- io block (SPEC §7.6) ---------------------------------------------------------

  // ---- controller block (SPEC §7.7) ---------------------------------------------------

  private controllerStart(n: number, raw: string, indent: number): void {
    const span = lineSpan(n, indent, indent + 10);
    if (this.program.routines.length > 0) {
      this.diags.push(error("E210", span, "the `controller` block must come before the first routine"));
    }
    this.extraText(n, raw, indent + 10, contentEnd(raw), "`controller`");
    this.ctrlBlock = { span };
  }

  /**
   * A line inside the `controller` block: `tag` lines, an `io` block, `sfc tags …`, `end`.
   * Returns false when the line ends the block (missing `end`: E206), so the caller reads it.
   */
  private controllerLine(n: number, raw: string, indent: number, t: string, word: string | undefined, headerShape: boolean): boolean {
    if (t.trim() === "" || t.startsWith("//")) return true;
    if (word === "end") {
      this.ctrlBlock = null;
      this.extraText(n, raw, indent + 3, contentEnd(raw), "`end`");
      return true;
    }
    if (word === "tag") {
      this.tag(n, raw, indent, "controller");
      return true;
    }
    if (word === "io" && headerShape) {
      this.ioStart(n, raw, indent, "controller");
      return true;
    }
    if (word === "sfc" && /^\s+tags\b/i.test(t.slice(3))) {
      this.sfcTags(n, raw, indent);
      return true;
    }
    if (t.startsWith("--") || t.startsWith("|") || (word !== undefined && IO_BREAKERS.has(word) && headerShape)) {
      this.closeController();
      return false;
    }
    this.diags.push(
      error("E223", lineSpan(n, indent, contentEnd(raw)), "only `tag` lines, an `io` block and `sfc tags` go in the `controller` block",
        "close the block with `end` first"),
    );
    return true;
  }

  /** `sfc tags s26, s27, tr29` (SPEC §7.7): elements whose operand tags are controller tags. */
  private sfcTags(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    let i = skipWs(raw, raw.toLowerCase().indexOf("tags", indent + 3) + 4, end);
    const list = (this.program.controllerElements ??= []);
    while (i < end) {
      const start = i;
      while (i < end && /\w/.test(raw[i]!)) i++;
      if (start === i) {
        this.diags.push(error("E107", lineSpan(n, i, end), `unexpected text \`${raw.slice(i, end)}\` in \`sfc tags\``,
          "write step and transition names separated by commas: `sfc tags fill, tr4`"));
        return;
      }
      list.push({ text: raw.slice(start, i), span: lineSpan(n, start, i) });
      i = skipWs(raw, i, end);
      if (raw[i] === ",") i = skipWs(raw, i + 1, end);
      else if (i < end) {
        this.diags.push(error("E107", lineSpan(n, i, end), `unexpected text \`${raw.slice(i, end)}\` in \`sfc tags\``,
          "separate the names with commas"));
        return;
      }
    }
  }

  /** `module Discrete_IO  1769-IQ16  slot 1  ["description"]` (6d). */
  private moduleLine(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    const word = (from: number): { text: string; from: number; to: number } => {
      const at = skipWs(raw, from, end);
      let i = at;
      while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
      return { text: raw.slice(at, i), from: at, to: i };
    };
    const shape = "write `module Name  CATALOG  slot N  [\"description\"]`, e.g. `module Discrete_IO  1769-IQ16  slot 1`";
    const nm = word(indent + 6);
    const cat = word(nm.to);
    const kw = word(cat.to);
    const sl = word(kw.to);
    if (!/^[A-Za-z_]\w*$/.test(nm.text) || !cat.text || kw.text.toLowerCase() !== "slot" || !/^\d+$/.test(sl.text)) {
      this.diags.push(error("E107", span, `a \`module\` line needs a name, a catalog number and a slot`, shape));
      return;
    }
    const name: Name = { text: nm.text, span: lineSpan(n, nm.from, nm.to) };
    this.diags.push(...checkName(name.text, name.span));
    const m: ModuleDecl = {
      name,
      catalog: { text: cat.text.toUpperCase(), span: lineSpan(n, cat.from, cat.to) },
      slot: Number(sl.text),
      slotSpan: lineSpan(n, sl.from, sl.to),
      span,
    };
    let i = skipWs(raw, sl.to, end);
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      m.description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the module \`${name.text}\``);
    (this.program.modules ??= []).push(m);
  }

  private ioStart(n: number, raw: string, indent: number, scope?: "controller"): void {
    this.extraText(n, raw, indent + 2, contentEnd(raw), "`io`");
    this.ioBlock = scope ? { span: lineSpan(n, indent, indent + 2), scope } : { span: lineSpan(n, indent, indent + 2) };
    if (!this.program.io) this.program.io = [];
  }

  /**
   * A line inside an `io` block. Returns false when the line is not part of the block (the
   * block misses its `end`: E206), so the caller reads it as usual.
   */
  private ioLine(n: number, raw: string, indent: number, t: string, word: string | undefined, headerShape: boolean): boolean {
    if (t.trim() === "" || t.startsWith("//")) return true;
    if (word === "end") {
      this.ioBlock = null;
      this.extraText(n, raw, indent + 3, contentEnd(raw), "`end`");
      return true;
    }
    if (t.startsWith("--") || t.startsWith("|") || (word !== undefined && IO_BREAKERS.has(word) && headerShape)) {
      this.closeIo();
      return false;
    }
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    let i = indent;
    while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
    const name: Name = { text: raw.slice(indent, i), span: lineSpan(n, indent, i) };
    if (name.text === "") {
      this.diags.push(error("E101", span, "an `io` line starts with a tag name: `name  Local:1:I.Data.0  [\"description\"]`"));
      return true;
    }
    this.diags.push(...checkName(name.text, name.span));
    this.used.add(key(name.text));
    i = skipWs(raw, i, end);
    const as = i;
    while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
    const address: SourceText = { text: raw.slice(as, i), span: lineSpan(n, as, i) };
    if (address.text === "") {
      this.diags.push(
        error("E413", name.span, `I/O point \`${name.text}\` has no address`, `write it after the name, e.g.  ${name.text}  Local:1:I.Data.0`),
      );
    } else if (!IO_ADDRESS_RE.test(address.text) && !TAG_PATH_RE.test(address.text)) {
      this.diags.push(
        error("E413", address.span, `\`${address.text}\` is not a valid I/O address`,
          "write a Logix I/O path, e.g. Local:1:I.Data.0 (input bit), or a tag member, e.g. Step_017.Count"),
      );
    }
    const entry: IoEntry = { name, address, span };
    if (this.ioBlock?.scope) entry.scope = this.ioBlock.scope;
    i = skipWs(raw, i, end);
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      entry.description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the I/O point \`${name.text}\``);
    (this.program.io ??= []).push(entry);
    return true;
  }

  private header(n: number, raw: string, indent: number, kind: "sfc" | "st" | "ladder"): void {
    const span = lineSpan(n, indent, contentEnd(raw));
    const name = this.headerName(n, raw, indent, kind, "routine");
    if (kind === "sfc") {
      const chart: Chart = { tagDecls: this.program.tagDecls, body: [] };
      if (name) chart.header = name;
      this.program.routines.push(name ? { kind, name, chart, span } : { kind, chart, span });
      this.sfc = chart;
      this.after = "it follows the `sfc` header";
    } else if (kind === "ladder") {
      const routine: LadderRoutineNode = { kind, name: name ?? { text: "", span: { line: n, col: indent + 1 } }, rungs: [], body: [], span };
      this.program.routines.push(routine);
      this.ladder = routine;
      this.ladderBuffer = [];
    } else {
      const routine: StRoutineNode = { kind, name: name ?? { text: "", span: { line: n, col: indent + 1 } }, body: [], span };
      this.program.routines.push(routine);
      this.st = routine;
      this.stBuffer = [];
    }
  }

  // ---- ST routine body --------------------------------------------------------

  private stLine(n: number, raw: string, indent: number, t: string, word: string | undefined): void {
    if (t.trim() === "") {
      this.stBuffer.push({ line: n, raw, kind: "blank" });
      return;
    }
    if (t.startsWith("//")) {
      this.stBuffer.push({ line: n, raw, kind: "comment" });
      return;
    }
    // a keyword starts a qSFC line only before a name or nothing (`init idle`); `Init := 0;`,
    // `Tag.Value := 1;` are ST (decided 2026-11-30: keywords are allowed as tag names)
    const rest = t.slice(word?.length ?? 0);
    const head = rest.trim() === "" || /^\s+(?![:=])\S/.test(rest) || /^\s*\/\//.test(rest);
    if (word === "tag" && head) {
      this.tag(n, raw, indent);
      return;
    }
    const structural = t.startsWith("--")
      ? "transition"
      : t.startsWith("|")
        ? "`|`"
        : !head
          ? undefined
          : word === "init" || word === "step"
            ? "step"
            : word === "select" || word === "parallel" || word === "end"
              ? `\`${word}\``
              : undefined;
    if (structural) {
      const routine = this.st!;
      this.diags.push(
        error("E222", lineSpan(n, indent, raw.trimEnd().length),
          `${structural} lines belong to an \`sfc\` routine; \`${routine.name.text}\` is an \`st\` routine`,
          "start an SFC routine with `sfc name` before this line"),
      );
      return;
    }
    this.stBuffer.push({ line: n, raw, kind: "st" });
  }

  // ---- ladder routine body (SPEC §4.6) -------------------------------------

  private ladderLine(n: number, raw: string, indent: number, t: string, word: string | undefined): void {
    if (word === "tag" && /^\s+(?![:=])\S/.test(t.slice(3))) {
      this.tag(n, raw, indent);
      return;
    }
    const structural = t.startsWith("--") ? "transition" : word === "init" || word === "step" ? "step" : word === "select" || word === "parallel" ? `\`${word}\`` : undefined;
    if (structural) {
      this.diags.push(
        error("E222", lineSpan(n, indent, raw.trimEnd().length),
          `${structural} lines belong to an \`sfc\` routine; \`${this.ladder!.name.text}\` is a \`ladder\` routine`,
          "start an SFC routine with `sfc name` before this line"),
      );
      return;
    }
    this.ladderBuffer.push({ line: n, raw });
  }

  private flushLadder(): void {
    const routine = this.ladder;
    if (!routine) return;
    const lines = this.ladderBuffer;
    // trailing blank lines are not part of the routine
    while (lines.length && lines[lines.length - 1]!.raw.trim() === "") lines.pop();
    routine.body = lines.map((l) => {
      const ws = /^[ \t]*/.exec(l.raw)![0].length;
      return { text: l.raw.trimEnd(), span: { line: l.line, col: 1, endLine: l.line, endCol: ws + 1 } };
    });
    routine.rungs = parseLadder(lines, this.diags);
    for (const l of lines) {
      checkCdata(l.raw, { line: l.line, col: 1 }, this.diags);
      this.scanIdentifiers(l.raw);
    }
    this.ladderBuffer = [];
  }

  private flushSt(): void {
    const routine = this.st;
    if (!routine) return;
    routine.body = dedent(this.stBuffer, routine.span.col - 1);
    this.stBuffer = [];
    for (const a of routine.body) {
      if (a.text === "") continue;
      checkCdata(a.text, a.span, this.diags);
      this.scanIdentifiers(a.text);
    }
  }

  // ---- tag ----------------------------------------------------------------

  private tag(n: number, raw: string, indent: number, scope?: "controller"): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    let i = skipWs(raw, indent + 3, end);
    const start = i;
    while (i < end && !isWs(raw[i]) && raw[i] !== ":" && raw[i] !== '"' && raw[i] !== "=") i++;
    if (start === i) {
      this.diags.push(error("E101", span, "a `tag` line needs a tag name: `tag name [: TYPE [value]] [\"description\"]`"));
      return;
    }
    const name: Name = { text: raw.slice(start, i), span: lineSpan(n, start, i) };
    this.diags.push(...checkName(name.text, name.span, { keywordName: true }));
    const decl: TagDecl = { name, span };
    if (scope) decl.scope = scope;
    i = skipWs(raw, i, end);
    if (raw[i] === ":") {
      i = skipWs(raw, i + 1, end);
      i = this.typeSpec(n, raw, i, end, decl);
      i = skipWs(raw, i, end);
    }
    // initial value (SPEC §7.4): `= 5` after the type, or a duration after TIMER
    if (raw[i] === "=" || ((decl.type === "TIMER" || decl.type === "SFC_STEP" || fbdType(decl.udt) === "FBD_TIMER") && /\d/.test(raw[i] ?? ""))) {
      const eq = i;
      if (raw[i] === "=") i = skipWs(raw, i + 1, end);
      const vs = i;
      // a STRING's value is a quoted literal, spaces and all (Phase 6a-2)
      if (raw[i] === "'") i = Math.min(end, readStringLiteral(raw, i).end);
      else while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
      this.tagValue(decl, raw.slice(vs, i), lineSpan(n, vs, Math.max(i, vs + 1)), lineSpan(n, eq, Math.max(i, eq + 1)));
      i = skipWs(raw, i, end);
    }
    if (raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      decl.description = d.value;
      i = d.next;
    }
    this.extraText(n, raw, i, end, `the declaration of tag \`${name.text}\``);
    this.program.tagDecls.push(decl);
    // an array's element values follow on indented `[i] = v` lines
    if (decl.dims !== undefined || decl.type === "STRUCT" || decl.type === "MESSAGE") this.valuesFor = decl;
    if (decl.type === "MODULE") this.diags.push(error("E409", decl.name.span, "MODULE is the type of an Add-On Instruction's `inout` parameter (a module's name), not of a tag"));
    if (decl.type === "MESSAGE" && decl.dims !== undefined) this.diags.push(error("E409", decl.name.span, "an array of MESSAGE isn't carried yet: one tag per message"));
  }

  /** Checks an initial value against the declared type (E417); sets decl.initial when valid. */
  private tagValue(decl: TagDecl, text: string, span: Span, whole: Span): void {
    decl.valueSpan = whole;
    const bad = (msg: string) => this.diags.push(error("E417", span, msg));
    if (decl.type === undefined) {
      bad(`a value needs the tag's type first: \`tag ${decl.name.text} : DINT = ${text || "5"}\``);
      return;
    }
    if (decl.dims !== undefined) {
      bad(`an array's values go on the lines below its \`tag\` line, one per element: \`  [0] = ${text || "5"}\``);
      return;
    }
    const fbd = fbdType(decl.udt);
    if (decl.type === "STRUCT" && (fbd === "FBD_TIMER" || fbd === "FBD_COUNTER")) {
      // its preset (6c, decided 2026-12-14): `tag t : FBD_TIMER 2s`, `tag c : FBD_COUNTER = 10`
      if (text === "") return void bad("the value is missing after `=`");
      const v = this.typedValue(fbd === "FBD_TIMER" ? "TIMER" : "COUNTER", text, span);
      if (typeof v === "number") (decl.values ??= []).push({ path: "PRE", value: v, span });
      return;
    }
    if (decl.type === "STRUCT") {
      // a string type's value (`tag label : STR_40 = 'A'`), checked once the types are read
      this.pendingValues.push({ decl, path: "", text, pathSpan: span, span });
      return;
    }
    if (text === "") {
      bad("the value is missing after `=`");
      return;
    }
    const v = this.typedValue(decl.type, text, span);
    if (typeof v === "string") decl.initialText = v;
    else if (v !== undefined) decl.initial = v;
  }

  /** A value of `type` (E417 when it isn't one): a number (BOOL 0/1, a TIMER's preset in ms), or a STRING's text. */
  private typedValue(type: TagType, text: string, span: Span): number | string | undefined {
    const bad = (msg: string): undefined => {
      this.diags.push(error("E417", span, msg));
      return undefined;
    };
    switch (type) {
      case "SFC_ACTION":
        return bad("an SFC_ACTION tag takes no value");
      case "COUNTER": {
        const v = /^\d+$/.test(text) ? Number(text) : NaN;
        return !Number.isInteger(v) || v > 2147483647 ? bad(`\`${text}\` is not a COUNTER preset: a whole number`) : v;
      }
      case "SFC_STEP":
      case "TIMER":
        return parseDuration(text, span, this.diags);
      case "BOOL": {
        const v = ({ "0": 0, "1": 1, false: 0, true: 1 } as Record<string, number>)[text.toLowerCase()];
        return v === undefined ? bad(`\`${text}\` is not a BOOL value: write 0, 1, TRUE or FALSE`) : v;
      }
      case "SINT":
      case "INT":
      case "DINT":
      case "LINT":
      case "USINT":
      case "UINT":
      case "UDINT":
      case "ULINT": {
        const v = integerValue(type, text);
        const r = INTEGER[type];
        return v === undefined ? bad(`\`${text}\` is not a ${type} value: a whole number from ${r.min} to ${r.max}`) : v;
      }
      case "STRING": {
        const lit = text.startsWith("'") ? readStringLiteral(text, 0) : undefined;
        if (!lit) return bad(`\`${text}\` is not a STRING value: write it in single quotes, e.g. 'Batch A'`);
        if (!lit.closed || lit.end !== text.length) return bad("the STRING value is not closed: add `'` (write `$'` for a quote inside)");
        if ([...lit.value].length > STRING_MAX) return bad(`a STRING holds at most ${STRING_MAX} characters; this one has ${[...lit.value].length}`);
        return lit.value;
      }
      case "REAL":
      case "LREAL": {
        const v = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text) ? Number(text) : NaN;
        return !Number.isFinite(v) ? bad(`\`${text}\` is not a ${type} value, e.g. 1.5 or -2.0e3`) : v;
      }
    }
  }

  /**
   * `ARRAY[0..9] OF REAL` (Phase 6a-3, IEC form, decided 2026-11-30), from `ARRAY` at `ts`. Logix
   * arrays start at 0; one dimension for now. Sets decl.type (the element's) and decl.dims.
   * Returns where the type ends.
   */
  private arrayType(n: number, raw: string, ts: number, i: number, end: number, decl: { type?: TagType; udt?: string; dims?: number }): number {
    const m = /^\s*\[\s*(-?\d+)\s*\.\.\s*(-?\d+)\s*((?:,\s*-?\d+\s*\.\.\s*-?\d+\s*)*)\]\s*OF\s+(\w*)/i.exec(raw.slice(i, end));
    const bad = (to: number, msg: string): number => {
      this.diags.push(error("E409", lineSpan(n, ts, to), msg));
      return to;
    };
    if (!m) {
      let j = i;
      while (j < end && !isWs(raw[j]) && raw[j] !== '"') j++;
      return bad(j, "write an array as `ARRAY[0..9] OF REAL`: the first and last index, then the element type");
    }
    const stop = i + m[0].length;
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    const elem = m[4]!.toUpperCase() as TagType;
    if (m[3]) return bad(stop, "one dimension for now: `ARRAY[0..9] OF REAL` (arrays of two and three dimensions come later)");
    if (lo !== 0) return bad(stop, `Logix arrays start at 0: write \`ARRAY[0..${hi - lo}] OF ${m[4] || "REAL"}\``);
    if (hi < 0) return bad(stop, "the last index can't be below the first: `ARRAY[0..9] OF REAL`");
    if (!m[4]) return bad(stop, `missing element type after \`OF\` (types: ${USER_TYPES})`);
    if (elem === "SFC_STEP" || elem === "SFC_ACTION") return bad(stop, `\`${m[4]}\` is for other routines' elements, not an array's (types: ${USER_TYPES})`);
    if (!TAG_TYPES.includes(elem)) {
      // an array of structures (Phase 6a-4): the name is checked once the file is read
      const es = i + m[0].length - m[4]!.length;
      this.structureType(m[4]!, lineSpan(n, es, stop), decl);
      decl.dims = hi + 1;
      if (lo !== 0) return bad(stop, `Logix arrays start at 0: write \`ARRAY[0..${hi - lo}] OF ${m[4]}\``);
      return stop;
    }
    if (elem === "BOOL" && (hi + 1) % 32 !== 0) {
      return bad(stop, `a BOOL array holds a multiple of 32 elements in Logix: \`ARRAY[0..${Math.ceil((hi + 1) / 32) * 32 - 1}] OF BOOL\``);
    }
    decl.type = elem;
    decl.dims = hi + 1;
    return stop;
  }

  /** `  [3] = 2.5` under an array's `tag` line (Phase 6a-3): one element's value. */
  private elementLine(n: number, raw: string, indent: number, decl: TagDecl): void {
    const end = contentEnd(raw);
    const m = /^\[\s*(\d+)\s*\]\s*=\s*/.exec(raw.slice(indent, end));
    if (!m) {
      this.diags.push(error("E417", lineSpan(n, indent, end), `an element's value: \`[3] = 5\` under the array's \`tag\` line`));
      return;
    }
    const index = Number(m[1]);
    const vs = indent + m[0].length;
    let i = vs;
    if (raw[i] === "'") i = Math.min(end, readStringLiteral(raw, i).end);
    else while (i < end && !isWs(raw[i])) i++;
    const span = lineSpan(n, vs, Math.max(i, vs + 1));
    this.extraText(n, raw, skipWs(raw, i, end), end, `the value of \`${decl.name.text}[${index}]\``);
    if (index >= decl.dims!) {
      this.diags.push(error("E417", lineSpan(n, indent, indent + m[0].indexOf("]") + 1), `\`[${index}]\` is outside \`${decl.name.text}\`: its indexes go from 0 to ${decl.dims! - 1}`));
      return;
    }
    if (i === vs) {
      this.diags.push(error("E417", span, "the value is missing after `=`"));
      return;
    }
    const v = this.typedValue(decl.type!, raw.slice(vs, i), span);
    if (v === undefined) return;
    const list = (decl.elements ??= []);
    if (list.some((e) => e.index === index)) {
      this.diags.push(error("E417", span, `\`${decl.name.text}[${index}]\` has a value already`));
      return;
    }
    list.push({ index, value: v });
  }

  private description(n: number, raw: string, i: number, end: number): { value: string; next: number } {
    const s = readString(raw, i, end);
    if (!s.closed) {
      this.diags.push(error("E106", lineSpan(n, i, end), "string not closed: add `\"`"));
    }
    checkCdata(s.value, { line: n, col: i + 2 }, this.diags);
    return { value: s.value, next: s.next };
  }

  // ---- step ---------------------------------------------------------------

  private step(n: number, raw: string, indent: number, initial: boolean): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, end);
    const kwLen = 4; // "init" and "step"
    let i = skipWs(raw, indent + kwLen, end);
    const start = i;
    while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
    let name: Name;
    if (start === i) {
      name = { text: "", span: { line: n, col: start + 1 } };
      this.diags.push(error("E101", span, `a step needs a name: \`${initial ? "init" : "step"} name\``));
    } else {
      name = { text: raw.slice(start, i), span: lineSpan(n, start, i) };
      this.diags.push(...checkName(name.text, name.span, { reserved: true }));
    }
    const step: StepNode = { kind: "step", initial, name, actions: [], action: [], span };
    this.current.push(step);
    this.owner = step;
    this.buffer = [];
    if (name.text) this.used.add(key(name.text));

    i = skipWs(raw, i, end);
    if (i < end && raw[i] !== '"') {
      const ds = i;
      while (i < end && !isWs(raw[i]) && raw[i] !== '"') i++;
      const tok = raw.slice(ds, i);
      if (/^\d/.test(tok)) {
        const ms = parseDuration(tok, lineSpan(n, ds, i), this.diags);
        if (ms !== undefined) step.presetMs = ms;
      } else {
        this.diags.push(
          error("E107", lineSpan(n, ds, end), `unexpected text \`${raw.slice(ds, end)}\` after the step name`,
            "a step line is `step name [duration] [\"description\"]`"),
        );
        return;
      }
      i = skipWs(raw, i, end);
    }
    if (i < end && raw[i] === '"') {
      const d = this.description(n, raw, i, end);
      step.description = d.value;
      i = d.next;
    }
    i = skipWs(raw, i, end);
    if (i < end) {
      this.diags.push(
        error("E107", lineSpan(n, i, end), `unexpected text \`${raw.slice(i, end)}\` after the step's duration/description`,
          "a step line is `step name [duration] [\"description\"]`"),
      );
    }
  }

  /**
   * A line holding only a qualifier (and a duration, and a comment) starts an action
   * (SPEC §4.3). Reports E110 (unsupported qualifier) and E111 (duration missing or not allowed).
   */
  private qualifierLine(n: number, indent: number, t: string): QualifierLine | undefined {
    const m = QUALIFIER_LINE_RE.exec(t);
    if (!m || !QUALIFIERS.has(m[1]!.toLowerCase())) return undefined;
    const written = m[1]!.toUpperCase();
    const span = lineSpan(n, indent, indent + m[1]!.length);
    if (!SUPPORTED.has(written)) {
      this.diags.push(error("E110", span, `qualifier \`${written}\` is not supported yet (N, S, R, L, D, P are)`));
      return { qualifier: "N", span, unsupported: true };
    }
    const q: QualifierLine = { qualifier: written as Qualifier, span };
    const dur = m[2];
    const durSpan = (): Span => {
      const ds = indent + t.indexOf(dur!, m[1]!.length);
      return lineSpan(n, ds, ds + dur!.length);
    };
    if (TIMED.has(written)) {
      if (dur === undefined) {
        this.diags.push(error("E111", span, `qualifier \`${written}\` needs a duration: \`${written} 10s\``));
      } else {
        const ms = parseDuration(dur, durSpan(), this.diags);
        if (ms !== undefined) q.timeMs = ms;
      }
    } else if (dur !== undefined) {
      this.diags.push(error("E111", durSpan(), `qualifier \`${written}\` takes no duration`, "only L and D take a duration"));
    }
    return q;
  }

  /** Close the action block of the current step: split it into actions (SPEC §4.3). */
  private flush(): void {
    const owner = this.owner;
    if (!owner) return;
    const buf = this.buffer;
    this.buffer = [];
    const groups: Array<{ head?: QualifierLine; lines: BufferedLine[] }> = [{ lines: [] }];
    for (const b of buf) {
      if (b.qualifier) groups.push({ head: b.qualifier, lines: [] });
      else groups[groups.length - 1]!.lines.push(b);
    }
    const actions: ActionNode[] = [];
    for (const g of groups) {
      const lines: ActionLine[] = dedent(g.lines);
      const kinds = new Map(g.lines.map((b) => [b.line, b.kind]));
      for (const a of lines) {
        const kind = kinds.get(a.span.line);
        if (kind === "blank") continue;
        checkCdata(a.text, a.span, this.diags);
        this.scanIdentifiers(a.text);
        if (kind !== "st") continue;
        const sugar = readSugar(a);
        if (sugar) a.sugar = sugar;
        else this.checkInlineQualifier(a);
      }
      const h = g.head;
      if (!h) {
        if (lines.length) actions.push({ qualifier: "N", lines, span: lines[0]!.span });
        continue;
      }
      if (lines.length === 0) {
        if (!h.unsupported) {
          const who = owner.name.text ? ` of step \`${owner.name.text}\`` : "";
          this.diags.push(
            error("E112", h.span, `the \`${h.qualifier}\` action${who} is empty`, "write its ST on the lines below the qualifier"),
          );
        }
        continue;
      }
      const node: ActionNode = { qualifier: h.qualifier, lines, header: h.span, span: h.span };
      if (h.timeMs !== undefined) node.timeMs = h.timeMs;
      actions.push(node);
    }
    owner.actions = actions;
    owner.action = actions.flatMap((a) => a.lines);
  }

  /**
   * E110: a qualifier with ST on the same line (`L 10s horn [:=] 1;`, `S x := 1;`): the
   * qualifier goes on its own line (SPEC §4.3). `S := 1;` (a tag named S) is ST.
   */
  private checkInlineQualifier(a: SourceText): void {
    const m = /^([A-Za-z_]\w*)/.exec(a.text);
    if (!m || !QUALIFIERS.has(m[1]!.toLowerCase())) return;
    const rest = a.text.slice(m[1]!.length).trimStart();
    if (rest === "" || rest.startsWith("//")) return;
    if (/^[:\[.(=<>]/.test(rest)) return; // := [:=] . [ ( = < > : can follow a tag name
    const written = m[1]!.toUpperCase();
    const span = { line: a.span.line, col: a.span.col, endLine: a.span.line, endCol: a.span.col + m[1]!.length };
    if (!SUPPORTED.has(written)) {
      this.diags.push(error("E110", span, `qualifier \`${written}\` is not supported yet (N, S, R, L, D, P are)`));
      return;
    }
    const dur = /^\d+[A-Za-z]+/.exec(rest);
    const shown = dur ? `${written} ${dur[0]}` : written;
    this.diags.push(
      error("E110", span, `write the qualifier \`${shown}\` on its own line, with the action's ST on the lines below it`),
    );
  }

  private scanIdentifiers(text: string): void {
    const { masked } = mask(text);
    for (const m of masked.matchAll(/[A-Za-z_]\w*/g)) this.used.add(key(m[0]));
  }

  // ---- transition -----------------------------------------------------------

  private transition(n: number, raw: string, indent: number): void {
    const { masked, comment } = mask(raw);
    const end = raw.slice(0, comment < 0 ? raw.length : comment).trimEnd().length;
    const span = lineSpan(n, indent, end);
    const start = indent + 2;
    let arrow = masked.indexOf("->", start);
    if (arrow >= end) arrow = -1;
    const condEnd = arrow >= 0 ? arrow : end;
    const body = raw.slice(start, condEnd);

    let name: Name | undefined;
    let condStart = start;
    const m = TRANSITION_NAME_RE.exec(body);
    if (m) {
      const ns = start + m[0].indexOf(m[1]!);
      name = { text: m[1]!, span: lineSpan(n, ns, ns + m[1]!.length) };
      this.diags.push(...checkName(name.text, name.span, { reserved: true }));
      this.used.add(key(name.text));
      condStart = start + m[0].length;
    }
    const condRaw = raw.slice(condStart, condEnd);
    const lead = condRaw.length - condRaw.trimStart().length;
    const condText = condRaw.trim();
    const condCol = condStart + lead;
    const condition: SourceText = {
      text: condText,
      span: { line: n, col: condCol + 1, endLine: n, endCol: condCol + 1 + condText.length },
    };
    checkCdata(condText, condition.span, this.diags);
    this.scanIdentifiers(condText);

    const node: TransitionNode = {
      kind: "transition",
      name: name ?? { text: "", span: { line: n, col: indent + 1, endLine: n, endCol: indent + 3 } },
      auto: name === undefined,
      condition,
      span,
    };
    // `-- else` (SPEC §5.1): the last leg of a select, true when the other legs are all false
    if (/^else$/i.test(condText)) node.else = true;
    const after = node.else ? [] : this.afterTerms(condition);
    if (after.length) node.after = after;

    if (arrow >= 0) {
      let i = skipWs(raw, arrow + 2, end);
      const ts = i;
      while (i < end && /\w/.test(raw[i]!)) i++;
      const target = raw.slice(ts, i);
      node.jump = { text: target, span: target ? lineSpan(n, ts, i) : lineSpan(n, arrow, arrow + 2) };
      if (target === "") {
        this.diags.push(error("E101", lineSpan(n, arrow, end), "missing jump target after `->`: write `-> step_name`"));
      } else {
        if (!NAME_RE.test(target)) {
          this.diags.push(error("E101", node.jump.span, `\`${target}\` is not a valid name: names start with a letter or \`_\``));
        }
        const rest = skipWs(raw, i, end);
        if (rest < end) {
          this.diags.push(
            error("E219", lineSpan(n, rest, end), `unexpected text \`${raw.slice(rest, end)}\` after the jump target \`${target}\``),
          );
        }
      }
    }
    if (!name) this.unnamed.push(node);
    this.current.push(node);
  }

  /** `after 5s` terms of a condition (SPEC §4.4); E104 / E105 for a bad duration. */
  private afterTerms(condition: SourceText): AfterTerm[] {
    const out: AfterTerm[] = [];
    const { masked } = mask(condition.text);
    const { line, col } = condition.span;
    for (const m of masked.matchAll(AFTER_RE)) {
      const start = m.index!;
      const end = start + m[0].length;
      const dur = condition.text.slice(end - m[1]!.length, end);
      const ds = col + end - dur.length;
      const term: AfterTerm = { span: { line, col: col + start, endLine: line, endCol: col + end }, start, end };
      const ms = parseDuration(dur, { line, col: ds, endLine: line, endCol: ds + dur.length }, this.diags);
      if (ms !== undefined) term.ms = ms;
      out.push(term);
    }
    return out;
  }

  // ---- branches -------------------------------------------------------------

  private branchStart(n: number, raw: string, indent: number, kind: "select" | "parallel"): void {
    const end = contentEnd(raw);
    const node: BranchNode = { kind, legs: [[]], span: lineSpan(n, indent, indent + kind.length) };
    this.extraText(n, raw, indent + kind.length, end, `\`${kind}\``);
    this.current.push(node);
    this.stack.push({ node, leg: node.legs[0]! });
  }

  private bar(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, indent + 1);
    const top = this.stack[this.stack.length - 1];
    if (!top) {
      this.diags.push(error("E204", span, "`|` outside a `select` or `parallel` block"));
    } else {
      const leg: Sequence = [];
      top.node.legs.push(leg);
      top.leg = leg;
    }
    this.extraText(n, raw, indent + 1, end, "`|`");
  }

  private branchEnd(n: number, raw: string, indent: number): void {
    const end = contentEnd(raw);
    const span = lineSpan(n, indent, indent + 3);
    const top = this.stack.pop();
    if (!top) {
      this.diags.push(error("E205", span, "`end` without a matching `select` or `parallel`"));
    } else {
      top.node.endSpan = span;
    }
    this.extraText(n, raw, indent + 3, end, "`end`");
  }

  // ---- auto names -------------------------------------------------------------

  private assignAutoNames(): void {
    for (const d of this.program.tagDecls) this.used.add(key(d.name.text));
    let k = 1;
    for (const t of this.unnamed) {
      while (this.used.has(`t${k}`)) k++;
      t.name = { text: `T${k}`, span: t.name.span };
      this.used.add(`t${k}`);
      k++;
    }
  }
}
