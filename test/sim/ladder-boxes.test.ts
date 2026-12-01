/**
 * Every box the ladder simulator runs (src/sim/ladder.ts), checked against Logix: one-shots,
 * TOF / RTO, CTD, the math and move boxes, comparisons (as a contact and as a box), and the note for
 * an instruction it doesn't run. Scan time is 100 ms (Simulator.scanMs).
 */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";
import type { Value } from "../../src/st/expr.js";

const sim = (...lines: string[]) => {
  const tags = lines.filter((l) => l.startsWith("tag "));
  const rungs = lines.filter((l) => !l.startsWith("tag "));
  const r = compile([...tags, "ladder main", ...rungs, ""].join("\n"), { fileName: "t.qsfc" });
  const errors = r.diagnostics.filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => `${d.code} ${d.message}`).join("\n"));
  return new Simulator(r);
};
const v = (s: Simulator, path: string): Value | undefined => s.valueOf(path)?.value;
/** Scans once per input value, recording `path` after each scan. */
const run = (s: Simulator, input: string, values: Value[], path: string): Array<Value | undefined> =>
  values.map((x) => {
    s.setTag(input, x);
    s.scan();
    return v(s, path);
  });

describe("ladder boxes: one-shots", () => {
  it("ONS passes the power for one scan on its rising edge", () => {
    const s = sim("rung go  [ONS mem]  ( q )");
    expect(run(s, "go", [false, true, true, true, false, true], "q")).toEqual([false, true, false, false, false, true]);
  });

  it("OSR sets its output bit one scan on the rising edge; the rung's power goes on", () => {
    const s = sim("rung go  [OSR mem pulse]  ( q )");
    const seen = [false, true, true, false].map((x) => {
      s.setTag("go", x);
      s.scan();
      return [v(s, "pulse"), v(s, "q")];
    });
    expect(seen).toEqual([[false, false], [true, true], [false, true], [false, false]]);
  });

  it("OSF sets its output bit one scan on the falling edge", () => {
    const s = sim("rung go  [OSF mem pulse]");
    expect(run(s, "go", [true, true, false, false, true, false], "pulse")).toEqual([false, false, true, false, false, true]);
  });

  it("rising x is a one-shot on the tag (its storage bit is its own)", () => {
    const s = sim("rung rising go  ( q )");
    expect(run(s, "go", [false, true, true, false, true], "q")).toEqual([false, true, false, false, true]);
  });
});

describe("ladder boxes: timers and counters", () => {
  it("TOF: DN at once while powered; when the power goes, times (first scan takes the time), then DN drops", () => {
    const s = sim("rung go  [TOF t 300ms]");
    s.setTag("go", true);
    s.scan();
    expect([v(s, "t.DN"), v(s, "t.ACC"), v(s, "t.TT")]).toEqual([true, 0, false]);
    s.setTag("go", false);
    const seen: Array<Array<Value | undefined>> = [];
    for (let i = 0; i < 5; i++) {
      s.scan();
      seen.push([v(s, "t.ACC"), v(s, "t.DN"), v(s, "t.TT")]);
    }
    expect(seen).toEqual([
      [0, true, true],
      [100, true, true],
      [200, true, true],
      [300, false, false],
      [300, false, false],
    ]);
    s.setTag("go", true);
    s.scan();
    expect([v(s, "t.DN"), v(s, "t.ACC")]).toEqual([true, 0]); // powered again: reset
  });

  it("RTO keeps its ACC when the power goes; only RES clears it", () => {
    const s = sim("rung go  [RTO t 500ms]", "rung clr  [RES t]");
    expect(run(s, "go", [true, true, true], "t.ACC")).toEqual([0, 100, 200]);
    expect(run(s, "go", [false, false], "t.ACC")).toEqual([200, 200]); // retained
    expect(run(s, "go", [true, true, true, true, true], "t.ACC")).toEqual([200, 300, 400, 500, 500]);
    expect(v(s, "t.DN")).toBe(true);
    s.setTag("go", false);
    s.scan();
    expect(v(s, "t.DN")).toBe(true); // still done without power
    s.setTag("clr", true);
    s.scan();
    expect([v(s, "t.ACC"), v(s, "t.DN")]).toEqual([0, false]);
  });

  it("CTD counts down on rising edges; DN follows ACC >= PRE", () => {
    const s = sim("rung dn  [CTD c 0]");
    expect(run(s, "dn", [true, true, false, true, false, true], "c.ACC")).toEqual([-1, -1, -1, -2, -2, -3]);
    expect(v(s, "c.DN")).toBe(false);
  });

  it("RES on a counter clears ACC and DN", () => {
    const s = sim("rung up  [CTU c 2]", "rung clr  [RES c]");
    run(s, "up", [true, false, true], "c.ACC");
    expect([v(s, "c.ACC"), v(s, "c.DN")]).toEqual([2, true]);
    s.setTag("clr", true);
    s.scan();
    expect([v(s, "c.ACC"), v(s, "c.DN")]).toEqual([0, false]);
  });

  it("RES clears the counter's edge bit too: reset while the rung is still true, it counts on the next scan (Logix)", () => {
    const s = sim("rung up  [CTU c 5]", "rung clr  [RES c]");
    s.setTag("up", true);
    s.scan();
    s.setTag("clr", true);
    s.scan();
    expect(v(s, "c.ACC")).toBe(0);
    s.setTag("clr", false);
    s.scan();
    expect(v(s, "c.ACC")).toBe(1);
  });
});

