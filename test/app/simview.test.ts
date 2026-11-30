/**
 * Values in the code while simulating (app/simview.ts): the random rungs of the logic ↔ bars
 * tests (test/app/rung-gen.ts), written in logic and in bars, simulated with random inputs. For
 * each one: every mark lies on its line, the power line is under exactly the parts power
 * reaches, a ✕ after exactly the parts where it stops, and the bar before every powered part
 * is drawn as power.
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { parts, type LNode } from "../../src/ladder/model.js";
import { Simulator } from "../../src/sim/index.js";
import { rungInBars } from "../../app/ladder-edit.js";
import { simView, type SimView } from "../../app/simview.js";
import { EXAMPLES } from "../../app/examples.js";
import { generator } from "./rung-gen.js";

const ATOMS = ["a", "b", "c", "d", "e"];

function leafRange(lines: readonly string[], n: LNode): { line: number; from: number; to: number } | undefined {
  const sp = n.k === "no" || n.k === "nc" || n.k === "rising" || n.k === "coil" ? n.tag.span : n.k === "cmp" ? n.text.span : undefined;
  return sp ? { line: sp.line, from: sp.col - 1, to: (sp.endCol ?? sp.col + 1) - 1 } : undefined;
}

/** What is wrong with the view of this rung, or undefined. */
function check(rungLines: string[], inputs: Record<string, boolean>, n: number): string | undefined {
  const src = ["ladder main", ...rungLines, ""].join("\n");
  const r = compile(src, { fileName: "t.qsfc" });
  if (r.diagnostics.some((d) => d.severity === "error")) return "SKIP"; // not this test's subject
  const s = new Simulator(r);
  for (const [k, v] of Object.entries(inputs)) if (s.isInput(k)) s.setTag(k, v);
  if (s.isInput("n")) s.setTag("n", n);
  s.scan();
  const lines = src.split("\n");
  const v: SimView = simView(lines, r, s, { power: true });
  // 1. every mark and chip on its line
  for (const m of v.marks) {
    const len = lines[m.line - 1]?.length ?? -1;
    if (m.from < 0 || m.to > len || m.from >= m.to) return `mark out of its line: ${JSON.stringify(m)}`;
  }
  for (const c of v.chips) if (c.at < 0 || c.at > (lines[c.line - 1]?.length ?? -1)) return `chip out of its line: ${JSON.stringify(c)}`;
  // vertical wires lie on a bar, or on the space between two rows of a branch
  for (const m of v.marks) if (m.cls.startsWith("sv-bar") && !"| ".includes(lines[m.line - 1]![m.from]!)) return `bar mark not on a bar: ${JSON.stringify(m)}`;
  for (const m of v.marks) if ((m.cls === "sv-bar-first" || m.cls === "sv-bar-cross") && lines[m.line - 1]![m.from] !== "|") return `a vertical wire starts off a bar: ${JSON.stringify(m)}`;
  // 2-4. against the simulator's own state of each part
  const routine = r.routines[0]!;
  if (routine.node.kind !== "ladder") return "not ladder";
  const rung = routine.node.rungs[0]!;
  if (!rung.body) return undefined;
  const st = s.ladderState("main")[0]!;
  const nodes = [...parts(rung.body)];
  const pw = v.marks.filter((m) => m.cls === "sv-pw");
  const under = (line: number, a: number, b: number) => pw.some((m) => m.line === line && m.from <= a && m.to >= b);
  const barAt = (line: number, col: number) => v.marks.some((m) => m.line === line && m.from === col && m.cls.startsWith("sv-bar"));
  let stops = 0;
  for (const [k, node] of nodes.entries()) {
    const lr = leafRange(lines, node);
    if (!lr) continue;
    const p = st[k]!;
    if (p.pin && !under(lr.line, lr.from, lr.to)) return `no power line under \`${lines[lr.line - 1]!.slice(lr.from, lr.to)}\` (line ${lr.line})`;
    if (!p.pin && pw.some((m) => m.line === lr.line && m.from < lr.to && m.to > lr.from)) return `power line under unpowered \`${lines[lr.line - 1]!.slice(lr.from, lr.to)}\``;
    if (p.pin && p.closed === false) stops++;
    if (p.pin && node.k !== "coil") {
      // the bar right before a powered part (past spaces, `NOT`, `rising`) is drawn as power
      const t = lines[lr.line - 1]!;
      let c = lr.from - 1;
      const before = t.slice(0, lr.from).replace(/(NOT|rising)\s+$/i, "");
      c = before.length - 1;
      while (c >= 0 && t[c] === " ") c--;
      if (t[c] === "|" && c > 4 && !barAt(lr.line, c)) return `bar before \`${t.slice(lr.from, lr.to)}\` (line ${lr.line}, col ${c}) not drawn`;
    }
  }
  const x = v.chips.filter((c) => c.cls === "sv-stop").length;
  if (x !== stops) return `${x} stop marks for ${stops} parts where power stops`;
  if (!v.rails.some((rl) => rl.line === 2)) return "no rail";
  return undefined;
}

