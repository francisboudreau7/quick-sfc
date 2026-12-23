/**
 * qSFC syntax highlighting without CodeMirror: a pure, line-based tokenizer (the language
 * is line-based, SPEC §3.2), so each line is classified on its own. app/editor.ts wraps it
 * in a CodeMirror StreamLanguage. Unit-tested in test/app.
 */

export type TokKind =
  | "kw" // qSFC keyword at line start, `--`, `|`, `call` in ST
  | "stkw" // ST keyword (AND, IF, TRUE...)
  | "def" // name defined on this line: step, tag, routine or program header
  | "label" // transition name (`name:`)
  | "target" // jump target after `->`
  | "arrow" // `->`
  | "duration" // 5s, 1m30s
  | "string"
  | "comment"
  | "number"
  | "ident" // tag or other identifier in ST
  | "member" // `.DN` after an identifier
  | "func" // identifier followed by `(`
  | "type" // type after `tag name :`
  | "address" // I/O address on an `io` block line (SPEC §7.6)
  | "op"
  | "punct";

export interface Token {
  /** 0-based, end exclusive. */
  from: number;
  to: number;
  kind: TokKind;
}

/** CodeMirror / @lezer/highlight tag names (StreamLanguage token strings). */
export const TOKEN_STYLE: Readonly<Record<TokKind, string>> = {
  kw: "keyword",
  stkw: "operatorKeyword",
  def: "variableName.definition",
  label: "labelName",
  target: "variableName.special",
  arrow: "controlOperator",
  duration: "unit",
  string: "string",
  comment: "lineComment",
  number: "number",
  ident: "variableName",
  member: "propertyName",
  func: "function.variableName",
  type: "typeName",
  address: "url",
  op: "operator",
  punct: "punctuation",
};

export const QSFC_KEYWORDS = [
  "program", "sfc", "st", "ladder", "rung", "call", "tag", "init", "step", "select", "parallel", "end", "course", "author", "io", "uses", "controller", "type", "test",
] as const;

export const ST_KEYWORDS = new Set([
  "AND", "OR", "XOR", "NOT", "MOD", "TRUE", "FALSE", "IF", "THEN", "ELSIF", "ELSE", "END_IF",
  "CASE", "OF", "END_CASE", "FOR", "TO", "BY", "DO", "END_FOR", "WHILE", "END_WHILE",
  "REPEAT", "UNTIL", "END_REPEAT", "EXIT", "RETURN",
]);

const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;
const SPACE = /[ \t]+/y;
const DURATION = /(?:\d+(?:ms|s|m|h))+(?![A-Za-z0-9_])/y;
const NUMBER = /\d[0-9_]*(?:#[0-9A-Fa-f_]+|(?:\.\d+)?(?:[eE][+-]?\d+)?)/y;
const OPS = [":=", "<>", "<=", ">=", "**", "+", "-", "*", "/", "=", "<", ">", "&"];

function at(re: RegExp, s: string, i: number): string | undefined {
  re.lastIndex = i;
  const m = re.exec(s);
  return m ? m[0] : undefined;
}

/** End of a `"..."` qSFC string starting at `i` (handles `\"` and `\\`); unclosed runs to `end`. */
function qString(s: string, i: number, end = s.length): number {
  let j = i + 1;
  while (j < end) {
    const c = s[j];
    if (c === "\\") j += 2;
    else if (c === '"') return j + 1;
    else j++;
  }
  return end;
}

/** End of an ST `'...'` string (`$'` escapes a quote); unclosed runs to `end`. */
function stString(s: string, i: number, end = s.length): number {
  const q = s[i];
  let j = i + 1;
  while (j < end) {
    const c = s[j];
    if (c === "$") j += 2;
    else if (c === q) return j + 1;
    else j++;
  }
  return end;
}

/** Tokens of ST text in s[from, to). Comments `//` run to `to`. */
export function tokenizeST(s: string, from: number, to: number, out: Token[] = []): Token[] {
  let i = from;
  let prevMeaningful: Token | undefined;
  const push = (t: Token): void => {
    out.push(t);
    prevMeaningful = t;
  };
  while (i < to) {
    const c = s[i]!;
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c === "/" && s[i + 1] === "/") {
      out.push({ from: i, to, kind: "comment" });
      break;
    }
    if (c === "(" && s[i + 1] === "*") {
      const close = s.indexOf("*)", i + 2);
      const e = close < 0 || close + 2 > to ? to : close + 2;
      out.push({ from: i, to: e, kind: "comment" });
      i = e;
      continue;
    }
    if (c === "'" || c === '"') {
      const e = stString(s, i, to);
      push({ from: i, to: e, kind: "string" });
      i = e;
      continue;
    }
    if (c === "[" && s.startsWith("[:=]", i)) {
      push({ from: i, to: i + 4, kind: "op" });
      i += 4;
      continue;
    }
    const w = at(WORD, s, i);
    if (w) {
      const e = i + w.length;
      let kind: TokKind;
      if (prevMeaningful?.kind === "punct" && s[prevMeaningful.from] === "." && prevMeaningful.to === i) kind = "member";
      else if (ST_KEYWORDS.has(w.toUpperCase())) kind = "stkw";
      else if (w.toLowerCase() === "call" && /^[ \t]+[A-Za-z_]/.test(s.slice(e, to))) kind = "kw"; // `call name;` (SPEC §4.5)
      else {
        let k = e;
        while (s[k] === " " || s[k] === "\t") k++;
        kind = s[k] === "(" ? "func" : "ident";
      }
      push({ from: i, to: Math.min(e, to), kind });
      i = e;
      continue;
    }
    const n = at(NUMBER, s, i);
    if (n) {
      push({ from: i, to: Math.min(i + n.length, to), kind: "number" });
      i += n.length;
      continue;
    }
    const op = OPS.find((o) => s.startsWith(o, i) && i + o.length <= to);
    if (op) {
      push({ from: i, to: i + op.length, kind: "op" });
      i += op.length;
      continue;
    }
    push({ from: i, to: i + 1, kind: "punct" });
    i++;
  }
  return out;
}

