/**
 * Rewrite in bars / Rewrite in logic (app/ladder-edit.ts): random rung conditions written with
 * AND, OR, NOT, juxtaposition and parentheses (deeply nested, with comparisons, redundant
 * parentheses, double NOT, output branches) must give, written in bars and back in logic:
 * the same power for every input combination, the same Studio text, the same drawing.
 */
import { describe, expect, it } from "vitest";
import { parseLadder } from "../../src/ladder/parse.js";
import { nodeText } from "../../src/ladder/export.js";
import { renderLadderSvg } from "../../src/render/ladder.js";
import { runRung, rungTree } from "../../src/sim/ladder.js";
import type { Diagnostic } from "../../src/model/diagnostics.js";
import { rungInBars, rungInLogic } from "../../app/ladder-edit.js";

type E =
  | { k: "v"; n: string }
  | { k: "cmp"; op: string; c: number }
  | { k: "not"; a: E }
  | { k: "and"; a: E; b: E; jux: boolean }
  | { k: "or"; a: E; b: E };

const ATOMS = ["a", "b", "c", "d", "e", "t1.DN"];

function generator(seed: number) {
  let s = seed;
  const rnd = (): number => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const gen = (depth: number): E => {
    const r = rnd();
    if (depth <= 0 || r < 0.25) return rnd() < 0.15 ? { k: "cmp", op: pick([">=", ">", "<=", "<", "=", "<>"]), c: pick([3, 5]) } : { k: "v", n: pick(ATOMS) };
    if (r < 0.4) return { k: "not", a: gen(depth - 1) };
    if (r < 0.7) return { k: "and", a: gen(depth - 1), b: gen(depth - 1), jux: rnd() < 0.5 };
    return { k: "or", a: gen(depth - 1), b: gen(depth - 1) };
  };
  const text = (e: E, ctx: "top" | "and" | "not"): string => {
    const extra = rnd() < 0.1; // redundant parentheses
    switch (e.k) {
      case "v":
        return e.n;
      case "cmp": {
        const t = `n ${e.op} ${e.c}`;
        return ctx === "not" || extra ? `(${t})` : t;
      }
      case "not":
        return `NOT ${text(e.a, "not")}`;
      case "and": {
        const t = `${text(e.a, "and")}${e.jux ? "  " : " AND "}${text(e.b, "and")}`;
        return ctx === "not" || extra ? `(${t})` : t;
      }
      case "or": {
        const t = `${text(e.a, "top")} OR ${text(e.b, "top")}`;
        return ctx !== "top" || extra ? `(${t})` : t;
      }
    }
  };
  return { gen, text, rnd };
}

function truth(e: E, v: Record<string, boolean>, n: number): boolean {
  switch (e.k) {
    case "v":
      return v[e.n]!;
    case "cmp":
      return ({ ">=": n >= e.c, ">": n > e.c, "<=": n <= e.c, "<": n < e.c, "=": n === e.c, "<>": n !== e.c } as Record<string, boolean>)[e.op]!;
    case "not":
      return !truth(e.a, v, n);
    case "and":
      return truth(e.a, v, n) && truth(e.b, v, n);
    case "or":
      return truth(e.a, v, n) || truth(e.b, v, n);
  }
}

const parse = (lines: readonly string[]) => {
  const diags: Diagnostic[] = [];
  const r = parseLadder(lines.map((raw, i) => ({ line: i + 1, raw })), diags);
  return { r, errors: diags.filter((d) => d.severity === "error").map((d) => `${d.code} ${d.message}`) };
};
const studio = (lines: readonly string[]): string => nodeText(parse(lines).r[0]!.body!, (t) => t).replace(/\s/g, "");
const power = (lines: readonly string[], v: Record<string, boolean>, n: number): boolean => {
  let q = false;
  runRung(
    rungTree(parse(lines).r[0]!)!,
    {
      env: { get: (p) => (p === "n" ? n : p === "t1.dn" ? v["t1.DN"]! : (v[p] ?? false)) },
      write: (p, val) => {
        if (p === "q") q = !!val;
      },
      struct: () => undefined,
      call: () => undefined,
      note: () => undefined,
      scanMs: 100,
    },
    new Map(),
  );
  return q;
};
const drawing = (lines: readonly string[]): string =>
  renderLadderSvg(parse(lines).r, [lines.length], { look: "textbook" }).replace(/ data-(line|col|from|to)="[^"]*"/g, "");

function check(cond: string, e: E, outBranch: boolean): string | undefined {
  const logic = outBranch ? [`rung ${cond}  | ( q )`, `${" ".repeat(7 + cond.length)}| x  ( r )`] : [`rung ${cond}  ( q )`];
  const p = parse(logic);
  if (p.errors.length) return `logic: ${p.errors.join("; ")}`;
  const bars = rungInBars(logic);
  if (!bars) return "no bars";
  const pb = parse(bars);
  if (pb.errors.length) return `bars:\n${bars.join("\n")}\n${pb.errors.join("; ")}`;
  if (studio(bars) !== studio(logic)) return `bars text:\n${bars.join("\n")}`;
  if (drawing(bars) !== drawing(logic)) return `bars drawing:\n${bars.join("\n")}`;
  const back = rungInLogic(bars);
  if (!back) return "no logic";
  const pl = parse(back);
  if (pl.errors.length) return `logic back:\n${back.join("\n")}\n${pl.errors.join("; ")}`;
  if (studio(back) !== studio(bars)) return `logic back text:\n${back.join("\n")}`;
  if (drawing(back) !== drawing(bars)) return `logic back drawing:\n${back.join("\n")}`;
  for (let m = 0; m < 64; m++) {
    for (const n of [2, 3, 4, 5, 6]) {
      const v: Record<string, boolean> = {};
      ATOMS.forEach((a, k) => (v[a] = !!(m & (1 << k))));
      const want = truth(e, v, n);
      if (power(logic, v, n) !== want || power(bars, v, n) !== want || power(back, v, n) !== want) {
        return `truth at ${JSON.stringify(v)} n=${n}:\n${bars.join("\n")}`;
      }
    }
  }
  return undefined;
}

