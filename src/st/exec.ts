/**
 * The simulation's minimal ST (Phase 4e, decided 2026-11-27): assignments (`:=`, `[:=]`),
 * IF / ELSIF / ELSE / END_IF, `call name;` and `JSR(name, …);`. Any other statement is kept as
 * "skipped" (the simulator notes it once). Parsed once, run every scan. Pure.
 */
import { scan, type Tok } from "../tags/lexer.js";
import { parseExpr, type Expr } from "./expr.js";

export type Stmt =
  /**
   * `target := value;`. A path with indexes has `chain` (its name, `.member` strings and index
   * expressions, evaluated when it runs); `target` is then the tag's name.
   */
  | { k: "assign"; target: string; text: string; retentive: boolean; value: Expr; line: number; chain?: Array<string | Expr> }
  | { k: "if"; branches: Array<{ cond: Expr; body: Stmt[] }>; otherwise: Stmt[]; line: number }
  /**
   * `CASE selector OF 1: … 2, 3: … 4..9: … ELSE … END_CASE;` (Phase 6c): the first branch whose
   * labels hold the selector's value runs, else the ELSE part. A label is a value or a range.
   */
  | { k: "case"; selector: Expr; branches: Array<{ labels: Array<{ lo: number; hi: number }>; body: Stmt[] }>; otherwise: Stmt[]; line: number }
  | { k: "call"; routine: string; line: number }
  /** `Name(arg, …);`: an instruction's call (an Add-On Instruction's is simulated, Phase 6b). */
  | { k: "invoke"; name: string; args: string[]; text: string; line: number }
  | { k: "skip"; text: string; line: number };

