/**
 * The names and conditions of the `test` blocks (SPEC §7.8): warnings, since a test is not part
 * of the program. What needs the program running (a member, an index, a type) is said by the run.
 */
import { key, programStepNames, type ProgramNode, type SourceText, type TestNode } from "../model/ast.js";
import { warning, type Diagnostic, type Span } from "../model/diagnostics.js";
import type { TagInfo } from "../model/graph.js";
import { closest } from "../parse/names.js";
import { parseExpr, readExpr, type Expr } from "../st/expr.js";
import { scan } from "../tags/lexer.js";

export function checkTests(program: ProgramNode, tags: readonly TagInfo[]): Diagnostic[] {
  const out: Diagnostic[] = [];
  if (!program.tests?.length) return out;
  const steps = programStepNames(program);
  const tagNames = tags.filter((t) => t.type !== "SFC_STEP" && t.type !== "SFC_ACTION" && t.type !== "MODULE").map((t) => t.name);
  const stepKeys = new Set(steps.map(key));
  const known = new Set([...tagNames, ...steps].map(key));
  const seen = new Map<string, TestNode>();
  for (const test of program.tests) {
    const bad = (code: string, span: Span, message: string, hint?: string): void => {
      out.push(warning(code, span, message, hint));
      test.broken = Math.min(test.broken ?? span.line, span.line);
    };
    /** The names of an expression, and what can't be read in it. */
    const read = (s: SourceText): Expr | undefined => {
      const toks = scan([{ text: s.text, line: s.span.line, col: s.span.col }]).toks;
      const r = readExpr(toks, 0, toks.length, s.text, (t) => t.col - s.span.col);
      const e = parseExpr(s.text);
      if (e.k === "unknown" || !toks.length) {
        bad("W900", s.span, `\`${s.text}\` can't be read${r.err ? `: ${r.err.message}` : ""}`, "write a condition as in a transition: `expect fill AND level > 20`");
        return undefined;
      }
      if (/(?<![\w.])after\s+\d/i.test(s.text)) {
        bad("W900", s.span, "`after` belongs to a transition's step: in a test, write `wait 5s` before the line, or `within 5s` after the condition");
        return undefined;
      }
      for (const [i, t] of toks.entries()) {
        const prev = toks[i - 1];
        if (t.k !== "id" || prev?.t === "." || toks[i + 1]?.t === "(" || known.has(key(t.t))) continue;
        const near = closest(t.t, [...tagNames, ...steps]);
        bad("W901", { line: t.line, col: t.col, endLine: t.line, endCol: t.end }, `\`${t.t}\` is neither a tag nor a step of the program`, near ? `did you mean \`${near}\`?` : undefined);
      }
      return e;
    };
    const twin = seen.get(test.name.toLowerCase());
    if (twin) out.push(warning("W900", test.span, `the test at line ${twin.span.line} has the same name`, "give each test its own name: the results are listed by name"));
    else seen.set(test.name.toLowerCase(), test);
    for (const c of test.commands) {
      if (c.k === "expect") read(c.cond);
      if (c.k !== "set" && c.k !== "pulse") continue;
      const base = /^\w+/.exec(c.target.text)![0];
      if (stepKeys.has(key(base))) bad("W901", c.target.span, `\`${base}\` is a step: a test can't set it`, "bring the program there with its inputs, or start the routine with a tag of its own");
      else read(c.target);
      if (c.k === "set" && c.value) read(c.value);
    }
  }
  return out;
}
