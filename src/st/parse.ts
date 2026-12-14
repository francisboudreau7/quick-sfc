/**
 * The ST parser (Phase 6c, "one ST parser, separate passes", decided 2026-12-07; PLAN §6c):
 * statements and their expressions read from one token stream (src/tags/lexer.ts) with one
 * grammar (src/st/expr.ts readExpr). The strict pass (decided 2026-12-14): the syntax check
 * (E423-E426) and the simulator read this tree; the tag analysis keeps its own tolerant token
 * reader (src/tags/analysis/units.ts), which reads code still broken while it is typed. The old
 * reader (src/st/exec.ts) is gone. A statement it can't read becomes `skip` (the simulator notes it).
 * The source text stays the export's truth: nothing is written back from this tree. Pure.
 */
import { scan, type LineIn, type Tok } from "../tags/lexer.js";
import { fnToken, functionCalls, functionProblem, readExpr, type Expr } from "./expr.js";

/**
 * A syntax error (6c, the ST syntax check): E423 a block never closed or a closer with nothing to
 * close, E424 a construct missing a keyword, E425 an expression that can't be read, E426 a function
 * Logix ST doesn't have or not given one value. `tok`: where.
 */
export interface STSyntaxError {
  code: "E423" | "E424" | "E425" | "E426";
  tok: Tok;
  message: string;
  help?: string;
}

/** What closes each construct, for the messages. */
const CLOSER: Record<string, string> = { IF: "END_IF", CASE: "END_CASE", FOR: "END_FOR", WHILE: "END_WHILE", REPEAT: "END_REPEAT" };
/** Words that can't start a statement, and what they belong to. */
const STRAY: Record<string, string> = {
  END_IF: "IF", END_CASE: "CASE", END_FOR: "FOR", END_WHILE: "WHILE", END_REPEAT: "REPEAT", ELSIF: "IF", ELSE: "IF` or a `CASE",
  THEN: "IF", DO: "FOR` or a `WHILE", OF: "CASE", TO: "FOR", BY: "FOR", UNTIL: "REPEAT",
};

export type Stmt =
  /**
   * `target := value;`. A path with indexes has `chain` (its name, `.member` strings and index
   * expressions, evaluated when it runs); `target` is then the tag's name.
   */
  | { k: "assign"; target: string; text: string; retentive: boolean; value: Expr; line: number; chain?: Array<string | Expr> }
  | { k: "if"; branches: Array<{ cond: Expr; body: Stmt[] }>; otherwise: Stmt[]; line: number }
  /**
   * `CASE selector OF 1: … 2, 3: … 4..9: … ELSE … END_CASE;`: the first branch whose labels hold
   * the selector's value runs, else the ELSE part. A label is a value or a range.
   */
  | { k: "case"; selector: Expr; branches: Array<{ labels: Array<{ lo: number; hi: number }>; body: Stmt[] }>; otherwise: Stmt[]; line: number }
  /** `FOR i := 1 TO 10 BY 2 DO … END_FOR;` (`by` absent: 1). `target` / `chain` as in assign. */
  | { k: "for"; target: string; chain?: Array<string | Expr>; start: Expr; end: Expr; by?: Expr; body: Stmt[]; line: number }
  | { k: "while"; cond: Expr; body: Stmt[]; line: number }
  /** `REPEAT … UNTIL cond END_REPEAT;`: the body runs at least once. */
  | { k: "repeat"; body: Stmt[]; until: Expr; line: number }
  /** `EXIT;` leaves the innermost loop; `RETURN;` the routine (or the action). */
  | { k: "exit"; line: number }
  | { k: "return"; line: number }
  | { k: "call"; routine: string; line: number }
  /** `Name(arg, …);`: an instruction's call (an Add-On Instruction's is simulated, Phase 6b). */
  | { k: "invoke"; name: string; args: string[]; text: string; line: number }
  | { k: "skip"; text: string; line: number };

/** `lines[i]` is source line `firstLine + i`. */
export function parseST(lines: readonly string[], firstLine = 1): Stmt[] {
  const input = lines.map((t, i): LineIn => ({ text: t, line: firstLine + i, col: 1 }));
  return readST(scan(input).toks, input).stmts;
}