describe("ladder boxes: move and math (write only when powered)", () => {
  it("MOV copies when powered and leaves the destination alone otherwise", () => {
    const s = sim("tag src : DINT", "tag dst : DINT", "rung go  [MOV src dst]");
    s.setTag("src", 5);
    s.setTag("go", true);
    s.scan();
    expect(v(s, "dst")).toBe(5);
    s.setTag("go", false);
    s.setTag("src", 9);
    s.scan();
    expect(v(s, "dst")).toBe(5);
  });

  it.each([
    ["ADD", 7, 2, 9],
    ["SUB", 7, 2, 5],
    ["MUL", 7, 2, 14],
    ["DIV", 7, 2, 3], // DINT / DINT drops the fraction
  ])("%s a b dest", (name, a, b, want) => {
    const s = sim("tag a : DINT", "tag b : DINT", "tag d : DINT", `rung go  [${name} a b d]`);
    s.setTag("a", a);
    s.setTag("b", b);
    s.setTag("go", true);
    s.scan();
    expect(v(s, "d")).toBe(want);
  });

  it("DIV with a REAL operand keeps the fraction", () => {
    const s = sim("tag a : REAL", "tag d : REAL", "rung go  [DIV a 2 d]");
    s.setTag("a", 7);
    s.setTag("go", true);
    s.scan();
    expect(v(s, "d")).toBe(3.5);
  });

  it("CPT writes an expression; [x := …] does the same", () => {
    const s = sim("tag a : DINT", "tag d : DINT", "tag e : DINT", "rung go  [CPT d a*2+1]", "rung go  [e := (a + 1) * 3]");
    s.setTag("a", 4);
    s.setTag("go", true);
    s.scan();
    expect([v(s, "d"), v(s, "e")]).toEqual([9, 15]);
  });

  it("math boxes in series: the second sees the first's result in the same scan", () => {
    const s = sim("tag a : DINT", "tag d : DINT", "tag e : DINT", "rung go  [ADD a 1 d]  [MUL d 10 e]");
    s.setTag("a", 1);
    s.setTag("go", true);
    s.scan();
    expect([v(s, "d"), v(s, "e")]).toEqual([2, 20]);
  });
});

describe("ladder boxes: comparisons", () => {
  const OPS = [
    ["GEQ", ">=", [false, true, true]],
    ["GRT", ">", [false, false, true]],
    ["LEQ", "<=", [true, true, false]],
    ["LES", "<", [true, false, false]],
    ["EQU", "=", [false, true, false]],
    ["NEQ", "<>", [true, false, true]],
  ] as const;

  it.each(OPS)("%s box: n against 5 for n = 4, 5, 6", (name, _sym, want) => {
    const s = sim("tag n : DINT", `rung [${name} n 5]  ( q )`);
    expect(run(s, "n", [4, 5, 6], "q")).toEqual([...want]);
  });

  it.each(OPS)("the contact n %s 5 (%s) gives the same", (_name, sym, want) => {
    const s = sim("tag n : DINT", `rung n ${sym} 5  ( q )`);
    expect(run(s, "n", [4, 5, 6], "q")).toEqual([...want]);
  });

  it("a comparison passes no power when the rung before it has none", () => {
    const s = sim("tag n : DINT", "rung go  [GEQ n 0]  ( q )");
    s.setTag("n", 3);
    expect(run(s, "go", [false, true], "q")).toEqual([false, true]);
  });
});

describe("ladder boxes: others", () => {
  it("NOP passes the power", () => {
    const s = sim("rung go  [NOP]  ( q )");
    expect(run(s, "go", [true, false], "q")).toEqual([true, false]);
  });

  it("an instruction not simulated passes the power on, with a note in the trace", () => {
    const s = sim("rung go  [MSG m1]  ( q )");
    expect(run(s, "go", [true], "q")).toEqual([true]);
    expect(JSON.stringify(s.trace)).toContain("MSG");
  });

  it("JSR runs the routine it names", () => {
    const r = compile(["ladder main", "rung go  [JSR sub]", "", "ladder sub", "rung  ( ran )", ""].join("\n"), { fileName: "t.qsfc" });
    const s = new Simulator(r);
    s.scan();
    expect(v(s, "ran")).toBe(false);
    s.setTag("go", true);
    s.scan();
    expect(v(s, "ran")).toBe(true);
  });
});

describe("bits of an integer (w.3)", () => {
  it("a coil sets a bit, a contact reads it; the integer shows it", () => {
    const s = sim("tag w : DINT", "rung b  ( w.3 )", "rung w.3  ( q )");
    expect(run(s, "b", [true, true, false, false], "q")).toEqual([true, true, false, false]);
    s.setTag("b", true);
    s.scan();
    expect(v(s, "w")).toBe(8);
    expect(v(s, "w.3")).toBe(true);
  });
});