describe("Rewrite in bars and back in logic: random conditions", () => {
  const runs: Array<[string, number, number, number, boolean]> = [
    ["shallow", 1, 120, 4, false],
    ["deep", 13, 60, 8, false],
    ["with a branch of outputs", 9, 80, 5, true],
  ];
  for (const [name, seed, count, depth, out] of runs) {
    it(`${name}: ${count} rungs keep their logic, Studio text and drawing`, () => {
      const g = generator(seed);
      const failures: string[] = [];
      for (let i = 0; i < count; i++) {
        const e = g.gen(1 + Math.floor(g.rnd() * depth));
        const cond = g.text(e, "top");
        const why = check(cond, e, out);
        if (why) failures.push(`${cond}\n${why}`);
      }
      expect(failures.slice(0, 3)).toEqual([]);
    });
  }
});

describe("bar shapes found by the random test", () => {
  it("a row starting with its own branch is a new row, not a line of the branch above", () => {
    const lines = ["rung | a  e                  |  ( q )", "     | | d     |  d          |", "       | t1.DN |", "     | | n < 3 |             |", "       | NOT e |"];
    expect(parse(lines).errors).toEqual([]);
    expect(studio(lines)).toBe("[XIC(a)XIC(e),[XIC(d),XIC(t1.DN)]XIC(d),[LES(n,3),XIO(e)]]OTE(q)");
  });

  it("a branch nested two deep at the start of a row", () => {
    const lines = ["rung | b                   |  ( q )", "     | | | c |  d |  NOT e |", "         | e |", "       | a        |"];
    expect(parse(lines).errors).toEqual([]);
    expect(studio(lines)).toBe("[XIC(b),[[XIC(c),XIC(e)]XIC(d),XIC(a)]XIO(e)]OTE(q)");
  });

  it("two branches side by side, the right one's nested row on a row of the left one", () => {
    const lines = ["rung | | a |  | c | |  | NOT t1.DN        |  ( q )", "       | c |  | a |    | t1.DN  | t1.DN | |", "     | NOT e        |           | n < 5 |", "     | n = 3        |"];
    expect(parse(lines).errors).toEqual([]);
  });

  it("an OR condition, then a branch of outputs", () => {
    const lines = ["rung a OR b  | ( q )", "             | x  ( r )"];
    expect(parse(lines).errors).toEqual([]);
    expect(studio(lines)).toBe("[XIC(a),XIC(b)][OTE(q),XIC(x)OTE(r)]");
  });

  it("Rewrite in logic: a branch of conditions becomes OR, outputs stay; the comment is kept as written", () => {
    expect(rungInLogic(["rung | a |  NOT c  ( q )  \"Say \\\"hi\\\"\"", "     | b |"])).toEqual(['rung (a OR b) AND NOT c  ( q )  "Say \\"hi\\""']);
    expect(rungInBars(['rung (a OR b) AND NOT c  ( q )  "Say \\"hi\\""'])).toEqual(['rung | a |  NOT c  ( q )  "Say \\"hi\\""', "     | b |"]);
  });
});

describe("Studio operand forms in the bar syntax (checklist from radevgit/plc)", () => {
  const rungs = [
    "XIC(Data[0])OTE(Out[idx]);",
    "XIC(Local:1:I.Data.0)OTE(Local:2:O.Data.3);",
    "XIC(Tag.[Other.Member])OTE(b);",
    "CMP(ATN(Tag) > 1.0)OTE(b);",
    "CPT(x,((1.0 - y) * z) + w)OTE(b);",
    "XIC(a)[XIC(Arr[i+1]),XIO(c)]OTE(d);",
    "MOV(Arr[2],Arr[idx])OTE(b);",
    "GRT(Arr[i],5)OTE(b);",
    "XIC(Grid[i, j + 1])ADD(Arr[i],1,Arr[i + 1]);",
  ];
  for (const text of rungs) {
    it(`${text} → bars → the same Studio text`, () => {
      const bars = rungInBars([`rung ${text}`]);
      expect(bars).toBeDefined();
      expect(parse(bars!).errors).toEqual([]);
      expect(`${studio(bars!)};`).toBe(text.replace(/\s/g, ""));
    });
  }

  it("a subscript with a tag is part of the operand, never a second contact", () => {
    expect(studio(["rung go  ( Out[idx] )"])).toBe("XIC(go)OTE(Out[idx])");
    expect(studio(["rung Arr[i + 1]  NOT c  ( d )"])).toBe("XIC(Arr[i+1])XIO(c)OTE(d)");
    expect(studio(["rung [Arr[idx] := Arr[2]]"])).toBe("MOV(Arr[2],Arr[idx])");
    expect(studio(["rung [x := Arr[i] + 1]"])).toBe("ADD(Arr[i],1,x)");
  });
});
