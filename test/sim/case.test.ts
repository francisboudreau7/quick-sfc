/**
 * CASE in the simulation (Phase 6c, done first, 2026-12-02): labels, lists, ranges, ELSE; and a
 * user's drilling station (grafcet-drill.qsfc) whose GRAFCET written as an ST CASE must run like
 * the same GRAFCET as a native SFC.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";

const sim = (...lines: string[]) => {
  const r = compile([...lines, ""].join("\n"), { fileName: "t.qsfc" });
  const errors = r.diagnostics.filter((d) => d.severity === "error");
  if (errors.length) throw new Error(errors.map((d) => `${d.code} ${d.message}`).join("\n"));
  return new Simulator(r);
};
const notes = (s: Simulator) => s.trace.filter((e) => e.kind === "note").map((e) => e.text);

describe("CASE in the simulation", () => {
  it("runs the branch whose labels hold the value: one value, a list, a range, ELSE", () => {
    const s = sim("tag n : DINT", "tag out : DINT", "st main", "  CASE n OF", "    0: out := 100;", "    1, 2: out := 200;", "    5..9: out := 300;", "  ELSE", "    out := -1;", "  END_CASE;");
    const at = (v: number) => {
      s.setTag("n", v);
      s.scan();
      return s.valueOf("out")?.value;
    };
    expect([at(0), at(1), at(2), at(3), at(5), at(9), at(10), at(-4)]).toEqual([100, 200, 200, -1, 300, 300, -1, -1]);
    expect(notes(s)).toEqual([]);
  });

  it("several statements and an IF in a branch; no ELSE: nothing happens for other values", () => {
    const s = sim("tag n : DINT = 7", "tag a : DINT", "tag b : BOOL", "st main", "  CASE n OF", "    7:", "      a := a + 1;", "      IF a > 1 THEN", "        b := 1;", "      ELSE", "        b := 0;", "      END_IF;", "    8: a := 0;", "  END_CASE;");
    s.scan();
    expect([s.valueOf("a")?.value, s.valueOf("b")?.value]).toEqual([1, false]);
    s.scan();
    expect([s.valueOf("a")?.value, s.valueOf("b")?.value]).toEqual([2, true]);
    s.setTag("n", 3);
    s.scan();
    expect(s.valueOf("a")?.value).toBe(2);
    expect(notes(s)).toEqual([]);
  });

  it("the drilling station: the GRAFCET as an ST CASE runs like the native SFC", () => {
    const text = readFileSync("test/sim/grafcet-drill.qsfc", "utf8");
    const run = (useSfc: boolean, drill: boolean) => {
      const s = new Simulator(compile(text, { fileName: "grafcet_drill.qsfc" }));
      s.setTag("use_sfc", useSfc);
      s.setTag("use_sfc_mem", useSfc); // no switch on the first scan
      s.setTag("NeedsDrill", drill);
      const outs = () => ["Clamp", "DrillMotor", "DrillDown", "DrillUp", "Marker"].filter((o) => s.valueOf(o)?.value === true).join(",");
      const seen: string[] = [];
      // each input held 3 scans, as a machine's would be: every step shows its outputs
      const step = (input?: string, v = true) => {
        if (input) s.setTag(input, v);
        for (let k = 0; k < 3; k++) {
          s.scan();
          seen.push(outs());
        }
      };
      step();
      step("PartPresent");
      step("Start");
      step("Start", false);
      step("ClampClosed");
      if (drill) {
        step("DrillAtBottom");
        step("DrillAtBottom", false);
        step("DrillAtTop");
      } else for (let k = 0; k < 25; k++) step();
      step("ClampOpen");
      step();
      // the sequence of output states that last more than one scan ("" = all off): the native
      // SFC spends one scan between two steps (a step activated in a scan acts on the next one,
      // as in Logix), where the ST CASE moves within its scan
      const runs: Array<[string, number]> = [];
      for (const x of seen) {
        const last = runs[runs.length - 1];
        if (last && last[0] === x) last[1]++;
        else runs.push([x, 1]);
      }
      const held = runs.filter(([, n]) => n > 1).map(([x]) => x);
      return { seen: held.filter((x, k) => k === 0 || x !== held[k - 1]), notes: notes(s) };
    };
    for (const drill of [true, false]) {
      const st = run(false, drill);
      const sfc = run(true, drill);
      expect(st.notes).toEqual([]);
      // the same outputs, in the same order
      expect(st.seen).toEqual(sfc.seen);
    }
    expect(run(false, true).seen).toEqual(["", "Clamp", "Clamp,DrillMotor,DrillDown", "Clamp,DrillMotor,DrillUp", ""]);
    expect(run(false, false).seen).toEqual(["", "Clamp", "Clamp,Marker", ""]);
  });
});
