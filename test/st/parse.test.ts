/**
 * The ST parser (src/st/parse.ts, Phase 6c). Migration step 1 of "one ST parser": on every ST the
 * repo holds (routines, step actions, AOI routines of the test packs, fixtures, examples, Help),
 * the new parser gives the same tree as the old reader (src/st/exec.ts), the expressions' spans
 * aside. Lists that the old reader can't follow (a loop, which it skipped) are left out; the
 * loops have their own tests below and in test/sim/sim.test.ts.
 */
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { importL5X } from "../../src/import/index.js";
import { parseStatements } from "../../src/st/exec.js";
import { parseST, targets } from "../../src/st/parse.js";
import { EXAMPLES } from "../../app/examples.js";
import { LESSONS, REFERENCE } from "../../app/help/content.js";
import { PROBLEM_GROUPS } from "../../app/help/problems.js";

const dir = (d: string, ext: string) =>
  readdirSync(d)
    .filter((f) => f.endsWith(ext))
    .sort()
    .map((f) => `${d}/${f}`);

const sources: Array<[string, string]> = [
  ...dir("testpack", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("testpack", ".L5X").map((f): [string, string] => [`${f} (imported)`, importL5X(readFileSync(f, "utf8")).source]),
  ...dir("test/fixtures", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("test/sim", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...dir("examples", ".qsfc").map((f): [string, string] => [f, readFileSync(f, "utf8")]),
  ...EXAMPLES.map((e, i): [string, string] => [`Examples menu ${i}`, e.source]),
  ...LESSONS.map((l): [string, string] => [`lesson ${l.id}`, l.example]),
  ...REFERENCE.flatMap((r): Array<[string, string]> => (r.example ? [[`reference ${r.id}`, r.example]] : [])),
  ...PROBLEM_GROUPS.flatMap((g) => g.items.map((p): [string, string] => [`problem ${p.code}`, p.example])),
];

/** Every ST statement list the simulator reads in a source: [lines, first line]. */
function stLists(source: string): Array<[string[], number]> {
  const r = compile(source);
  const out: Array<[string[], number]> = [];
  for (const d of r.program.aois ?? []) for (const n of d.routines) if (n.kind === "st") out.push([n.body.map((l) => l.text), n.body[0]?.span.line ?? 1]);
  for (const cr of r.routines) {
    if (cr.kind === "st" && cr.node.kind === "st") out.push([cr.node.body.map((l) => l.text), cr.node.body[0]?.span.line ?? 1]);
    for (const s of cr.graph?.steps ?? []) for (const a of s.actions) out.push([a.lines, a.node.lines?.[0]?.span.line ?? s.node.span.line]);
  }
  return out;
}

/** A tree without the expressions' spans (offsets and texts of vars and unknowns, read from different texts). */
const unspanned = (x: unknown): unknown =>
  JSON.parse(JSON.stringify(x), function (this: Record<string, unknown>, k, v) {
    if (k === "from" || k === "to") return undefined;
    return k === "text" && typeof this.k === "string" && !["assign", "invoke", "skip"].includes(this.k) ? undefined : v;
  });

describe("the ST parser gives the old reader's tree", () => {
  const LOOP = /^\s*(FOR|WHILE|REPEAT|EXIT|RETURN|END_FOR|END_WHILE|END_REPEAT|UNTIL)\b/i;
  let compared = 0;
  for (const [name, source] of sources) {
    it(name, () => {
      for (const [lines, first] of stLists(source)) {
        const old = parseStatements(lines, first);
        if (old.some(function has(s): boolean {
          return (s.k === "skip" && LOOP.test(s.text)) || (s.k === "if" && [...s.branches.map((b) => b.body), s.otherwise].some((b) => b.some(has))) || (s.k === "case" && [...s.branches.map((b) => b.body), s.otherwise].some((b) => b.some(has)));
        })) continue;
        expect(unspanned(parseST(lines, first))).toEqual(unspanned(old));
        compared++;
      }
    });
  }
  it("compared enough lists", () => expect(compared).toBeGreaterThan(100));
});

describe("loops", () => {
  it("FOR with BY, WHILE, REPEAT, EXIT, RETURN", () => {
    const s = parseST([
      "FOR i := 1 TO n * 2 BY 2 DO",
      "  sum := sum + levels[i];",
      "  IF sum > 100 THEN EXIT; END_IF;",
      "END_FOR;",
      "WHILE x < 10 DO x := x + 1; END_WHILE;",
      "REPEAT y := y - 1; UNTIL y <= 0 END_REPEAT;",
      "RETURN;",
    ]);
    expect(s.map((x) => x.k)).toEqual(["for", "while", "repeat", "return"]);
    const f = s[0] as Extract<(typeof s)[0], { k: "for" }>;
    expect(f.target).toBe("i");
    expect(f.by).toMatchObject({ k: "num", v: 2 });
    expect(f.end).toMatchObject({ k: "bin", op: "*" });
    expect(f.body.map((x) => x.k)).toEqual(["assign", "if"]);
    expect((f.body[1] as Extract<(typeof s)[0], { k: "if" }>).branches[0]!.body[0]!.k).toBe("exit");
    expect(s[1]).toMatchObject({ cond: { k: "cmp", op: "<" }, body: [{ k: "assign", target: "x" }] });
    expect(s[2]).toMatchObject({ until: { k: "cmp", op: "<=" }, body: [{ k: "assign", target: "y" }] });
    expect([...targets(s)].sort()).toEqual(["i", "sum", "x", "y"]);
  });

  it("an indexed FOR counter, and a FOR it can't read is skipped", () => {
    const [f] = parseST(["FOR c.n[k] := 0 TO 3 DO END_FOR;"]);
    expect(f).toMatchObject({ k: "for", target: "c", chain: ["c", ".n", { k: "var", path: "k" }] });
    expect(parseST(["FOR := 1 TO 3 DO x := 1; END_FOR;"])[0]).toMatchObject({ k: "skip" });
  });

  it("an expression's span is its text in the routine", () => {
    const [a] = parseST(["", "  x := a AND", "    b;"], 5);
    expect(a).toMatchObject({ k: "assign", line: 6, value: { k: "bin", a: { k: "var", text: "a" }, b: { k: "var", text: "b" } } });
  });
});