/** `lines[i]` is source line `firstLine + i`. */
export function parseStatements(lines: readonly string[], firstLine = 1): Stmt[] {
  const text = lines.join("\n");
  const toks = scan(lines.map((t, i) => ({ text: t, line: firstLine + i, col: 1 }))).toks;
  const src = (a: Tok, b: Tok): string => {
    if (a.line === b.line) return lines[a.line - firstLine]!.slice(a.col - 1, b.end - 1);
    return toks.slice(toks.indexOf(a), toks.indexOf(b) + 1).map((t) => t.t).join(" ");
  };
  void text;
  let i = 0;
  const peek = () => toks[i];
  const isKw = (t: Tok | undefined, u: string) => !!t && (t.k === "kw" || t.k === "id") && t.u === u;
  const isP = (t: Tok | undefined, s: string) => !!t && (t.k === "p" || t.k === "op") && t.t === s;

  /** The expression text up to (not including) a stop token, as a parsed Expr. */
  const exprUntil = (stop: (t: Tok) => boolean): Expr => {
    const start = i;
    let depth = 0;
    while (i < toks.length) {
      const t = toks[i]!;
      if (isP(t, "(")) depth++;
      if (isP(t, ")")) depth--;
      if (depth <= 0 && stop(t)) break;
      i++;
    }
    if (i === start) return { k: "unknown", text: "" };
    return parseExpr(src(toks[start]!, toks[i - 1]!));
  };
  const skipStatement = (line: number): Stmt => {
    const start = i;
    while (i < toks.length && !isP(toks[i], ";")) i++;
    const last = toks[Math.min(i, toks.length - 1)]!;
    if (i < toks.length) i++;
    return { k: "skip", text: start < toks.length ? src(toks[start]!, last) : "", line };
  };

  const block = (ends: string[]): Stmt[] => {
    const out: Stmt[] = [];
    while (i < toks.length && !ends.some((e) => isKw(peek(), e))) {
      const s = statement();
      if (s) out.push(s);
    }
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
    while (i < toks.length && !isKw(peek(), "END_CASE") && !isKw(peek(), "ELSE")) {
      const at = i;
      if (caseLabels() !== undefined) {
        i = at;
        break;
      }
      const s = statement();
      if (s) out.push(s);
    }
    return out;
  };

  const statement = (): Stmt | undefined => {
    const t = peek()!;
    if (isP(t, ";")) {
      i++;
      return undefined;
    }
    if (isKw(t, "CASE")) {
      i++;
      const selector = exprUntil((x) => isKw(x, "OF"));
      if (isKw(peek(), "OF")) i++;
      const branches: Array<{ labels: Array<{ lo: number; hi: number }>; body: Stmt[] }> = [];
      let otherwise: Stmt[] = [];
      while (i < toks.length && !isKw(peek(), "END_CASE")) {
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
      if (isKw(peek(), "END_CASE")) i++;
      if (isP(peek(), ";")) i++;
      return { k: "case", selector, branches, otherwise, line: t.line };
    }
    if (isKw(t, "IF")) {
      i++;
      const branches: Array<{ cond: Expr; body: Stmt[] }> = [];
      const cond = exprUntil((x) => isKw(x, "THEN"));
      i++;
      branches.push({ cond, body: block(["ELSIF", "ELSE", "END_IF"]) });
      let otherwise: Stmt[] = [];
      while (isKw(peek(), "ELSIF")) {
        i++;
        const c = exprUntil((x) => isKw(x, "THEN"));
        i++;
        branches.push({ cond: c, body: block(["ELSIF", "ELSE", "END_IF"]) });
      }
      if (isKw(peek(), "ELSE")) {
        i++;
        otherwise = block(["END_IF"]);
      }
      if (isKw(peek(), "END_IF")) i++;
      if (isP(peek(), ";")) i++;
      return { k: "if", branches, otherwise, line: t.line };
    }
    if (t.k === "id" && t.u === "CALL" && toks[i + 1]?.k === "id") {
      const name = toks[i + 1]!.t;
      i += 2;
      if (isP(peek(), ";")) i++;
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
      if (isP(peek(), ";")) i++;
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
      let j = i + 1;
      let target = t.t.toLowerCase();
      // members and indexes in any order (Phase 6a-3, 6a-4): `levels[i]`, `l1.pumps[i].speed`;
      // the indexes are evaluated when the statement runs
      const chain: Array<string | Expr> = [target];
      let indexed = false;
      for (;;) {
        if (isP(toks[j], "[")) {
          let depth = 0;
          let k = j;
          for (; k < toks.length; k++) {
            if (isP(toks[k], "[")) depth++;
            else if (isP(toks[k], "]") && --depth === 0) break;
          }
          if (k >= toks.length || k === j + 1) return skipStatement(t.line);
          chain.push(parseExpr(src(toks[j + 1]!, toks[k - 1]!)));
          indexed = true;
          j = k + 1;
          continue;
        }
        if (isP(toks[j], ".") && isP(toks[j + 1], "[")) {
          // `FOut.[i] := 1;`: a bit chosen at run time
          chain.push(".");
          indexed = true;
          j++;
          continue;
        }
        if (isP(toks[j], ".") && toks[j + 1] && (toks[j + 1]!.k === "id" || toks[j + 1]!.k === "kw")) {
          chain.push(`.${toks[j + 1]!.t.toLowerCase()}`);
          j += 2;
          continue;
        }
        break;
      }
      if (!indexed) target = (chain as string[]).join("");
      const op = toks[j];
      if (op && op.k === "op" && (op.t === ":=" || op.t === "[:=]")) {
        const start = i;
        i = j + 1;
        const value = exprUntil((x) => isP(x, ";"));
        const end = toks[i - 1]!;
        if (isP(peek(), ";")) i++;
        const s: Stmt = { k: "assign", target, text: src(toks[start]!, end), retentive: op.t === ":=", value, line: t.line };
        if (indexed) Object.assign(s, { chain });
        return s;
      }
    }
    return skipStatement(t.line);
  };

  const out: Stmt[] = [];
  while (i < toks.length) {
    const s = statement();
    if (s) out.push(s);
  }
  return out;
}

/** Every tag a statement list may write (lower case). */
export function targets(stmts: readonly Stmt[], out = new Set<string>()): Set<string> {
  for (const s of stmts) {
    if (s.k === "assign") out.add(s.target);
    if (s.k === "if" || s.k === "case") {
      for (const b of s.branches) targets(b.body, out);
      targets(s.otherwise, out);
    }
  }
  return out;
}