/** Index of `//` outside a qSFC string, or -1. */
function commentStart(s: string, from: number): number {
  let i = from;
  while (i < s.length) {
    if (s[i] === '"') i = qString(s, i);
    else if (s[i] === "/" && s[i + 1] === "/") return i;
    else i++;
  }
  return -1;
}

/**
 * Index of `->` (the jump) in a condition: outside ST strings and before `//`. -1 if none.
 */
export function jumpArrow(s: string, from: number, to = s.length): number {
  let i = from;
  while (i < to) {
    const c = s[i];
    if (c === "'" || c === '"') i = stString(s, i, to);
    else if (c === "/" && s[i + 1] === "/") return -1;
    else if (c === "-" && s[i + 1] === ">") return i;
    else i++;
  }
  return -1;
}

/** End of the condition (before `//`, outside strings). */
function conditionEnd(s: string, from: number): number {
  let i = from;
  while (i < s.length) {
    const c = s[i];
    if (c === "'" || c === '"') i = stString(s, i);
    else if (c === "/" && s[i + 1] === "/") return i;
    else i++;
  }
  return s.length;
}

export type LineKind =
  | "blank"
  | "comment"
  | "header"
  | "meta" // `course "…"`, `author "…"` (SPEC §4.5)
  | "io" // `io`: starts an I/O block (SPEC §7.6)
  | "tag"
  | "step"
  | "transition"
  | "branch"
  | "bar"
  | "end"
  | "test" // `test "…"`: starts a test block (SPEC §7.8)
  | "action";