/**
 * The statements of `toks` (scanned from `lines`; the tag analysis passes its own, sugar lines
 * expanded), and the syntax errors met on the way. After a block error (E423, E424) the reading
 * goes on as best it can, so later errors may follow from the first.
 */
export function readST(toks: readonly Tok[], lines: readonly LineIn[], opts: { ladder?: boolean } = {}): { stmts: Stmt[]; errors: STSyntaxError[] } {
  const byLine = new Map(lines.map((l) => [l.line, l]));
  // offsets in the lines joined with "\n", for the expressions' spans
  const text = lines.map((l) => l.text).join("\n");
  const starts = new Map<number, number>();
  lines.reduce((at, l) => (starts.set(l.line, at), at + l.text.length + 1), 0);
  const off = (t: Tok): number => (starts.get(t.line) ?? 0) + t.col - (byLine.get(t.line)?.col ?? 1);
  const src = (a: Tok, b: Tok): string => {
    const l = byLine.get(a.line);
    if (a.line === b.line && l) return l.text.slice(a.col - l.col, b.end - l.col);
    return toks.slice(toks.indexOf(a), toks.indexOf(b) + 1).map((t) => t.t).join(" ");
  };
  const errors: STSyntaxError[] = [];
  const fail = (code: STSyntaxError["code"], tok: Tok, message: string, help?: string): void => {
    errors.push(help ? { code, tok, message, help } : { code, tok, message });
  };
  /** E426 for each call in `e` that isn't a Logix function given one value. */
  const checkCalls = (e: Expr, at: Tok): void => {
    for (const c of functionCalls(e)) {
      const why = functionProblem(c, opts.ladder);
      if (why) fail("E426", fnToken.get(c) ?? at, why);
    }
  };
  /** The words that end the constructs around the cursor: a body stops at any of them. */
  const open: string[][] = [];
  let i = 0;
  const peek = () => toks[i];
  const isKw = (t: Tok | undefined, u: string) => !!t && (t.k === "kw" || t.k === "id") && t.u === u;
  const isP = (t: Tok | undefined, s: string) => !!t && (t.k === "p" || t.k === "op") && t.t === s;

  /**
   * The expression up to (not including) a stop token outside brackets. `at` and `missing`: the
   * token and message for E425 when there is none.
   */
  const exprUntil = (stop: (t: Tok) => boolean, at?: Tok, missing?: string): Expr => {
    const start = i;
    let depth = 0;
    while (i < toks.length) {
      const t = toks[i]!;
      if (isP(t, "(")) depth++;
      if (isP(t, ")")) depth--;
      if (depth <= 0 && stop(t)) break;
      i++;
    }
    if (i === start) {
      if (at && missing) fail("E425", at, missing);
      return { k: "unknown", text: "" };
    }
    const r = readExpr(toks, start, i, text, off);
    if (r.err) fail("E425", r.err.tok ?? toks[start]!, r.err.message);
    else if (r.next === i) checkCalls(r.e, toks[start]!);
    else {
      const t = toks[r.next]!;
      const prev = toks[r.next - 1]!;
      const operand = (x: Tok) => x.k === "id" || x.k === "num" || x.k === "str" || (x.k === "kw" && (x.u === "TRUE" || x.u === "FALSE" || x.u === "NOT")) || isP(x, "(");
      if (operand(t) && (operand(prev) || isP(prev, ")") || isP(prev, "]")) && !isP(prev, "("))
        fail("E425", t, `\`${prev.t} ${t.t}\`: an operator is missing between \`${prev.t}\` and \`${t.t}\``, "join them with an operator: `AND`, `OR`, `+`, `=`…");
      else fail("E425", t, `unexpected \`${t.t}\``);
    }
    return r.bad || r.next < i ? { k: "unknown", text: src(toks[start]!, toks[i - 1]!) } : r.e;
  };
  /**
   * E424 for a keyword missing after an expression: what the expression's reading reported since
   * `n` is dropped (without the keyword, it ran into the statements that follow).
   */
  const missingKw = (n: number, kw: Tok, message: string, help?: string): void => {
    errors.length = n;
    fail("E424", kw, message, help);
  };
  /** Is t a word that ends one of the constructs around the cursor? */
  const closesOuter = (t: Tok | undefined): boolean => open.some((ws) => ws.some((w) => isKw(t, w)));
  /** E423 at `kw` when its closer isn't at the cursor. */
  const closed = (kw: Tok): boolean => {
    const end = CLOSER[kw.u]!;
    if (isKw(peek(), end)) {
      i++;
      return true;
    }
    fail("E423", kw, `\`${kw.t}\` is never closed: add \`${end};\` after its statements`);
    return false;
  };
  const skipStatement = (line: number): Stmt => {
    const start = i;
    while (i < toks.length && !isP(toks[i], ";")) i++;
    const last = toks[Math.min(i, toks.length - 1)]!;
    if (i < toks.length) i++;
    return { k: "skip", text: start < toks.length ? src(toks[start]!, last) : "", line };
  };
  const semi = () => {
    if (isP(peek(), ";")) i++;
  };

  const block = (ends: string[]): Stmt[] => {
    const out: Stmt[] = [];
    open.push(ends);
    while (i < toks.length && !closesOuter(peek())) {
      const s = statement();
      if (s) out.push(s);
    }
    open.pop();
    return out;
  };

  /** A CASE label's integer: `5`, `-1`, `16#0F`. */
  const caseInt = (): number | undefined => {
    let sign = 1;
    if (isP(peek(), "-")) {
      sign = -1;
      i++;
    }
    const t = peek();
    if (!t || t.k !== "num" || t.real) return undefined;
    i++;
    const m = /^(2|8|16)#([0-9A-Fa-f_]+)$/.exec(t.t);
    const v = t.val ?? (m ? parseInt(m[2]!.replace(/_/g, ""), Number(m[1])) : Number(t.t.replace(/_/g, "")));
    return Number.isFinite(v) ? sign * v : undefined;
  };
  /** `1, 3..5 :` at the cursor: the labels (the cursor after the colon), or undefined (cursor unchanged). */
  const caseLabels = (): Array<{ lo: number; hi: number }> | undefined => {
    const start = i;
    const labels: Array<{ lo: number; hi: number }> = [];
    for (;;) {
      const lo = caseInt();
      if (lo === undefined) break;
      let hi = lo;
      if (isP(peek(), ".") && isP(toks[i + 1], ".")) {
        i += 2;
        const h = caseInt();
        if (h === undefined) break;
        hi = h;
      }
      labels.push({ lo: Math.min(lo, hi), hi: Math.max(lo, hi) });
      if (isP(peek(), ",")) {
        i++;
        continue;
      }
      if (isP(peek(), ":")) {
        i++;
        return labels;
      }
      break;
    }
    i = start;
    return undefined;
  };
  /** A CASE branch's statements: up to the next labels, ELSE or END_CASE. */
  const caseBody = (): Stmt[] => {
    const out: Stmt[] = [];
    open.push(["END_CASE", "ELSE"]);
    while (i < toks.length && !closesOuter(peek())) {
      const at = i;
      if (caseLabels() !== undefined) {
        i = at;
        break;
      }
      const s = statement();
      if (s) out.push(s);
    }
    open.pop();
    return out;
  };

  /**
   * A tag or a member path at toks[j] (`x`, `levels[i]`, `l1.pumps[i].speed`, `FOut.[i]`):
   * `target` (lower case; the tag's name when indexed), `chain` when indexed, and the token after it.
   */
  const path = (j: number): { target: string; chain?: Array<string | Expr>; next: number } | undefined => {
    const t = toks[j]!;
    // an I/O address, `Local:2:O.Data.3` (its parts glued together)
    if (isP(toks[j + 1], ":") && toks[j + 1]!.col === t.end && toks[j + 2]?.col === toks[j + 1]!.end) {
      let k = j;
      while (toks[k + 1] && toks[k + 1]!.line === t.line && toks[k + 1]!.col === toks[k]!.end && !isP(toks[k + 1], "(") && !isP(toks[k + 1], ":=")) k++;
      return { target: src(t, toks[k]!).toLowerCase(), next: k + 1 };
    }
    const chain: Array<string | Expr> = [t.t.toLowerCase()];
    let indexed = false;
    j++;
    for (;;) {
      if (isP(toks[j], "[")) {
        let depth = 0;
        let k = j;
        for (; k < toks.length; k++) {
          if (isP(toks[k], "[")) depth++;
          else if (isP(toks[k], "]") && --depth === 0) break;
        }
        if (k >= toks.length || k === j + 1) {
          if (k === j + 1) fail("E425", toks[j]!, "an index is empty: write one between `[` and `]`");
          return undefined;
        }
        const r = readExpr(toks, j + 1, k, text, off);
        if (r.err) fail("E425", r.err.tok ?? toks[j + 1]!, r.err.message);
        else if (r.next < k) fail("E425", toks[r.next]!, `unexpected \`${toks[r.next]!.t}\` in an index`);
        else checkCalls(r.e, toks[j + 1]!);
        chain.push(r.bad || r.next < k ? { k: "unknown", text: src(toks[j + 1]!, toks[k - 1]!) } : r.e);
        indexed = true;
        j = k + 1;
        continue;
      }
      if (isP(toks[j], ".") && isP(toks[j + 1], "[")) {
        chain.push(".");
        indexed = true;
        j++;
        continue;
      }
      // a member, or a bit by its number (`OSR.0 := …`)
      if (isP(toks[j], ".") && toks[j + 1] && (toks[j + 1]!.k === "id" || toks[j + 1]!.k === "kw" || (toks[j + 1]!.k === "num" && !toks[j + 1]!.real))) {
        chain.push(`.${toks[j + 1]!.t.toLowerCase()}`);
        j += 2;
        continue;
      }
      break;
    }
    return indexed ? { target: t.t.toLowerCase(), chain, next: j } : { target: (chain as string[]).join(""), next: j };
  };

  const statement = (): Stmt | undefined => {
    const t = peek()!;
    if (isP(t, ";")) {
      i++;
      return undefined;
    }
    if (t.k === "kw" && STRAY[t.u]) {
      // a word that can't start a statement: a closer with nothing open, or a piece out of place
      i++;
      semi();
      if (t.u.startsWith("END_")) fail("E423", t, `\`${t.t}\` has no \`${STRAY[t.u]}\` to close`);
      else fail("E424", t, `\`${t.t}\` is out of place: it belongs to an \`${STRAY[t.u]}\``);
      return undefined;
    }
    if (isKw(t, "CASE")) {
      i++;
      const n = errors.length;
      const selector = exprUntil((x) => isKw(x, "OF") || isP(x, ";"), t, "`CASE` needs a value to test: `CASE state OF`");
      if (isKw(peek(), "OF")) i++;
      else missingKw(n, t, "`CASE` needs `OF` after its value: `CASE state OF`");
      const branches: Array<{ labels: Array<{ lo: number; hi: number }>; body: Stmt[] }> = [];
      let otherwise: Stmt[] = [];
      open.push(["END_CASE"]);
      while (i < toks.length && !isKw(peek(), "END_CASE") && !(closesOuter(peek()) && !isKw(peek(), "ELSE"))) {
        if (isKw(peek(), "ELSE")) {
          i++;
          otherwise = caseBody();
          continue;
        }
        const labels = caseLabels();
        if (labels) {
          branches.push({ labels, body: caseBody() });
          continue;
        }
        // text before the first label: read as a statement of no branch (the tag analysis reports it)
        const before = i;
        statement();
        if (i === before) i++;
      }
      open.pop();
      if (closed(t)) semi();
      return { k: "case", selector, branches, otherwise, line: t.line };
    }
    if (isKw(t, "IF")) {
      i++;
      /** A condition, then THEN (E424 without). */
      const cond = (kw: Tok): Expr => {
        const n = errors.length;
        const c = exprUntil((x) => isKw(x, "THEN") || isP(x, ";"), kw, `\`${kw.t}\` needs a condition: \`${kw.t} level > 80 THEN\``);
        if (isKw(peek(), "THEN")) i++;
        else missingKw(n, kw, `\`${kw.t}\` needs \`THEN\` after its condition`);
        return c;
      };
      const branches: Array<{ cond: Expr; body: Stmt[] }> = [];
      const c0 = cond(t);
      branches.push({ cond: c0, body: block(["ELSIF", "ELSE", "END_IF"]) });
      let otherwise: Stmt[] = [];
      while (isKw(peek(), "ELSIF")) {
        const kw = toks[i++]!;
        const c = cond(kw);
        branches.push({ cond: c, body: block(["ELSIF", "ELSE", "END_IF"]) });
      }
      if (isKw(peek(), "ELSE")) {
        i++;
        otherwise = block(["END_IF"]);
      }
      if (closed(t)) semi();
      return { k: "if", branches, otherwise, line: t.line };
    }
    if (isKw(t, "FOR")) {
      const at = i;
      const p = toks[i + 1]?.k === "id" ? path(i + 1) : undefined;
      const form = "`FOR i := 1 TO 10 DO … END_FOR;`";
      if (!p || !isP(toks[p.next], ":=")) {
        fail("E424", t, "`FOR` needs a counter and `:=`", form);
        return skipStatement(t.line);
      }
      i = p.next + 1;
      const n = errors.length;
      const start = exprUntil((x) => isKw(x, "TO") || isKw(x, "DO") || isP(x, ";"), toks[i - 1], "`:=` needs the counter's first value");
      if (!isKw(peek(), "TO")) {
        missingKw(n, t, "`FOR` needs `TO` and the last value", form);
        i = at;
        return skipStatement(t.line);
      }
      const to = toks[i++]!;
      const n2 = errors.length;
      const end = exprUntil((x) => isKw(x, "BY") || isKw(x, "DO") || isP(x, ";"), to, "`TO` needs the counter's last value");
      let by: Expr | undefined;
      if (isKw(peek(), "BY")) {
        const kw = toks[i++]!;
        by = exprUntil((x) => isKw(x, "DO") || isP(x, ";"), kw, "`BY` needs a step");
      }
      if (isKw(peek(), "DO")) i++;
      else missingKw(n2, t, "`FOR` needs `DO` before its statements", form);
      const body = block(["END_FOR"]);
      if (closed(t)) semi();
      const s: Stmt = { k: "for", target: p.target, start, end, body, line: t.line };
      if (p.chain) s.chain = p.chain;
      if (by) s.by = by;
      return s;
    }
    if (isKw(t, "WHILE")) {
      i++;
      const n = errors.length;
      const cond = exprUntil((x) => isKw(x, "DO") || isP(x, ";"), t, "`WHILE` needs a condition: `WHILE count < 10 DO`");
      if (isKw(peek(), "DO")) i++;
      else missingKw(n, t, "`WHILE` needs `DO` after its condition");
      const body = block(["END_WHILE"]);
      if (closed(t)) semi();
      return { k: "while", cond, body, line: t.line };
    }
    if (isKw(t, "REPEAT")) {
      i++;
      const body = block(["UNTIL", "END_REPEAT"]);
      let until: Expr = { k: "unknown", text: "" };
      if (isKw(peek(), "UNTIL")) {
        const kw = toks[i++]!;
        until = exprUntil((x) => isKw(x, "END_REPEAT") || isP(x, ";"), kw, "`UNTIL` needs a condition");
        semi();
      } else fail("E424", t, "`REPEAT` needs `UNTIL` and a condition before `END_REPEAT`", "`REPEAT … UNTIL done END_REPEAT;`");
      if (closed(t)) semi();
      return { k: "repeat", body, until, line: t.line };
    }
    if (isKw(t, "EXIT") || isKw(t, "RETURN")) {
      i++;
      semi();
      return { k: t.u === "EXIT" ? "exit" : "return", line: t.line };
    }
    if (t.k === "id" && t.u === "CALL" && toks[i + 1]?.k === "id") {
      const name = toks[i + 1]!.t;
      i += 2;
      semi();
      return { k: "call", routine: name, line: t.line };
    }
    if (t.k === "id" && t.u === "JSR" && isP(toks[i + 1], "(") && toks[i + 2]?.k === "id") {
      const name = toks[i + 2]!.t;
      i += 3;
      let depth = 1;
      while (i < toks.length && depth > 0) {
        if (isP(peek(), "(")) depth++;
        if (isP(peek(), ")")) depth--;
        i++;
      }
      semi();
      return { k: "call", routine: name, line: t.line };
    }
    // `Name(arg, …);` (Phase 6b): an instruction's call, an Add-On Instruction's for one
    if (t.k === "id" && isP(toks[i + 1], "(")) {
      const start = i;
      i += 2;
      const args: string[] = [];
      let from = i;
      let depth = 1;
      for (; i < toks.length; i++) {
        const x = toks[i]!;
        if (isP(x, "(") || isP(x, "[")) depth++;
        else if (depth === 1 && (isP(x, ",") || isP(x, ")"))) {
          if (i > from) args.push(src(toks[from]!, toks[i - 1]!));
          from = i + 1;
          if (isP(x, ")")) break;
        } else if (isP(x, ")") || isP(x, "]")) depth--;
      }
      let last = toks[Math.min(i, toks.length - 1)]!;
      if (i < toks.length) i++;
      if (isP(peek(), ";")) last = toks[i++]!;
      return { k: "invoke", name: t.t, args, text: src(toks[start]!, last), line: t.line };
    }
    // assignment: a tag or a member path, then := or [:=]
    if (t.k === "id") {
      const p = path(i);
      if (!p) return skipStatement(t.line);
      const op = toks[p.next];
      if (op && op.k === "op" && (op.t === ":=" || op.t === "[:=]")) {
        const start = i;
        i = p.next + 1;
        const value = exprUntil((x) => isP(x, ";"), op, `\`${op.t}\` needs a value: \`${src(t, toks[p.next - 1]!)} ${op.t} 5;\``);
        const end = toks[i - 1]!;
        semi();
        const s: Stmt = { k: "assign", target: p.target, text: src(toks[start]!, end), retentive: op.t === ":=", value, line: t.line };
        if (p.chain) s.chain = p.chain;
        return s;
      }
      // `N: x := 1;`: a label (ST has none; an action's qualifier goes on its own line)
      if (isP(op, ":") && !p.chain && !p.target.includes(".")) {
        const qualifier = /^(N|S|R|L|D|P|P0|P1|SL|SD|DS)$/i.test(t.t);
        fail("E425", t, qualifier ? `\`${t.t}:\` can't start a statement: write the qualifier \`${t.t.toUpperCase()}\` on its own line, with the action's ST below it` : `\`${t.t}:\` can't start a statement: ST has no labels`, qualifier ? "an N action needs no qualifier line at all" : undefined);
        return skipStatement(t.line);
      }
      // `a b := 1;`: something between the target and its `:=`
      for (let k = p.next; k < toks.length && !isP(toks[k], ";"); k++) {
        if (isP(toks[k], "(") || isP(toks[k], "[")) break;
        if (toks[k]!.k === "op" && (toks[k]!.t === ":=" || toks[k]!.t === "[:=]")) {
          fail("E425", toks[p.next]!, `unexpected \`${toks[p.next]!.t}\` before \`${toks[k]!.t}\`: write one tag on the left of \`${toks[k]!.t}\``);
          break;
        }
      }
    }
    return skipStatement(t.line);
  };

  const out: Stmt[] = [];
  while (i < toks.length) {
    const s = statement();
    if (s) out.push(s);
  }
  return { stmts: out, errors };
}

/** The statement lists directly inside a statement (branches, loop bodies). */
export function bodies(s: Stmt): Stmt[][] {
  switch (s.k) {
    case "if":
    case "case":
      return [...s.branches.map((b) => b.body), s.otherwise];
    case "for":
    case "while":
    case "repeat":
      return [s.body];
    default:
      return [];
  }
}

/** Every tag a statement list may write (lower case): assignment targets and FOR counters. */
export function targets(stmts: readonly Stmt[], out = new Set<string>()): Set<string> {
  for (const s of stmts) {
    if (s.k === "assign" || s.k === "for") out.add(s.target);
    for (const b of bodies(s)) targets(b, out);
  }
  return out;
}