describe("values in the code while simulating: random rungs", () => {
  const runs: Array<[string, number, number, number, boolean]> = [
    ["shallow", 3, 80, 4, false],
    ["deep", 17, 40, 7, false],
    ["with a branch of outputs", 11, 60, 4, true],
  ];
  for (const [name, seed, count, depth, out] of runs) {
    it(`${name}: ${count} rungs, in logic and in bars, three input sets each`, () => {
      const g = generator(seed, ATOMS);
      const failures: string[] = [];
      let checked = 0;
      let skipped = 0;
      for (let i = 0; i < count; i++) {
        const cond = g.text(g.gen(1 + Math.floor(g.rnd() * depth)), "top");
        const logic = out ? [`rung ${cond}  | ( q )`, `${" ".repeat(7 + cond.length)}| x  ( r )`] : [`rung ${cond}  ( q )`];
        const bars = rungInBars(logic);
        for (const form of [logic, bars ?? logic]) {
          for (let k = 0; k < 3; k++) {
            const inputs = Object.fromEntries([...ATOMS, "x"].map((a) => [a, g.rnd() < 0.5]));
            const why = check(form, inputs, 2 + Math.floor(g.rnd() * 5));
            if (why === "SKIP") skipped++;
            else checked++;
            if (why && why !== "SKIP") failures.push(`${form.join("\n")}\n  inputs ${JSON.stringify(inputs)}\n  ${why}`);
          }
        }
      }
      expect(failures.slice(0, 3)).toEqual([]);
      expect(skipped).toBeLessThan(checked / 10);
    });
  }
});

describe("values in the code while simulating: the examples", () => {
  for (const ex of EXAMPLES) {
    it(`${ex.label}: marks lie on their lines after 30 scans`, () => {
      const r = compile(ex.source, { fileName: ex.fileName });
      const s = new Simulator(r);
      for (const t of s.tagList().filter((x) => x.input && x.type === "BOOL")) s.setTag(t.name, true);
      for (let i = 0; i < 30; i++) s.scan();
      const lines = ex.source.split("\n");
      const v = simView(lines, r, s, { power: true });
      for (const m of v.marks) expect(m.to).toBeLessThanOrEqual(lines[m.line - 1]!.length);
      expect(v.marks.length).toBeGreaterThan(0);
    });
  }

  it("NOT x: colored by what it does, a chip with x's own value", () => {
    const src = "ladder main\nrung go  NOT stop_btn  ( run )\n";
    const r = compile(src, { fileName: "t.qsfc" });
    const s = new Simulator(r);
    s.setTag("go", true);
    s.scan();
    const v = simView(src.split("\n"), r, s, { power: true });
    const line = src.split("\n")[1]!;
    const notMark = v.marks.find((m) => m.line === 2 && line.slice(m.from, m.to) === "NOT stop_btn")!;
    expect(notMark.cls).toBe("sv-on"); // stop_btn = 0: the contact passes
    expect(v.chips.find((c) => c.line === 2 && c.at === notMark.to)).toMatchObject({ text: "0", cls: "sv-c0" });
    expect(v.marks.some((m) => m.cls === "sv-pw" && line.slice(m.from, m.to).includes("( run )"))).toBe(true);
    expect(simView(src.split("\n"), r, s, { power: false }).marks.some((m) => m.cls === "sv-pw")).toBe(false);
  });
});

describe("power line: only along the wire", () => {
  it("two branches' lower rows sharing a line are not joined", () => {
    const src = ["ladder main", "rung | | a |  NOT b |  | NOT c |  NOT d  ( q )", "       | e |           | x     |", "     | f            |", ""].join("\n");
    const r = compile(src, { fileName: "t.qsfc" });
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const s = new Simulator(r);
    for (const t of ["e", "x"]) s.setTag(t, true);
    s.scan();
    const lines = src.split("\n");
    const v = simView(lines, r, s, { power: true });
    const line3 = v.marks.filter((m) => m.line === 3 && m.cls === "sv-pw");
    const e = lines[2]!.indexOf("e");
    const x = lines[2]!.indexOf("x");
    expect(line3.some((m) => m.from <= e && m.to > e)).toBe(true);
    expect(line3.some((m) => m.from <= x && m.to > x)).toBe(true);
    expect(line3.some((m) => m.from <= e && m.to > x)).toBe(false); // not one line from e to x
    // nor anything between e's branch and x's (columns 12 to 22 are no wire)
    expect(line3.some((m) => m.from < 22 && m.to > 12)).toBe(false);
    // and the opening bars of both rows of the inner branch are drawn as power
    expect(v.marks.filter((m) => m.cls.startsWith("sv-bar") && m.line === 3).length).toBeGreaterThanOrEqual(2);
  });
});