/** What the line is, from its first word (SPEC §3.2), with the keyword's position. */
export function lineKind(line: string): { kind: LineKind; start: number; word?: string } {
  const start = /^[ \t]*/.exec(line)![0].length;
  const t = line.slice(start);
  if (t.trim() === "") return { kind: "blank", start };
  if (t.startsWith("//")) return { kind: "comment", start };
  if (t.startsWith("--")) return { kind: "transition", start };
  if (t.startsWith("|")) return { kind: "bar", start };
  const word = /^[A-Za-z_]\w*/.exec(t)?.[0];
  switch (word?.toLowerCase()) {
    case "program":
    case "sfc":
    case "st":
    case "ladder":
      // `sfc tags a, b` in the controller block (SPEC §7.7) is a list, not a routine header
      if (word!.toLowerCase() === "sfc" && /^[ \t]+tags\b/i.test(t.slice(3))) return { kind: "tag", start, word };
      // Same rule as the parser: `st main` is a header, `st := 1;` is ST.
      if (isHeaderShape(t.slice(word!.length))) return { kind: "header", start, word };
      return { kind: "action", start };
    case "uses":
      // `uses INIT, MainRoutine (main)` (SPEC §4.5)
      if (isHeaderShape(t.slice(word!.length))) return { kind: "meta", start, word };
      return { kind: "action", start };
    case "controller":
    case "type":
      // `controller … end` (SPEC §7.7), holding tag lines and an io block, and `type … end`
      // (Phase 6a-4), holding members: blocks like `io`
      if (isHeaderShape(t.slice(word!.length))) return { kind: "io", start, word };
      return { kind: "action", start };
    case "course":
    case "author":
      // Same rule as the parser: `course "x"` is a header line, `course := 1;` is ST.
      if (isHeaderShape(t.slice(word!.length)) || /^\s*"/.test(t.slice(word!.length))) return { kind: "meta", start, word };
      return { kind: "action", start };
    case "io":
      if (isHeaderShape(t.slice(word!.length))) return { kind: "io", start, word };
      return { kind: "action", start };
    case "test":
      // same rule as the parser: only `test "name"`
      return /^\s*"/.test(t.slice(4)) ? { kind: "test", start, word: word! } : { kind: "action", start };
    case "module":
      // `module Discrete_IO  1769-IQ16  slot 1` (6d), same rule as the parser
      if (/^\s+[A-Za-z_]\w*\s+\S/.test(t.slice(word!.length))) return { kind: "meta", start, word };
      return { kind: "action", start };
    case "tag":
      return { kind: "tag", start, word };
    case "init":
    case "step":
      return { kind: "step", start, word };
    case "select":
    case "parallel":
      return { kind: "branch", start, word };
    case "end":
      return { kind: "end", start, word };
    default:
      return { kind: "action", start };
  }
}

/** The text after `program` / `sfc` / `st` makes the line a header (src/parse). */
function isHeaderShape(rest: string): boolean {
  return rest.trim() === "" || /^\s+(?![:=])\S/.test(rest) || /^\s*\/\//.test(rest);
}

/** Header line `program name`, `sfc name` or `st name` (SPEC §4.5): the keyword and the name. */
export function headerOf(line: string): { keyword: "program" | "sfc" | "st" | "ladder"; name: string } | undefined {
  const { kind, word, start } = lineKind(line);
  if (kind !== "header") return undefined;
  const name = /^[ \t]+([A-Za-z_]\w*)/.exec(line.slice(start + word!.length))?.[1] ?? "";
  return { keyword: word!.toLowerCase() as "program" | "sfc" | "st" | "ladder", name };
}

/** Action qualifiers (SPEC §4.3): supported ones first; P0 P1 SL SD DS give E110 for now. */
export const QUALIFIERS = ["N", "S", "R", "L", "D", "P", "P0", "P1", "SL", "SD", "DS"] as const;
const QUALIFIER_SET = new Set<string>(QUALIFIERS);
/** Same shape as the parser's (src/parse): only the qualifier, a duration, a comment. */
const QUALIFIER_LINE = /^([A-Za-z]\w*)(?:([ \t]+)(\d\S*))?[ \t]*(\/\/.*)?$/;
/** Output sugar keywords (SPEC §4.3). */
export const SUGAR_KEYWORDS = ["on", "set", "reset"] as const;
/** Same shape as the parser's: keyword, names separated by commas, optional `;`, optional comment. */
const SUGAR_LINE = /^(on|set|reset)[ \t]+[A-Za-z_]\w*(?:[ \t]*,[ \t]*[A-Za-z_]\w*)*[ \t]*;?[ \t]*(?:\/\/.*)?$/i;

/** A line starting an action (`S`, `L 10s // comment`, SPEC §4.3): the qualifier as written, upper-cased. */
export function qualifierOf(line: string): string | undefined {
  const t = line.trimStart();
  const m = QUALIFIER_LINE.exec(t);
  return m && QUALIFIER_SET.has(m[1]!.toUpperCase()) ? m[1]!.toUpperCase() : undefined;
}

/** A sugar line (`on valve, pump`): the keyword, lower-cased. */
export function sugarOf(line: string): string | undefined {
  const m = SUGAR_LINE.exec(line.trimStart());
  return m ? m[1]!.toLowerCase() : undefined;
}

/** A line of a `test` block (SPEC §7.8), by its shape: none of them is ST. */
const TEST_LINE = /^(?:(expect|pulse|wait)[ \t]+(?=[\w('])|(set)[ \t]+[\w.[\]]+[ \t]*:?=)/i;
const WITHIN = /^(.*\s)?(within|wait)([ \t]+)(\d\S*)[ \t]*$/i;

/** Tokens of an action line: a qualifier line, a sugar line, or ST. */
function actionLine(line: string, start: number, out: Token[]): Token[] {
  const t = line.slice(start);
  const cmd = TEST_LINE.exec(t);
  if (cmd) {
    const end = conditionEnd(line, start);
    const kw = start + (cmd[1] ?? cmd[2])!.length;
    out.push({ from: start, to: kw, kind: "kw" });
    const w = WITHIN.exec(line.slice(start, end));
    const at0 = w ? start + (w[1]?.length ?? 0) : end;
    if (!w || w[1]) tokenizeST(line, kw, at0, out);
    if (w) {
      if (w[1]) out.push({ from: at0, to: at0 + w[2]!.length, kind: "kw" });
      const d = at0 + w[2]!.length + w[3]!.length;
      out.push({ from: d, to: d + w[4]!.length, kind: at(DURATION, w[4]!, 0) === w[4] ? "duration" : "number" });
    }
    if (end < line.length) out.push({ from: end, to: line.length, kind: "comment" });
    return out;
  }
  const q = QUALIFIER_LINE.exec(t);
  if (q && QUALIFIER_SET.has(q[1]!.toUpperCase())) {
    out.push({ from: start, to: start + q[1]!.length, kind: "kw" });
    if (q[3]) {
      const from = start + q[1]!.length + q[2]!.length;
      out.push({ from, to: from + q[3].length, kind: at(DURATION, q[3], 0) === q[3] ? "duration" : "number" });
    }
    if (q[4]) out.push({ from: line.length - q[4].length, to: line.length, kind: "comment" });
    return out;
  }
  const verb = sugarOf(t);
  if (verb) {
    out.push({ from: start, to: start + verb.length, kind: "kw" });
    return tokenizeST(line, start + verb.length, line.length, out);
  }
  return tokenizeST(line, start, line.length, out);
}

/** Line kinds that end an `io` block that has no `end` (the parser reports E206). */
const IO_BREAKERS: ReadonlySet<LineKind> = new Set(["header", "meta", "io", "tag", "step", "transition", "branch", "bar", "test"]);

/**
 * Whether the line after `line` is inside an `io … end` block (SPEC §7.6), given whether `line`
 * itself is. The editor keeps this as the state of its line tokenizer.
 */
export function ioStateAfter(line: string, inIo: boolean): boolean {
  const kind = lineKind(line).kind;
  if (kind === "io") return true;
  if (!inIo) return false;
  return kind !== "end" && !IO_BREAKERS.has(kind);
}

/** `name  address  ["description"]  [// comment]` inside an `io` block. */
function ioEntry(line: string, start: number, out: Token[]): Token[] {
  const cEnd = (() => {
    const c = commentStart(line, start);
    return c < 0 ? line.length : c;
  })();
  let i = start;
  let n = 0;
  while (i < cEnd) {
    const sp = at(SPACE, line, i);
    if (sp) {
      i += sp.length;
      continue;
    }
    if (line[i] === '"') {
      const e = qString(line, i, cEnd);
      out.push({ from: i, to: e, kind: "string" });
      i = e;
      continue;
    }
    let e = i;
    while (e < cEnd && line[e] !== " " && line[e] !== "\t" && line[e] !== '"') e++;
    out.push({ from: i, to: e, kind: n === 0 ? "def" : n === 1 ? "address" : "ident" });
    n++;
    i = e;
  }
  if (cEnd < line.length) out.push({ from: cEnd, to: line.length, kind: "comment" });
  return out;
}

export interface LineContext {
  /** The line is inside an `io … end` block (see `ioStateAfter`). */
  inIo?: boolean;
}

/** Tokens of one source line (no line break). Gaps between tokens are plain text. */
export function tokenizeLine(line: string, ctx: LineContext = {}): Token[] {
  const out: Token[] = [];
  const { kind, start, word } = lineKind(line);
  if (ctx.inIo && kind === "action") return ioEntry(line, start, out);
  switch (kind) {
    case "blank":
      return out;
    case "comment":
      out.push({ from: start, to: line.length, kind: "comment" });
      return out;
    case "action":
      return actionLine(line, start, out);
    case "bar":
      out.push({ from: start, to: start + 1, kind: "kw" });
      rest(line, start + 1, out);
      return out;
    case "transition":
      transition(line, start, out);
      return out;
  }
  // Structure lines with a keyword.
  const kwEnd = start + word!.length;
  out.push({ from: start, to: kwEnd, kind: "kw" });
  if (kind === "branch" || kind === "end" || kind === "io") {
    rest(line, kwEnd, out);
    return out;
  }
  const cEnd = (() => {
    const c = commentStart(line, kwEnd);
    return c < 0 ? line.length : c;
  })();
  let i = kwEnd;
  let named = false;
  let typed = false;
  let colon = false;
  while (i < cEnd) {
    const sp = at(SPACE, line, i);
    if (sp) {
      i += sp.length;
      continue;
    }
    const c = line[i]!;
    if (c === '"') {
      const e = qString(line, i, cEnd);
      out.push({ from: i, to: e, kind: "string" });
      i = e;
      continue;
    }
    if ((kind === "step" && named) || (kind === "tag" && typed)) {
      const d = at(DURATION, line, i);
      if (d) {
        out.push({ from: i, to: i + d.length, kind: "duration" });
        i += d.length;
        continue;
      }
      const n = at(NUMBER, line, i);
      if (n) {
        out.push({ from: i, to: i + n.length, kind: "number" });
        i += n.length;
        continue;
      }
    }
    if (kind === "tag" && named && c === ":") {
      out.push({ from: i, to: i + 1, kind: "punct" });
      colon = true;
      i++;
      continue;
    }
    const w = at(WORD, line, i);
    if (w) {
      let k: TokKind = "ident";
      if (!named) k = "def";
      else if (kind === "tag" && colon && !typed) {
        k = "type";
        typed = true;
      }
      named = true;
      out.push({ from: i, to: i + w.length, kind: k });
      i += w.length;
      continue;
    }
    // Anything else (a stray character): leave it plain, one character at a time.
    i++;
  }
  if (cEnd < line.length) out.push({ from: cEnd, to: line.length, kind: "comment" });
  return out;
}

/** After `select` / `end` / `|`: only a comment is meaningful. */
function rest(line: string, from: number, out: Token[]): void {
  const c = commentStart(line, from);
  if (c >= 0) out.push({ from: c, to: line.length, kind: "comment" });
}

/** `-- [name:] condition [-> target] [// comment]` */
function transition(line: string, start: number, out: Token[]): void {
  out.push({ from: start, to: start + 2, kind: "kw" });
  let i = start + 2;
  while (line[i] === " " || line[i] === "\t") i++;
  // Optional name: an identifier followed by `:` but not `:=`.
  const w = at(WORD, line, i);
  if (w) {
    let k = i + w.length;
    while (line[k] === " " || line[k] === "\t") k++;
    if (line[k] === ":" && line[k + 1] !== "=") {
      out.push({ from: i, to: i + w.length, kind: "label" });
      out.push({ from: k, to: k + 1, kind: "punct" });
      i = k + 1;
    }
  }
  const end = conditionEnd(line, i);
  const arrow = jumpArrow(line, i, end);
  if (arrow < 0) {
    condition(line, i, end, out);
  } else {
    condition(line, i, arrow, out);
    out.push({ from: arrow, to: arrow + 2, kind: "arrow" });
    let j = arrow + 2;
    while (j < end) {
      const sp = at(SPACE, line, j);
      if (sp) {
        j += sp.length;
        continue;
      }
      const t = at(WORD, line, j);
      if (t) {
        out.push({ from: j, to: j + t.length, kind: out[out.length - 1]?.kind === "arrow" ? "target" : "ident" });
        j += t.length;
        continue;
      }
      j++;
    }
  }
  if (end < line.length) out.push({ from: end, to: line.length, kind: "comment" });
}

/** `after <duration>` in a condition (SPEC §4.4), as the parser reads it. */
const AFTER = /(?<![\w.])after([ \t]+)(\d\w*)/gi;

/** ST tokens of a condition, with `after 5s` as a keyword and a duration (SPEC §4.4). */
function condition(line: string, from: number, to: number, out: Token[]): void {
  let toks = tokenizeST(line, from, to);
  for (const m of line.slice(0, to).matchAll(AFTER)) {
    const kwFrom = m.index!;
    const kw = toks.find((t) => t.from === kwFrom && t.kind === "ident");
    if (kwFrom < from || !kw) continue; // before the condition, or inside a string or a comment
    kw.kind = "kw";
    const durFrom = kwFrom + 5 + m[1]!.length;
    const durTo = durFrom + m[2]!.length;
    const kind: TokKind = at(DURATION, line, durFrom) === m[2] ? "duration" : "number";
    toks = [...toks.filter((t) => t.to <= durFrom || t.from >= durTo), { from: durFrom, to: durTo, kind }];
    toks.sort((a, b) => a.from - b.from);
  }
  out.push(...toks);
}

/** The token that contains position `pos` (a cursor sits inside when from < pos <= to). */
export function tokenBefore(tokens: readonly Token[], pos: number): Token | undefined {
  return tokens.find((t) => t.from < pos && pos <= t.to);
}

/**
 * Indentation (in columns) for a new line typed after `prev` (the previous non-blank
 * line): action lines go under their step, legs inside `select` / `parallel` / `|`.
 * Indentation never changes the meaning of a qSFC file (SPEC §3.2); this is only comfort.
 */
export function indentAfter(prev: string | undefined, unit = 2): number {
  if (prev === undefined) return 0;
  const width = (/^[ \t]*/.exec(prev)![0]).replace(/\t/g, "    ").length;
  switch (lineKind(prev).kind) {
    case "step":
    case "branch":
    case "bar":
    case "io":
    case "test":
      return width + unit;
    case "header":
      // An ST routine's body is indented like an action; an SFC routine starts at 0.
      return lineKind(prev).word?.toLowerCase() === "st" ? unit : 0;
    case "tag":
    case "meta":
      return 0;
    case "action":
      // the lines of an action go under its qualifier line (`S`, `L 10s`)
      return qualifierOf(prev) ? width + unit : width;
    default:
      return width;
  }
}

const widthOf = (line: string): number => (/^[ \t]*/.exec(line)![0]).replace(/\t/g, "    ").length;

/**
 * Indentation for a structure line being typed (`--`, `step`, `init`, `end`, `|`), given
 * the non-blank lines above it, nearest first. Transitions and steps line up with the
 * step above (not its actions); `end` and `|` line up with their `select`/`parallel`.
 * Returns undefined for other lines (keep `indentAfter`).
 */
export function indentStructure(current: string, above: readonly string[], unit = 2): number | undefined {
  const kind = lineKind(current).kind;
  if (kind === "end" || kind === "bar") {
    let depth = 0;
    for (const l of above) {
      const k = lineKind(l).kind;
      if (k === "end") depth++;
      else if (k === "branch" || k === "io" || k === "test") {
        if (depth === 0) return widthOf(l);
        depth--;
      }
    }
    return 0;
  }
  if (kind !== "transition" && kind !== "step") return undefined;
  const prev = above[0];
  if (prev === undefined) return 0;
  if (lineKind(prev).kind !== "action") return indentAfter(prev, unit) - (lineKind(prev).kind === "step" && kind === "transition" ? unit : 0);
  for (const l of above) {
    if (lineKind(l).kind === "step") return widthOf(l);
    if (lineKind(l).kind !== "action" && lineKind(l).kind !== "comment") break;
  }
  return Math.max(0, widthOf(prev) - unit);
}

// ---------------------------------------------------------------------------------------------
// Roles (editor colors, mockup docs/mockups/colors/roles.html): each token colored by what it does
// in the chart, on top of its token kind. Pure; the editor, the previews and the Help use them.
// ---------------------------------------------------------------------------------------------

export type Role =
  | "decl" // program sfc st uses controller tag io course author, `end` of an io / controller block
  | "declname" // a name declared on a tag / routine / program line
  | "stepkw" // init, step
  | "stepdef" // the step's name on its own line
  | "target" // a jump target (a step)
  | "trans" // --, ->
  | "label" // a transition's name
  | "branch" // select parallel | end
  | "action" // on set reset, qualifiers, call, := [:=], SFR SFP JSR
  | "time" // durations, after
  | "value" // numbers, strings
  | "logic" // AND OR NOT XOR MOD TRUE FALSE
  | "stctl" // IF THEN ELSE CASE … (ST control words)
  | "func"
  | "type"
  | "address"
  | "comment"
  | "op"
  | "ident"
  | "member";

/** Open blocks before a line, innermost last: `decl` (io, controller) or `branch` (select, parallel). */
export type BlockStack = readonly ("decl" | "branch")[];

/** The open blocks after `line`: io / controller and select / parallel push, `end` pops. */
export function blocksAfter(line: string, stack: BlockStack): BlockStack {
  const { kind, word } = lineKind(line);
  const w = word?.toLowerCase();
  if (kind === "io") return [...stack, "decl"];
  if (kind === "test") return ["decl"];
  if (kind === "branch") return [...stack, "branch"];
  if (kind === "end") return stack.slice(0, -1);
  // a block left open (E206) closes at a routine header
  if (kind === "header" && (w === "sfc" || w === "st" || w === "ladder")) return [];
  return stack;
}

const ACTION_WORDS = /^(on|set|reset|call|expect|pulse|wait|n|s|r|l|d|p)$/i;
const LOGIC_WORDS = /^(and|or|not|xor|mod|true|false)$/i;

/** The role of one token of `line` (`top`: the innermost open block, for `end`). */
export function tokenRole(kind: TokKind, text: string, line: string, top?: "decl" | "branch"): Role {
  switch (kind) {
    case "kw": {
      if (text === "--") return "trans";
      if (text === "|") return "branch";
      const w = text.toLowerCase();
      if (w === "init" || w === "step") return "stepkw";
      if (w === "after" || w === "within") return "time";
      if (w === "select" || w === "parallel") return "branch";
      if (w === "end") return top === "decl" ? "decl" : "branch";
      if (ACTION_WORDS.test(text)) return "action";
      return "decl";
    }
    case "def":
      if (lineKind(line).kind === "step") return "stepdef";
      if (/^\s*sfc\s+tags\b/i.test(line) && text.toLowerCase() === "tags") return "decl";
      return "declname";
    case "target":
      return "target";
    case "arrow":
      return "trans";
    case "label":
      return "label";
    case "duration":
      return "time";
    case "number":
    case "string":
      return "value";
    case "stkw":
      // `-- else` (the last leg of a select) belongs to the branch
      if (/^else$/i.test(text) && lineKind(line).kind === "transition") return "branch";
      return LOGIC_WORDS.test(text) ? "logic" : "stctl";
    case "func":
      return /^(sfr|sfp|jsr)$/i.test(text) ? "action" : "func";
    case "op":
      return text === ":=" || text === "[:=]" ? "action" : "op";
    case "punct":
      return "op";
    case "comment":
      return "comment";
    case "type":
      return "type";
    case "address":
      return "address";
    case "member":
      return "member";
    default:
      return "ident";
  }
}

/** CodeMirror / @lezer/highlight tag names for the roles (one tag per role). */
export const ROLE_STYLE: Readonly<Record<Role, string>> = {
  decl: "keyword",
  declname: "attributeName",
  stepkw: "definitionKeyword",
  stepdef: "variableName.definition",
  target: "variableName.special",
  trans: "controlKeyword",
  label: "labelName",
  branch: "moduleKeyword",
  action: "modifier",
  time: "unit",
  value: "number",
  logic: "logicOperator",
  stctl: "operatorKeyword",
  func: "function.variableName",
  type: "typeName",
  address: "url",
  comment: "lineComment",
  op: "operator",
  ident: "variableName",
  member: "propertyName",
};

/** A step's members that are about time: colored as time after the step's name (`fill.done`). */
export const TIME_MEMBERS = /^(dn|done|t|time|pre)$/i;

/** S / T column (View → Structure column): what a line is in the chart, or "" for other lines. */
export function structureMark(line: string): "S" | "S0" | "T" | "|" | "=" | "" {
  const { kind, word } = lineKind(line);
  const w = word?.toLowerCase();
  if (kind === "step") return w === "init" ? "S0" : "S";
  if (kind === "transition") return "T";
  if (kind === "branch") return w === "parallel" ? "=" : "|";
  if (kind === "bar" || kind === "end") return "|";
  return "";
}

// ---- ladder rungs (docs/mockups/ladder-colors, variant A: by role, as the SFC) -----------------

/** A piece of a ladder line and its role. */
export interface LadderToken {
  from: number;
  to: number;
  role: Role;
}

/**
 * A line of a ladder routine, colored by role as the SFC is: `rung` as a step keyword, the bars as
 * branches, contacts as conditions (trans), NOT / AND / OR / rising as logic, comparisons and
 * numbers as values, coils as outputs (action), boxes: instruction as a function, the timer or
 * counter (or the `:=` target, or the called routine) as a target, durations as time; `"…"` and
 * `//` as comments. Studio text (`XIC(a)OTE(b);`): instruction names as functions.
 */
export function ladderTokens(line: string): LadderToken[] {
  const out: LadderToken[] = [];
  const push = (from: number, to: number, role: Role) => {
    if (to > from) out.push({ from, to, role });
  };
  const word = /[A-Za-z_][\w]*(?:\.[\w]+|\[[^\]]*\]|:[\w]+)*/y;
  const num = /-?\d+(?:\.\d+)?(?:ms|s|m|h)?/y;
  let i = 0;
  const box = (from: number, to: number): void => {
    // [ … ]: name, then arguments; or [x := expr]; or [call r]
    push(from, from + 1, "op");
    let j = from + 1;
    const inner = line.slice(j, to);
    const asg = /^(\s*)([A-Za-z_][\w.[\]]*)(\s*:=)/.exec(inner);
    const call = /^(\s*)(call)(\s+)([A-Za-z_]\w*)/i.exec(inner);
    if (asg) {
      push(j + asg[1]!.length, j + asg[1]!.length + asg[2]!.length, "target");
      push(j + asg[0].length - 2, j + asg[0].length, "action");
      expr(j + asg[0].length, to);
    } else if (call) {
      push(j + call[1]!.length, j + call[1]!.length + call[2]!.length, "func");
      const r = j + call[1]!.length + call[2]!.length + call[3]!.length;
      push(r, r + call[4]!.length, "target");
    } else {
      const n = /^(\s*)([A-Za-z_]\w*)/.exec(inner);
      if (n) {
        push(j + n[1]!.length, j + n[0].length, "func");
        j += n[0].length;
        let first = true;
        while (j < to) {
          if (/\s|,/.test(line[j]!)) {
            j++;
            continue;
          }
          num.lastIndex = j;
          const m = num.exec(line);
          if (m && m.index === j) {
            push(j, j + m[0].length, /[a-z]$/i.test(m[0]) ? "time" : "value");
            j += m[0].length;
            first = false;
            continue;
          }
          word.lastIndex = j;
          const w = word.exec(line);
          if (w && w.index === j) {
            push(j, j + w[0].length, first ? "target" : "ident");
            j += w[0].length;
            first = false;
            continue;
          }
          j++;
        }
      }
    }
    push(to, to + 1, "op");
  };
  const expr = (from: number, to: number): void => {
    let j = from;
    while (j < to) {
      num.lastIndex = j;
      const m = num.exec(line);
      if (m && m.index === j && !/\w/.test(line[j - 1] ?? "")) {
        push(j, j + m[0].length, "value");
        j += m[0].length;
        continue;
      }
      word.lastIndex = j;
      const w = word.exec(line);
      if (w && w.index === j) {
        push(j, j + w[0].length, LOGIC_WORDS.test(w[0]) ? "logic" : "ident");
        j += w[0].length;
        continue;
      }
      if (/[-+*/<>=]/.test(line[j]!)) push(j, j + 1, "op");
      j++;
    }
  };
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if (ch === "/" && line[i + 1] === "/") {
      push(i, line.length, "comment");
      break;
    }
    if (ch === '"') {
      const e = line.indexOf('"', i + 1);
      const to = e < 0 ? line.length : e + 1;
      push(i, to, "comment");
      i = to;
      continue;
    }
    if (ch === "|") {
      push(i, i + 1, "branch");
      i++;
      continue;
    }
    if (ch === "[") {
      let d = 0;
      let e = i;
      for (; e < line.length; e++) {
        if (line[e] === "[") d++;
        else if (line[e] === "]" && --d === 0) break;
      }
      if (e >= line.length) {
        push(i, line.length, "op");
        break;
      }
      box(i, e);
      i = e + 1;
      continue;
    }
    if (ch === "(") {
      // a coil: ( x ), (L x), (set x)…; else a group of conditions
      const e = line.indexOf(")", i);
      // `XIC(a)`: the parentheses of Studio text, not a coil
      const coil = e > 0 && !/\w/.test(line[i - 1] ?? "") ? /^\(\s*(?:(L|U|set|reset)\s+)?([A-Za-z_][\w.[\]:]*)\s*\)$/i.exec(line.slice(i, e + 1)) : null;
      if (coil && !LOGIC_WORDS.test(coil[2]!)) {
        push(i, e + 1, "action");
        i = e + 1;
        continue;
      }
      push(i, i + 1, "op");
      i++;
      continue;
    }
    if (ch === ")" || ch === ";" || ch === ",") {
      push(i, i + 1, "op");
      i++;
      continue;
    }
    if (/[<>=]/.test(ch)) {
      const op = /^(>=|<=|<>|[<>=])/.exec(line.slice(i))![0];
      push(i, i + op.length, "op");
      i += op.length;
      continue;
    }
    num.lastIndex = i;
    const m = num.exec(line);
    if (m && m.index === i) {
      push(i, i + m[0].length, "value");
      i += m[0].length;
      continue;
    }
    word.lastIndex = i;
    const w = word.exec(line);
    if (w && w.index === i) {
      const t = w[0];
      const role: Role = /^rung$/i.test(t)
        ? "stepkw"
        : /^(rising)$/i.test(t) || LOGIC_WORDS.test(t)
          ? "logic"
          : line[i + t.length] === "("
            ? "func" // Studio text: XIC(a)
            : "trans";
      push(i, i + t.length, role);
      i += t.length;
      continue;
    }
    i++;
  }
  return out;
}
