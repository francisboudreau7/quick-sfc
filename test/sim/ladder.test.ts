import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { Simulator } from "../../src/sim/index.js";

const sim = (...lines: string[]) => new Simulator(compile(["ladder main", ...lines, ""].join("\n"), { fileName: "t.qsfc" }));
const tag = (s: Simulator, n: string) => s.tagList().find((t) => t.name === n)?.value;
const scans = (s: Simulator, n: number) => {
  for (let i = 0; i < n; i++) s.scan();
};

describe("ladder simulation (Phase 5c)", () => {
  it("seal-in: start latches the motor through its own contact, stop drops it", () => {
    const s = sim("rung | start_btn |  NOT stop_btn  ( motor )", "     | motor     |");
    expect(s.tagList().filter((t) => t.input).map((t) => t.name).sort()).toEqual(["start_btn", "stop_btn"]);
    s.scan();
    expect(tag(s, "motor")).toBe(false);
    s.pulse("start_btn");
    s.scan();
    expect(tag(s, "motor")).toBe(true);
    scans(s, 3);
    expect(tag(s, "motor")).toBe(true); // held by its own contact
    s.pulse("stop_btn");
    s.scan();
    expect(tag(s, "motor")).toBe(false);
  });

  it("TON: done after its preset, reset when the power goes", () => {
    const s = sim("rung part_in  [TON t1 300ms]", "rung t1.DN  (L lamp)", "rung reset_btn  | (U lamp)", "                | [RES t1]");
    s.setTag("part_in", true);
    scans(s, 2);
    expect(tag(s, "lamp")).toBe(false);
    scans(s, 2);
    expect(tag(s, "lamp")).toBe(true); // 300 ms, then the next rung sees DN
    s.setTag("part_in", false);
    s.scan();
    expect(tag(s, "lamp")).toBe(true); // latched
    s.pulse("reset_btn");
    s.scan();
    expect(tag(s, "lamp")).toBe(false);
  });

  it("CTU counts rising edges; rising + :=; a ladder main calls an SFC", () => {
    const s = new Simulator(
      compile(
        ["ladder main", "rung part  [CTU c1 2]", "rung rising part  [n := n + 1]", "rung [call seq]", "", "sfc seq", "init idle", "-- c1.DN", "step full", "-- FALSE -> idle", ""].join("\n"),
        { fileName: "t.qsfc" },
      ),
    );
    for (let i = 0; i < 2; i++) {
      s.setTag("part", true);
      scans(s, 2);
      s.setTag("part", false);
      scans(s, 2);
    }
    expect(tag(s, "c1")).toBe(2);
    expect(tag(s, "n")).toBe(2);
    expect(s.stepList().find((x) => x.active)?.name).toBe("full");
  });

  it("gives the drawing the state of every part", () => {
    const s = sim("rung a  NOT b  ( out )");
    s.setTag("a", true);
    s.scan();
    // parts in order: the rung, a, NOT b, ( out )
    expect(s.ladderState("main")[0]).toEqual([{ power: true, pin: true }, { closed: true, power: true, pin: true }, { closed: true, power: true, pin: true }, { power: true, pin: true }]);
  });

  it("knows the power arriving at each part (the editor's power line), and which routines ran", () => {
    const s = sim("rung a  NOT b  c  ( out )");
    s.setTag("a", true);
    s.setTag("b", true);
    s.scan();
    // a passes, NOT b blocks: power reaches a and NOT b, not c nor the coil
    expect(s.ladderState("main")[0]!.slice(1).map((p) => p.pin)).toEqual([true, true, false, false]);
    expect(s.ranLastScan("main")).toBe(true);
    expect(s.valueOf("b")).toEqual({ value: true, bool: true });
    expect(s.valueOf("nope")).toBeUndefined();
  });
});

describe("simulation semantics checked against Logix and IEC 61131-3 (Beremiz / matiec review)", () => {
  it("a counter used by a CTU and a CTD keeps one edge memory per instruction", () => {
    const s = sim("rung up  [CTU c 10]", "rung dn  [CTD c 10]");
    s.setTag("up", true);
    scans(s, 5);
    expect(tag(s, "c")).toBe(1); // one rising edge of up, held for 5 scans
    s.setTag("dn", true);
    scans(s, 3);
    expect(tag(s, "c")).toBe(0);
    s.setTag("up", false);
    s.scan();
    s.setTag("up", true);
    s.scan();
    expect(tag(s, "c")).toBe(1);
  });

  it("a TON takes the time on its first scan and accumulates from the next (ACC 0, then 100…)", () => {
    const s = sim("rung go  [TON t 300ms]", "rung t.DN  ( q )");
    s.setTag("go", true);
    const seen: Array<[unknown, unknown]> = [];
    for (let i = 0; i < 4; i++) {
      s.scan();
      seen.push([tag(s, "t"), tag(s, "q")]);
    }
    expect(seen).toEqual([[0, false], [100, false], [200, false], [300, true]]);
  });

  it("DINT / DINT drops the fraction, as in Logix and IEC; a REAL keeps it", () => {
    const s = new Simulator(
      compile(["tag n : DINT", "tag r : REAL", "tag x : REAL", "tag q : BOOL", "st main", "  n := 7;", "  r := n / 2;", "  x := n / 2.0;", "  q := n / 2 > 3;", ""].join("\n"), { fileName: "t.qsfc" }),
    );
    s.scan();
    expect([tag(s, "r"), tag(s, "x"), tag(s, "q")]).toEqual([3, 3.5, false]);
  });

  it("** binds tighter than the unary minus: -2 ** 2 = -4", () => {
    const s = new Simulator(compile(["tag z : REAL", "tag w : REAL", "st main", "  z := -2 ** 2;", "  w := 2 ** -1;", ""].join("\n"), { fileName: "t.qsfc" }));
    s.scan();
    expect([tag(s, "z"), tag(s, "w")]).toEqual([-4, 0.5]);
  });
});
